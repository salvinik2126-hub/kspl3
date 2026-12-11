(function () {
  'use strict';

  const {
    getOrCreateDeviceId,
    getDefaultDeviceName,
    setDeviceName,
    apiRequest,
    connectEvents,
    formatOvers,
    calcRunRate,
    escapeHtml,
    renderTeamLogo,
    compressImageFile,
    showToast,
    renderPointsTableHtml,
  } = window.KSPL;

  const myDeviceId = getOrCreateDeviceId();
  let appState = null;
  let isAuthorized = false;
  let mySlot = null;
  let activeTab = 'scorer';
  let selectedRosterTeamId = '';
  let pendingExtraType = null;
  let heartbeatTimer = null;

  const els = {
    authGate: document.getElementById('auth-gate'),
    gateTitle: document.getElementById('gate-title'),
    gateMessage: document.getElementById('gate-message'),
    gateDevicesList: document.getElementById('gate-devices-list'),
    gatePinWrap: document.getElementById('gate-pin-wrap'),
    gatePinInput: document.getElementById('gate-pin-input'),
    gateDeviceName: document.getElementById('gate-device-name'),
    gateRetryBtn: document.getElementById('gate-retry-btn'),
    workspace: document.getElementById('admin-workspace'),
    deviceStatusPill: document.getElementById('device-status-pill'),
    releaseSelfBtn: document.getElementById('release-self-btn'),
  };

  function applyBranding(state) {
    if (!state?.tournament) return;
    if (state.tournament.theme) window.KSPLTheme.applyTheme(state.tournament.theme);
    const logoSrc = state.tournament.logo || '/assets/kspl-logo.svg';
    document.getElementById('brand-logo').src = logoSrc;
    document.getElementById('brand-title').textContent = state.tournament.name || 'Koshti Salvi Premier League';
    document.getElementById('brand-sub').textContent = `${state.tournament.season || 'Season 3'} • Admin Scorer Console`;
  }

  async function attemptClaimSlot(pinOverride) {
    const deviceName = (els.gateDeviceName.value || getDefaultDeviceName()).trim();
    setDeviceName(deviceName);
    try {
      const res = await apiRequest('/api/admin/claim', {
        method: 'POST',
        body: {
          deviceId: myDeviceId,
          deviceName,
          pin: pinOverride !== undefined ? pinOverride : els.gatePinInput.value || '',
        },
      });
      isAuthorized = true;
      mySlot = res.slot;
      els.authGate.style.display = 'none';
      els.workspace.style.display = 'block';
      els.releaseSelfBtn.style.display = 'inline-flex';
      els.deviceStatusPill.className = 'pill pill-ok';
      els.deviceStatusPill.textContent = `Scorer Device ${mySlot} of 2`;
      startHeartbeat();
      await refreshState();
    } catch (err) {
      isAuthorized = false;
      mySlot = null;
      els.workspace.style.display = 'none';
      els.releaseSelfBtn.style.display = 'none';
      els.authGate.style.display = 'block';
      els.deviceStatusPill.className = 'pill pill-live';
      els.deviceStatusPill.textContent = 'Read-Only (Locked)';

      const data = err.data || {};
      if (data.error === 'INVALID_PIN') {
        els.gateTitle.textContent = 'Admin PIN Required';
        els.gateMessage.textContent = 'Enter the tournament Admin PIN to claim one of the 2 live scorer slots.';
        els.gatePinWrap.style.display = 'grid';
      } else {
        els.gateTitle.textContent = 'Scoring Locked — 2 Devices Already Active';
        els.gateMessage.textContent =
          data.message || 'Only 2 devices can modify scores live. Release a slot from an active device first.';
        els.gatePinWrap.style.display = data.hasPin || appState?.tournament?.hasPin ? 'grid' : 'none';
      }
      renderGateDevices(data.devices || data.adminDevices || appState?.adminDevices || []);
    }
  }

  function renderGateDevices(devices) {
    if (!devices || devices.length === 0) {
      els.gateDevicesList.innerHTML = '<div class="muted">No active scorer devices. Click Claim Scorer Slot below.</div>';
      return;
    }
    els.gateDevicesList.innerHTML = devices
      .map(
        (d) => `
        <div class="player-item">
          <div>
            <strong>Slot ${d.slot}: ${escapeHtml(d.deviceName)}</strong>
            <div class="muted">Last active: ${new Date(d.lastSeenAt).toLocaleTimeString()}</div>
          </div>
          ${
            appState?.tournament?.hasPin
              ? `<button class="btn btn-sm btn-danger" onclick="window.__ksplForceRelease('${escapeHtml(d.deviceId)}')">Release (PIN)</button>`
              : '<span class="pill">Active</span>'
          }
        </div>
      `
      )
      .join('');
  }

  window.__ksplForceRelease = async function (targetDeviceId) {
    try {
      await apiRequest('/api/admin/release', {
        method: 'POST',
        body: { targetDeviceId, pin: els.gatePinInput.value || '' },
      });
      showToast('Scorer slot released. Claiming slot...', 'success');
      await attemptClaimSlot();
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  function startHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (!isAuthorized) return;
      apiRequest('/api/admin/heartbeat', { method: 'POST', body: {} }).catch((err) => {
        if (err.status === 403) {
          isAuthorized = false;
          attemptClaimSlot();
        }
      });
    }, 20000);
  }

  async function refreshState() {
    const state = await apiRequest('/api/state', { includeDeviceId: false });
    handleStateUpdate(state);
  }

  function handleStateUpdate(state) {
    appState = state;
    applyBranding(state);

    // Verify if this device is still in the 2 authorized slots
    const mine = (state.adminDevices || []).find((d) => d.deviceId === myDeviceId);
    if (isAuthorized && !mine) {
      isAuthorized = false;
      mySlot = null;
      showToast('This device slot was released.', 'error');
      attemptClaimSlot();
      return;
    }
    if (mine) {
      mySlot = mine.slot;
      els.deviceStatusPill.className = 'pill pill-ok';
      els.deviceStatusPill.textContent = `Scorer Device ${mySlot} of 2`;
    }

    if (!isAuthorized) {
      renderGateDevices(state.adminDevices || []);
      return;
    }

    renderScorerTab();
    renderPointsTab();
    renderTeamsTab();
    renderPlayersTab();
    renderBrandingTab();
  }

  // ==================== TAB 1: LIVE SCORER ====================
  function renderScorerTab() {
    const container = document.getElementById('scorer-match-view');
    const teams = appState.teams || [];
    const match = appState.match;

    if (!match || match.status === 'completed') {
      const completedBanner =
        match && match.status === 'completed'
          ? `
          <div class="card scoreboard-hero" style="margin-bottom:16px;">
            <div class="card-header">
              <h2 class="card-title">${escapeHtml(match.title)} — Final Result</h2>
              <span class="pill pill-ok">Completed</span>
            </div>
            <p style="font-size:1.15rem;font-weight:800;color:var(--brand-accent);margin:0 0 10px;">
              ${escapeHtml(match.resultText)}
            </p>
            <div style="display:flex;gap:16px;flex-wrap:wrap;">
              ${match.innings
                .map((inn) => {
                  const t = teams.find((x) => x.id === inn.battingTeamId);
                  return `<div class="pill">${escapeHtml(t?.shortName || 'TEAM')}: ${inn.runs}/${inn.wickets} (${formatOvers(inn.legalBalls)} ov)</div>`;
                })
                .join('')}
            </div>
          </div>`
          : '';

      container.innerHTML = `
        ${completedBanner}
        <div class="card">
          <div class="card-header">
            <h2 class="card-title">Start New Match</h2>
            <span class="muted">Requires at least 2 teams with 2+ players each</span>
          </div>
          ${
            teams.length < 2
              ? '<p class="muted">Add at least 2 teams in the <strong>Teams & Logos</strong> tab first.</p>'
              : `
              <form id="match-setup-form" class="form-grid">
                <div class="field">
                  <label for="setup-team-a">Team A</label>
                  <select id="setup-team-a" class="input" required>
                    ${teams.map((t, i) => `<option value="${escapeHtml(t.id)}" ${i === 0 ? 'selected' : ''}>${escapeHtml(t.name)} (${t.players.length} players)</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="setup-team-b">Team B</label>
                  <select id="setup-team-b" class="input" required>
                    ${teams.map((t, i) => `<option value="${escapeHtml(t.id)}" ${i === 1 ? 'selected' : ''}>${escapeHtml(t.name)} (${t.players.length} players)</option>`).join('')}
                  </select>
                </div>
                <div class="field">
                  <label for="setup-overs">Overs Per Innings</label>
                  <input id="setup-overs" type="number" min="1" max="50" value="6" class="input" required />
                </div>
                <div class="field">
                  <label for="setup-toss-winner">Toss Winner</label>
                  <select id="setup-toss-winner" class="input"></select>
                </div>
                <div class="field">
                  <label for="setup-toss-decision">Toss Decision</label>
                  <select id="setup-toss-decision" class="input">
                    <option value="bat">Bat First</option>
                    <option value="bowl">Bowl First</option>
                  </select>
                </div>
                <div class="field" style="justify-content:flex-end;">
                  <button type="submit" class="btn btn-primary">Start Live Match</button>
                </div>
              </form>`
          }
        </div>
      `;

      const teamASel = document.getElementById('setup-team-a');
      const teamBSel = document.getElementById('setup-team-b');
      const tossSel = document.getElementById('setup-toss-winner');
      if (teamASel && teamBSel && tossSel) {
        const syncTossOptions = () => {
          const a = teams.find((t) => t.id === teamASel.value);
          const b = teams.find((t) => t.id === teamBSel.value);
          tossSel.innerHTML = [a, b]
            .filter(Boolean)
            .map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`)
            .join('');
        };
        syncTossOptions();
        teamASel.addEventListener('change', syncTossOptions);
        teamBSel.addEventListener('change', syncTossOptions);

        document.getElementById('match-setup-form').addEventListener('submit', async (e) => {
          e.preventDefault();
          try {
            await apiRequest('/api/match/setup', {
              method: 'POST',
              body: {
                teamAId: teamASel.value,
                teamBId: teamBSel.value,
                oversLimit: Number(document.getElementById('setup-overs').value),
                tossWinnerId: tossSel.value,
                tossDecision: document.getElementById('setup-toss-decision').value,
              },
            });
            showToast('Live match started!', 'success');
          } catch (err) {
            showToast(err.message, 'error');
          }
        });
      }
      return;
    }

    const inn = match.innings[match.currentInningsIndex];
    const batTeam = teams.find((t) => t.id === inn.battingTeamId);
    const bowlTeam = teams.find((t) => t.id === inn.bowlingTeamId);
    const batPlayers = batTeam ? batTeam.players : [];
    const bowlPlayers = bowlTeam ? bowlTeam.players : [];

    // If innings break, show Start 2nd Innings card
    if (match.status === 'innings_break') {
      container.innerHTML = `
        <div class="card scoreboard-hero" style="margin-bottom:16px;">
          <div class="card-header">
            <h2 class="card-title">Innings Break</h2>
            <span class="pill pill-live">Target: ${match.target}</span>
          </div>
          <p style="font-size:1.1rem;font-weight:700;margin:0 0 14px;">${escapeHtml(match.resultText)}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <button id="start-2nd-innings-btn" class="btn btn-primary">Start 2nd Innings</button>
            <button id="undo-btn-break" class="btn" ${appState.canUndo ? '' : 'disabled'}>Undo Last Ball</button>
          </div>
        </div>
      `;
      document.getElementById('start-2nd-innings-btn').addEventListener('click', async () => {
        try {
          await apiRequest('/api/match/next-innings', { method: 'POST', body: {} });
          showToast('2nd Innings started!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
      document.getElementById('undo-btn-break').addEventListener('click', handleUndo);
      return;
    }

    const availableBatters = batPlayers.filter((p) => {
      const stat = inn.batsmen[p.id];
      return !stat || !stat.out;
    });

    const playersReady = Boolean(inn.strikerId && inn.nonStrikerId && inn.bowlerId);
    const striker = batPlayers.find((p) => p.id === inn.strikerId);
    const nonStriker = batPlayers.find((p) => p.id === inn.nonStrikerId);
    const bowler = bowlPlayers.find((p) => p.id === inn.bowlerId);
    const strikerStat = striker ? inn.batsmen[striker.id] || { runs: 0, balls: 0, fours: 0, sixes: 0 } : null;
    const nonStrikerStat = nonStriker ? inn.batsmen[nonStriker.id] || { runs: 0, balls: 0, fours: 0, sixes: 0 } : null;
    const bowlerStat = bowler ? inn.bowlers[bowler.id] || { legalBalls: 0, maidens: 0, runs: 0, wickets: 0 } : null;

    const crr = calcRunRate(inn.runs, inn.legalBalls);
    const remainingBalls = Math.max(0, match.oversLimit * 6 - inn.legalBalls);
    const needRuns = match.target ? Math.max(0, match.target - inn.runs) : null;
    const rrr = match.target && remainingBalls > 0 ? ((needRuns * 6) / remainingBalls).toFixed(2) : null;

    container.innerHTML = `
      <div class="card scoreboard-hero" style="margin-bottom:16px;">
        <div class="score-headline">
          <div class="batting-team-block">
            ${renderTeamLogo(batTeam, 56)}
            <div>
              <div style="font-size:0.82rem;font-weight:700;color:var(--brand-accent);text-transform:uppercase;">
                ${escapeHtml(batTeam?.name || 'Batting')} • Innings ${match.currentInningsIndex + 1}
              </div>
              <div class="big-score">${inn.runs}/${inn.wickets}</div>
              <div class="big-overs">Overs: ${formatOvers(inn.legalBalls)} / ${match.oversLimit}</div>
            </div>
          </div>

          <div class="meta-metrics">
            <div class="metric-box">
              <div class="metric-label">CRR</div>
              <div class="metric-value">${crr}</div>
            </div>
            ${
              match.target
                ? `<div class="metric-box"><div class="metric-label">Target</div><div class="metric-value">${match.target}</div></div>
                   <div class="metric-box"><div class="metric-label">Need</div><div class="metric-value">${needRuns} (${remainingBalls}b)</div></div>
                   <div class="metric-box"><div class="metric-label">RRR</div><div class="metric-value">${rrr || '-'}</div></div>`
                : `<div class="metric-box"><div class="metric-label">Extras</div><div class="metric-value">${inn.extras.total}</div></div>`
            }
          </div>
        </div>

        <div class="over-balls">
          <span class="muted" style="font-weight:700;">THIS OVER:</span>
          ${
            inn.currentOverBalls.length === 0
              ? '<span class="muted">New over — select bowler &amp; bowl</span>'
              : inn.currentOverBalls
                  .map((b) => {
                    let cls = 'ball-chip';
                    if (b.isWicket) cls += ' ball-w';
                    else if (b.batRuns === 6) cls += ' ball-6';
                    else if (b.batRuns === 4) cls += ' ball-4';
                    else if (b.extraType) cls += ' ball-extra';
                    return `<span class="${cls}">${escapeHtml(b.label)}</span>`;
                  })
                  .join('')
          }
        </div>
      </div>

      <div class="grid-2">
        <!-- Left: Active Players & Scoring Pad -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Active Players &amp; Ball Controls</h3>
            <button id="swap-strike-btn" class="btn btn-sm" ${inn.strikerId && inn.nonStrikerId ? '' : 'disabled'}>Swap Strike</button>
          </div>

          <div class="form-grid" style="margin-bottom:14px;">
            <div class="field">
              <label for="sel-striker">Striker *</label>
              <select id="sel-striker" class="input">
                <option value="">-- Select Striker --</option>
                ${availableBatters
                  .filter((p) => p.id !== inn.nonStrikerId)
                  .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === inn.strikerId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="sel-nonstriker">Non-Striker</label>
              <select id="sel-nonstriker" class="input">
                <option value="">-- Select Non-Striker --</option>
                ${availableBatters
                  .filter((p) => p.id !== inn.strikerId)
                  .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === inn.nonStrikerId ? 'selected' : ''}>${escapeHtml(p.name)}</option>`)
                  .join('')}
              </select>
            </div>
            <div class="field">
              <label for="sel-bowler">Bowler (${escapeHtml(bowlTeam?.shortName || '')})</label>
              <select id="sel-bowler" class="input">
                <option value="">-- Select Bowler --</option>
                ${bowlPlayers
                  .map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === inn.bowlerId ? 'selected' : ''}>${escapeHtml(p.name)}${p.id === inn.lastBowlerId ? ' (Prev Over)' : ''}</option>`)
                  .join('')}
              </select>
            </div>
          </div>

          ${
            !playersReady
              ? `<div class="pill pill-live" style="margin-bottom:12px;width:100%;justify-content:center;">Select Striker, Non-Striker &amp; Bowler to enable scoring buttons</div>`
              : ''
          }

          <div class="scoring-pad">
            <button class="score-btn" data-runs="0" ${playersReady ? '' : 'disabled'}>0</button>
            <button class="score-btn" data-runs="1" ${playersReady ? '' : 'disabled'}>1</button>
            <button class="score-btn" data-runs="2" ${playersReady ? '' : 'disabled'}>2</button>
            <button class="score-btn" data-runs="3" ${playersReady ? '' : 'disabled'}>3</button>
            <button class="score-btn boundary" data-runs="4" ${playersReady ? '' : 'disabled'}>4</button>
            <button class="score-btn boundary" data-runs="6" ${playersReady ? '' : 'disabled'}>6</button>
            <button class="score-btn extra" data-extra="WD" ${playersReady ? '' : 'disabled'}>WD</button>
            <button class="score-btn extra" data-extra="NB" ${playersReady ? '' : 'disabled'}>NB</button>
            <button class="score-btn extra" data-extra="B" ${playersReady ? '' : 'disabled'}>Bye</button>
            <button class="score-btn extra" data-extra="LB" ${playersReady ? '' : 'disabled'}>LB</button>
            <button class="score-btn wicket" id="open-wicket-btn" ${playersReady ? '' : 'disabled'}>WICKET</button>
            <button class="score-btn" id="undo-ball-btn" ${appState.canUndo ? '' : 'disabled'}>UNDO</button>
          </div>

          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:16px;padding-top:14px;border-top:1px solid rgba(var(--brand-accent-rgb),0.16);">
            ${
              match.currentInningsIndex === 0
                ? '<button id="manual-next-inn-btn" class="btn btn-sm">End 1st Innings</button>'
                : ''
            }
            <button id="manual-end-match-btn" class="btn btn-sm btn-danger">End Match Now</button>
          </div>
        </div>

        <!-- Right: Live Crease & Bowling Summary -->
        <div class="card">
          <div class="card-header">
            <h3 class="card-title">Live Crease Summary</h3>
            <span class="muted">Vs ${escapeHtml(bowlTeam?.name || 'Bowling')}</span>
          </div>

          <div class="table-wrap" style="margin-bottom:16px;">
            <table class="score-table">
              <thead>
                <tr>
                  <th>Batter</th>
                  <th class="num">R</th>
                  <th class="num">B</th>
                  <th class="num">4s</th>
                  <th class="num">6s</th>
                  <th class="num">SR</th>
                </tr>
              </thead>
              <tbody>
                ${[
                  { p: striker, s: strikerStat, star: true },
                  { p: nonStriker, s: nonStrikerStat, star: false },
                ]
                  .filter((x) => x.p && x.s)
                  .map(
                    ({ p, s, star }) => `
                  <tr class="${star ? 'striker-row' : ''}">
                    <td><strong>${escapeHtml(p.name)}${star ? ' *' : ''}</strong></td>
                    <td class="num"><strong>${s.runs}</strong></td>
                    <td class="num">${s.balls}</td>
                    <td class="num">${s.fours}</td>
                    <td class="num">${s.sixes}</td>
                    <td class="num">${s.balls ? ((s.runs * 100) / s.balls).toFixed(1) : '0.0'}</td>
                  </tr>`
                  )
                  .join('') || '<tr><td colspan="6" class="muted">Select batsmen to begin</td></tr>'}
              </tbody>
            </table>
          </div>

          <div class="table-wrap">
            <table class="score-table">
              <thead>
                <tr>
                  <th>Current Bowler</th>
                  <th class="num">O</th>
                  <th class="num">M</th>
                  <th class="num">R</th>
                  <th class="num">W</th>
                  <th class="num">ECON</th>
                </tr>
              </thead>
              <tbody>
                ${
                  bowler && bowlerStat
                    ? `<tr>
                        <td><strong>${escapeHtml(bowler.name)}</strong></td>
                        <td class="num">${formatOvers(bowlerStat.legalBalls)}</td>
                        <td class="num">${bowlerStat.maidens}</td>
                        <td class="num">${bowlerStat.runs}</td>
                        <td class="num"><strong>${bowlerStat.wickets}</strong></td>
                        <td class="num">${calcRunRate(bowlerStat.runs, bowlerStat.legalBalls)}</td>
                      </tr>`
                    : '<tr><td colspan="6" class="muted">Select a bowler</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    // Wire events
    const updateActivePlayers = async (payload) => {
      try {
        await apiRequest('/api/match/players', { method: 'POST', body: payload });
      } catch (err) {
        showToast(err.message, 'error');
      }
    };

    document.getElementById('sel-striker').addEventListener('change', (e) => {
      updateActivePlayers({ strikerId: e.target.value || null });
    });
    document.getElementById('sel-nonstriker').addEventListener('change', (e) => {
      updateActivePlayers({ nonStrikerId: e.target.value || null });
    });
    document.getElementById('sel-bowler').addEventListener('change', (e) => {
      updateActivePlayers({ bowlerId: e.target.value || null });
    });
    document.getElementById('swap-strike-btn').addEventListener('click', () => {
      updateActivePlayers({ swapStrike: true });
    });

    container.querySelectorAll('.score-btn[data-runs]').forEach((btn) => {
      btn.addEventListener('click', () => recordBall({ runs: Number(btn.dataset.runs) }));
    });
    container.querySelectorAll('.score-btn[data-extra]').forEach((btn) => {
      btn.addEventListener('click', () => openExtrasModal(btn.dataset.extra));
    });
    document.getElementById('open-wicket-btn').addEventListener('click', openWicketModal);
    document.getElementById('undo-ball-btn').addEventListener('click', handleUndo);

    const nextInnBtn = document.getElementById('manual-next-inn-btn');
    if (nextInnBtn) {
      nextInnBtn.addEventListener('click', async () => {
        if (!confirm('End 1st Innings and start 2nd Innings?')) return;
        try {
          await apiRequest('/api/match/next-innings', { method: 'POST', body: {} });
          showToast('Switched to 2nd Innings!', 'success');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    document.getElementById('manual-end-match-btn').addEventListener('click', async () => {
      const customResult = prompt('Optional match result summary (leave blank for default):', '');
      if (customResult === null) return;
      try {
        await apiRequest('/api/match/end', { method: 'POST', body: { resultText: customResult } });
        showToast('Match marked as completed.', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });
  }

  async function recordBall(payload) {
    try {
      await apiRequest('/api/match/ball', { method: 'POST', body: payload });
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  async function handleUndo() {
    try {
      await apiRequest('/api/match/undo', { method: 'POST', body: {} });
      showToast('Last action undone.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  }

  function openWicketModal() {
    document.getElementById('wicket-modal').style.display = 'flex';
  }

  function openExtrasModal(extraType) {
    pendingExtraType = extraType;
    const modal = document.getElementById('extras-modal');
    const title = document.getElementById('extras-modal-title');
    const hint = document.getElementById('extras-modal-hint');
    const grid = document.getElementById('extras-runs-grid');

    const meta = {
      WD: { title: 'Wide Ball (WD)', hint: '1 penalty run + any additional runs ran/boundary:' },
      NB: { title: 'No Ball (NB)', hint: '1 penalty run + runs scored off bat:' },
      B: { title: 'Byes (B)', hint: 'Select bye runs completed:' },
      LB: { title: 'Leg Byes (LB)', hint: 'Select leg-bye runs completed:' },
    }[extraType];

    title.textContent = meta.title;
    hint.textContent = meta.hint;

    const options = extraType === 'B' || extraType === 'LB' ? [1, 2, 3, 4] : [0, 1, 2, 3, 4, 6];
    grid.innerHTML = options
      .map(
        (r) => `<button class="score-btn ${r >= 4 ? 'boundary' : ''}" data-ex-runs="${r}">
          ${extraType === 'WD' || extraType === 'NB' ? `+${r} (${1 + r} total)` : `${r} ${extraType}`}
        </button>`
      )
      .join('');

    grid.querySelectorAll('button').forEach((btn) => {
      btn.addEventListener('click', () => {
        const runs = Number(btn.dataset.exRuns);
        modal.style.display = 'none';
        recordBall({ extraType: pendingExtraType, runs });
      });
    });

    modal.style.display = 'flex';
  }

  // ==================== TAB 1B: POINTS TABLE ====================
  function parseOversToBalls(val) {
    const str = String(val || '0').trim();
    const parts = str.split('.');
    const overs = Math.max(0, parseInt(parts[0], 10) || 0);
    const balls = parts[1] ? Math.max(0, Math.min(5, parseInt(parts[1], 10) || 0)) : 0;
    return overs * 6 + balls;
  }

  function renderPointsTab() {
    const wrap = document.getElementById('admin-points-table-wrap');
    if (!wrap) return;
    wrap.innerHTML = renderPointsTableHtml(appState, '');

    const teams = appState.teams || [];
    const selA = document.getElementById('pts-team-a');
    const selB = document.getElementById('pts-team-b');
    const selAdj = document.getElementById('adj-team');
    if (selA && selB && selAdj) {
      const prevA = selA.value;
      const prevB = selB.value;
      const prevAdj = selAdj.value;
      const optionsHtml = teams.map((t) => `<option value="${escapeHtml(t.id)}">${escapeHtml(t.name)}</option>`).join('');
      selA.innerHTML = optionsHtml;
      selB.innerHTML = optionsHtml;
      selAdj.innerHTML = optionsHtml;
      if (teams.some((t) => t.id === prevA)) selA.value = prevA;
      else if (teams[0]) selA.value = teams[0].id;
      if (teams.some((t) => t.id === prevB)) selB.value = prevB;
      else if (teams[1]) selB.value = teams[1].id;
      if (teams.some((t) => t.id === prevAdj)) selAdj.value = prevAdj;
      else if (teams[0]) selAdj.value = teams[0].id;
      syncPointsWinnerSelect();
      syncAdjInputs();
    }

    const completed = appState.completedMatches || [];
    document.getElementById('completed-count-pill').textContent = `${completed.length} Match${completed.length === 1 ? '' : 'es'}`;
    const listEl = document.getElementById('completed-matches-list');
    if (completed.length === 0) {
      listEl.innerHTML = '<div class="muted">No completed matches recorded yet. Finish a live match or add one above.</div>';
    } else {
      listEl.innerHTML = completed
        .map((m) => {
          const tA = teams.find((t) => t.id === m.teamAId);
          const tB = teams.find((t) => t.id === m.teamBId);
          const sums = (m.inningsSummary || [])
            .map((s) => {
              const t = teams.find((x) => x.id === s.battingTeamId);
              return `${escapeHtml(t?.shortName || 'TEAM')} ${s.runs}/${s.wickets} (${formatOvers(s.legalBalls)})`;
            })
            .join(' vs ');
          return `
            <div class="player-item">
              <div>
                <strong>${escapeHtml(tA?.name || 'Team A')} vs ${escapeHtml(tB?.name || 'Team B')}</strong>
                <div class="muted">${sums ? sums + ' • ' : ''}${escapeHtml(m.resultText || 'Completed')}</div>
              </div>
              <button class="btn btn-sm btn-danger" onclick="window.__ksplDeleteCompletedMatch('${escapeHtml(m.id)}')">Delete</button>
            </div>`;
        })
        .join('');
    }
  }

  function syncPointsWinnerSelect() {
    const selA = document.getElementById('pts-team-a');
    const selB = document.getElementById('pts-team-b');
    const winSel = document.getElementById('pts-winner');
    if (!selA || !selB || !winSel) return;
    const teams = appState?.teams || [];
    const tA = teams.find((t) => t.id === selA.value);
    const tB = teams.find((t) => t.id === selB.value);
    const cur = winSel.value;
    winSel.innerHTML = `
      <option value="auto">Auto by Runs</option>
      ${tA ? `<option value="${escapeHtml(tA.id)}">${escapeHtml(tA.name)} Won</option>` : ''}
      ${tB && tB.id !== tA?.id ? `<option value="${escapeHtml(tB.id)}">${escapeHtml(tB.name)} Won</option>` : ''}
      <option value="tie">Match Tied / No Result</option>
    `;
    if ([...winSel.options].some((o) => o.value === cur)) winSel.value = cur;
  }

  function syncAdjInputs() {
    const teamId = document.getElementById('adj-team')?.value;
    const adj = (appState?.pointsAdjustments || {})[teamId] || {};
    document.getElementById('adj-played').value = adj.played || 0;
    document.getElementById('adj-won').value = adj.won || 0;
    document.getElementById('adj-lost').value = adj.lost || 0;
    document.getElementById('adj-tied').value = adj.tied || 0;
    document.getElementById('adj-bonus').value = adj.bonusPoints || 0;
    document.getElementById('adj-nrr').value = adj.nrrOffset || 0;
  }

  window.__ksplDeleteCompletedMatch = async function (matchId) {
    if (!confirm('Remove this match from the Points Table?')) return;
    try {
      await apiRequest(`/api/points/match/${encodeURIComponent(matchId)}`, { method: 'DELETE' });
      showToast('Match removed from Points Table.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // ==================== TAB 2: TEAMS & LOGOS ====================
  function renderTeamsTab() {
    const listEl = document.getElementById('teams-list');
    const teams = appState.teams || [];

    if (teams.length === 0) {
      listEl.innerHTML = '<div class="card muted">No teams yet. Add your first team above.</div>';
      return;
    }

    listEl.innerHTML = teams
      .map(
        (t) => `
      <div class="team-card" style="border-top: 4px solid ${escapeHtml(t.color || '#E2C063')};">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;">
          <div style="display:flex;align-items:center;gap:12px;">
            ${renderTeamLogo(t, 54)}
            <div>
              <div style="font-weight:800;font-size:1.05rem;">${escapeHtml(t.name)}</div>
              <div class="muted">${escapeHtml(t.shortName)} • ${t.players.length} players</div>
            </div>
          </div>
          <input type="color" value="${escapeHtml(t.color || '#E2C063')}" title="Team Color"
            onchange="window.__ksplUpdateTeamColor('${escapeHtml(t.id)}', this.value)"
            style="width:34px;height:34px;border:none;background:transparent;cursor:pointer;" />
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <label class="btn btn-sm btn-primary" style="cursor:pointer;">
            Change Logo
            <input type="file" accept="image/*" style="display:none;"
              onchange="window.__ksplChangeTeamLogo('${escapeHtml(t.id)}', this)" />
          </label>
          ${
            t.logo
              ? `<button class="btn btn-sm" onclick="window.__ksplClearTeamLogo('${escapeHtml(t.id)}')">Remove Logo</button>`
              : ''
          }
          <button class="btn btn-sm" onclick="window.__ksplRenameTeam('${escapeHtml(t.id)}')">Edit Name</button>
          <button class="btn btn-sm btn-danger" onclick="window.__ksplDeleteTeam('${escapeHtml(t.id)}')">Delete</button>
        </div>
      </div>`
      )
      .join('');
  }

  window.__ksplChangeTeamLogo = async function (teamId, input) {
    const file = input.files && input.files[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageFile(file, 320);
      const extracted = await window.KSPLTheme.extractPaletteFromImage(dataUrl);
      const body = { logo: dataUrl };
      if (extracted?.accent) body.color = extracted.accent;
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}`, { method: 'PUT', body });
      showToast('Team logo updated!', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    } finally {
      input.value = '';
    }
  };

  window.__ksplClearTeamLogo = async function (teamId) {
    try {
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}`, { method: 'PUT', body: { logo: '' } });
      showToast('Team logo removed.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.__ksplUpdateTeamColor = async function (teamId, color) {
    try {
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}`, { method: 'PUT', body: { color } });
      showToast('Team color updated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.__ksplRenameTeam = async function (teamId) {
    const team = appState.teams.find((t) => t.id === teamId);
    if (!team) return;
    const name = prompt('Team Name:', team.name);
    if (!name || !name.trim()) return;
    const shortName = prompt('Short Code (3-5 letters):', team.shortName);
    try {
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}`, {
        method: 'PUT',
        body: { name: name.trim(), shortName: (shortName || team.shortName).trim() },
      });
      showToast('Team updated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.__ksplDeleteTeam = async function (teamId) {
    if (!confirm('Delete this team and all its players?')) return;
    try {
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}`, { method: 'DELETE' });
      showToast('Team deleted.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // ==================== TAB 3: PLAYERS ====================
  function renderPlayersTab() {
    const selectEl = document.getElementById('player-team-select');
    const teams = appState.teams || [];
    if (teams.length === 0) {
      selectEl.innerHTML = '<option value="">No teams available</option>';
      document.getElementById('players-list').innerHTML = '<div class="muted">Create a team first.</div>';
      return;
    }

    if (!teams.some((t) => t.id === selectedRosterTeamId)) {
      selectedRosterTeamId = teams[0].id;
    }

    selectEl.innerHTML = teams
      .map((t) => `<option value="${escapeHtml(t.id)}" ${t.id === selectedRosterTeamId ? 'selected' : ''}>${escapeHtml(t.name)}</option>`)
      .join('');

    const team = teams.find((t) => t.id === selectedRosterTeamId);
    document.getElementById('roster-card-title').textContent = `${team.name} — Squad`;
    document.getElementById('roster-count-pill').textContent = `${team.players.length} Players`;

    const listEl = document.getElementById('players-list');
    if (team.players.length === 0) {
      listEl.innerHTML = '<div class="muted">No players in this team yet. Add players using the form above.</div>';
      return;
    }

    listEl.innerHTML = team.players
      .map(
        (p) => `
      <div class="player-item">
        <div style="display:flex;align-items:center;gap:10px;">
          <span class="jersey-badge">${p.jersey !== null && p.jersey !== undefined ? `#${p.jersey}` : '—'}</span>
          <div>
            <strong>${escapeHtml(p.name)}</strong> ${p.isCaptain ? '<span class="pill" style="padding:2px 7px;font-size:0.7rem;">C</span>' : ''}
            <div class="muted">${escapeHtml(p.role)}</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn btn-sm" onclick="window.__ksplEditPlayer('${escapeHtml(team.id)}','${escapeHtml(p.id)}')">Edit</button>
          <button class="btn btn-sm btn-danger" onclick="window.__ksplDeletePlayer('${escapeHtml(team.id)}','${escapeHtml(p.id)}')">Remove</button>
        </div>
      </div>`
      )
      .join('');
  }

  window.__ksplEditPlayer = async function (teamId, playerId) {
    const team = appState.teams.find((t) => t.id === teamId);
    const player = team?.players.find((p) => p.id === playerId);
    if (!player) return;
    const name = prompt('Player Name:', player.name);
    if (!name || !name.trim()) return;
    const role = prompt('Role (Batsman / Bowler / All-Rounder / Wicketkeeper):', player.role) || player.role;
    const jerseyStr = prompt('Jersey Number (optional):', player.jersey ?? '');
    try {
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(playerId)}`, {
        method: 'PUT',
        body: {
          name: name.trim(),
          role: role.trim(),
          jersey: jerseyStr === '' ? null : Number(jerseyStr),
        },
      });
      showToast('Player updated.', 'success');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  window.__ksplDeletePlayer = async function (teamId, playerId) {
    if (!confirm('Remove this player from the team?')) return;
    try {
      await apiRequest(`/api/teams/${encodeURIComponent(teamId)}/players/${encodeURIComponent(playerId)}`, {
        method: 'DELETE',
      });
      showToast('Player removed.', 'info');
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // ==================== TAB 4: BRANDING & DEVICES ====================
  function renderBrandingTab() {
    const t = appState.tournament || {};
    const theme = t.theme || {};
    document.getElementById('branding-preview-logo').src = t.logo || '/assets/kspl-logo.svg';
    document.getElementById('tournament-name-input').value = t.name || '';
    document.getElementById('tournament-season-input').value = t.season || '';
    document.getElementById('theme-primary-input').value = theme.primary || '#0A2240';
    document.getElementById('theme-accent-input').value = theme.accent || '#E2C063';
    document.getElementById('theme-secondary-input').value = theme.secondary || '#FDF6D8';
    const clearPinBtn = document.getElementById('clear-pin-btn');
    if (clearPinBtn) {
      clearPinBtn.style.display = t.hasPin ? 'inline-flex' : 'none';
    }

    document.getElementById('theme-swatches').innerHTML = [
      { label: 'Primary', hex: theme.primary || '#0A2240' },
      { label: 'Surface', hex: theme.surface || '#0F2A4D' },
      { label: 'Accent', hex: theme.accent || '#E2C063' },
      { label: 'Cream/Text', hex: theme.secondary || '#FDF6D8' },
    ]
      .map(
        (s) => `<span class="swatch"><span class="swatch-dot" style="background:${escapeHtml(s.hex)};"></span>${s.label}: ${escapeHtml(s.hex)}</span>`
      )
      .join('');

    const devices = appState.adminDevices || [];
    document.getElementById('devices-count-pill').textContent = `${devices.length} / ${appState.maxAdminDevices || 2} Used`;
    document.getElementById('my-device-name-input').value = getDefaultDeviceName();

    document.getElementById('active-devices-list').innerHTML =
      devices.length === 0
        ? '<div class="muted">No active scorer devices.</div>'
        : devices
            .map(
              (d) => `
          <div class="player-item">
            <div>
              <strong>Slot ${d.slot}: ${escapeHtml(d.deviceName)}</strong>
              ${d.deviceId === myDeviceId ? '<span class="pill pill-ok" style="padding:2px 7px;font-size:0.7rem;">THIS DEVICE</span>' : ''}
              <div class="muted">Last heartbeat: ${new Date(d.lastSeenAt).toLocaleTimeString()}</div>
            </div>
            <button class="btn btn-sm btn-danger" onclick="window.__ksplReleaseSlot('${escapeHtml(d.deviceId)}')">Release Slot</button>
          </div>`
            )
            .join('');

    loadDbInfo();
  }

  async function loadDbInfo() {
    const bodyEl = document.getElementById('db-info-body');
    const pillEl = document.getElementById('db-engine-pill');
    if (!bodyEl) return;
    try {
      const info = await apiRequest('/api/db/info', { includeDeviceId: false });
      const c = info.counts || {};
      const kb = ((info.sizeBytes || 0) / 1024).toFixed(1);
      if (pillEl) pillEl.textContent = `SQLite ${info.version || ''}`;
      bodyEl.innerHTML = `
        <div class="meta-metrics">
          <div class="metric-box"><div class="metric-label">File</div><div class="metric-value" style="font-size:0.88rem;">${escapeHtml(info.file)} (${kb} KB)</div></div>
          <div class="metric-box"><div class="metric-label">Teams</div><div class="metric-value">${c.teams ?? 0}</div></div>
          <div class="metric-box"><div class="metric-label">Players</div><div class="metric-value">${c.players ?? 0}</div></div>
          <div class="metric-box"><div class="metric-label">Matches</div><div class="metric-value">${c.matches ?? 0}</div></div>
          <div class="metric-box"><div class="metric-label">Ball Events</div><div class="metric-value">${c.ballEvents ?? 0}</div></div>
        </div>`;
    } catch {
      if (pillEl) pillEl.textContent = 'Storage Active';
      bodyEl.textContent = 'Database stats unavailable.';
    }
  }

  window.__ksplReleaseSlot = async function (targetDeviceId) {
    try {
      await apiRequest('/api/admin/release', { method: 'POST', body: { targetDeviceId } });
      showToast('Device slot released.', 'info');
      if (targetDeviceId === myDeviceId) {
        isAuthorized = false;
        attemptClaimSlot();
      }
    } catch (err) {
      showToast(err.message, 'error');
    }
  };

  // ==================== STATIC LISTENERS ====================
  function setupEventListeners() {
    // Tabs
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTab = btn.dataset.tab;
        document.querySelectorAll('.tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => {
          p.style.display = p.id === `tab-${activeTab}` ? 'block' : 'none';
        });
      });
    });

    // Gate controls
    els.gateDeviceName.value = getDefaultDeviceName();
    els.gateRetryBtn.addEventListener('click', () => attemptClaimSlot());
    els.releaseSelfBtn.addEventListener('click', () => window.__ksplReleaseSlot(myDeviceId));

    // Wicket modal
    document.getElementById('close-wicket-modal').addEventListener('click', () => {
      document.getElementById('wicket-modal').style.display = 'none';
    });
    document.getElementById('wicket-type-select').addEventListener('change', (e) => {
      document.getElementById('wicket-batter-field').style.display = e.target.value === 'Run Out' ? 'flex' : 'none';
    });
    document.getElementById('confirm-wicket-btn').addEventListener('click', () => {
      const dismissalType = document.getElementById('wicket-type-select').value;
      const outBatterRole = dismissalType === 'Run Out' ? document.getElementById('wicket-batter-select').value : 'striker';
      const runs = Number(document.getElementById('wicket-runs-select').value) || 0;
      document.getElementById('wicket-modal').style.display = 'none';
      recordBall({ runs, isWicket: true, dismissalType, outBatterRole });
    });

    // Extras modal
    document.getElementById('close-extras-modal').addEventListener('click', () => {
      document.getElementById('extras-modal').style.display = 'none';
    });

    // Add team form (auto-extract color when file picked)
    let pendingNewTeamLogo = '';
    document.getElementById('new-team-logo').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) {
        pendingNewTeamLogo = '';
        return;
      }
      try {
        pendingNewTeamLogo = await compressImageFile(file, 320);
        const extracted = await window.KSPLTheme.extractPaletteFromImage(pendingNewTeamLogo);
        if (extracted?.accent) {
          document.getElementById('new-team-color').value = extracted.accent;
        }
        showToast('Logo ready & team color extracted!', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('add-team-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiRequest('/api/teams', {
          method: 'POST',
          body: {
            name: document.getElementById('new-team-name').value,
            shortName: document.getElementById('new-team-short').value,
            color: document.getElementById('new-team-color').value,
            logo: pendingNewTeamLogo,
          },
        });
        e.target.reset();
        pendingNewTeamLogo = '';
        showToast('Team added!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Players tab team switcher & add player form
    document.getElementById('player-team-select').addEventListener('change', (e) => {
      selectedRosterTeamId = e.target.value;
      renderPlayersTab();
    });

    document.getElementById('add-player-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const teamId = document.getElementById('player-team-select').value;
      if (!teamId) return showToast('Select a team first.', 'error');
      try {
        await apiRequest(`/api/teams/${encodeURIComponent(teamId)}/players`, {
          method: 'POST',
          body: {
            name: document.getElementById('new-player-name').value,
            role: document.getElementById('new-player-role').value,
            jersey: document.getElementById('new-player-jersey').value,
            isCaptain: document.getElementById('new-player-captain').checked,
          },
        });
        document.getElementById('new-player-name').value = '';
        document.getElementById('new-player-jersey').value = '';
        document.getElementById('new-player-captain').checked = false;
        showToast('Player added to squad!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    // Tournament logo upload -> auto-extract theme colors
    document.getElementById('tournament-logo-upload').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      try {
        const dataUrl = await compressImageFile(file, 440);
        const extracted = await window.KSPLTheme.extractPaletteFromImage(dataUrl);
        await apiRequest('/api/tournament/branding', {
          method: 'PUT',
          body: {
            logo: dataUrl,
            theme: extracted || undefined,
          },
        });
        showToast('Tournament logo & color theme updated live!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      } finally {
        e.target.value = '';
      }
    });

    document.getElementById('reset-kspl-logo-btn').addEventListener('click', async () => {
      try {
        await apiRequest('/api/tournament/branding', {
          method: 'PUT',
          body: {
            name: 'Koshti Salvi Premier League',
            season: 'Season 3',
            logo: '/assets/kspl-logo.jpg',
            theme: {
              primary: '#0A2240',
              primaryDark: '#061529',
              surface: '#0F2A4D',
              secondary: '#FDF6D8',
              accent: '#E2C063',
              accentText: '#0A2240',
              textOnPrimary: '#FDF6D8',
            },
          },
        });
        showToast('Restored KSPL Season 3 crest & theme!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const clearPinBtn = document.getElementById('clear-pin-btn');
    if (clearPinBtn) {
      clearPinBtn.addEventListener('click', async () => {
        try {
          await apiRequest('/api/tournament/branding', {
            method: 'PUT',
            body: { clearAdminPin: true },
          });
          document.getElementById('admin-pin-input').value = '';
          showToast('Admin PIN removed.', 'info');
        } catch (err) {
          showToast(err.message, 'error');
        }
      });
    }

    document.getElementById('branding-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const primary = document.getElementById('theme-primary-input').value;
      const accent = document.getElementById('theme-accent-input').value;
      const secondary = document.getElementById('theme-secondary-input').value;
      const newPin = document.getElementById('admin-pin-input').value.trim();
      try {
        const body = {
          name: document.getElementById('tournament-name-input').value,
          season: document.getElementById('tournament-season-input').value,
          theme: {
            primary,
            primaryDark: window.KSPLTheme.shadeHex(primary, -0.32),
            surface: window.KSPLTheme.shadeHex(primary, 0.08),
            secondary,
            accent,
            accentText: window.KSPLTheme.bestTextColor(accent),
            textOnPrimary: window.KSPLTheme.bestTextColor(primary),
          },
        };
        if (newPin) body.adminPin = newPin;
        await apiRequest('/api/tournament/branding', {
          method: 'PUT',
          body,
        });
        document.getElementById('admin-pin-input').value = '';
        showToast('Branding & theme saved!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('save-device-name-btn').addEventListener('click', async () => {
      const name = document.getElementById('my-device-name-input').value.trim();
      if (!name) return;
      setDeviceName(name);
      await attemptClaimSlot('');
      showToast('Device renamed.', 'success');
    });

    // Points table listeners
    document.getElementById('pts-team-a').addEventListener('change', syncPointsWinnerSelect);
    document.getElementById('pts-team-b').addEventListener('change', syncPointsWinnerSelect);
    document.getElementById('adj-team').addEventListener('change', syncAdjInputs);

    document.getElementById('add-points-match-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiRequest('/api/points/match', {
          method: 'POST',
          body: {
            teamAId: document.getElementById('pts-team-a').value,
            teamBId: document.getElementById('pts-team-b').value,
            oversLimit: Number(document.getElementById('pts-overs').value) || 6,
            runsA: Number(document.getElementById('pts-runs-a').value) || 0,
            ballsA: parseOversToBalls(document.getElementById('pts-overs-a').value),
            allOutA: document.getElementById('pts-allout-a').checked,
            runsB: Number(document.getElementById('pts-runs-b').value) || 0,
            ballsB: parseOversToBalls(document.getElementById('pts-overs-b').value),
            allOutB: document.getElementById('pts-allout-b').checked,
            winner: document.getElementById('pts-winner').value,
          },
        });
        showToast('Match added to Points Table!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('points-adj-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await apiRequest('/api/points/adjustment', {
          method: 'PUT',
          body: {
            teamId: document.getElementById('adj-team').value,
            played: Number(document.getElementById('adj-played').value) || 0,
            won: Number(document.getElementById('adj-won').value) || 0,
            lost: Number(document.getElementById('adj-lost').value) || 0,
            tied: Number(document.getElementById('adj-tied').value) || 0,
            bonusPoints: Number(document.getElementById('adj-bonus').value) || 0,
            nrrOffset: Number(document.getElementById('adj-nrr').value) || 0,
          },
        });
        showToast('Points adjustment saved!', 'success');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    document.getElementById('adj-reset-btn').addEventListener('click', async () => {
      try {
        await apiRequest('/api/points/adjustment', {
          method: 'PUT',
          body: { teamId: document.getElementById('adj-team').value, reset: true },
        });
        showToast('Team adjustment cleared.', 'info');
      } catch (err) {
        showToast(err.message, 'error');
      }
    });

    const refreshDbBtn = document.getElementById('refresh-db-info-btn');
    if (refreshDbBtn) refreshDbBtn.addEventListener('click', loadDbInfo);
  }

  // Boot
  setupEventListeners();
  apiRequest('/api/state', { includeDeviceId: false })
    .then((state) => {
      appState = state;
      applyBranding(state);
      return attemptClaimSlot();
    })
    .catch(() => attemptClaimSlot());
  connectEvents(handleStateUpdate);
})();
