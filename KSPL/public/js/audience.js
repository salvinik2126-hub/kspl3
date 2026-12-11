(function () {
  'use strict';

  const {
    apiRequest,
    connectEvents,
    formatOvers,
    calcRunRate,
    escapeHtml,
    renderTeamLogo,
    renderPointsTableHtml,
  } = window.KSPL;

  const MY_TEAM_STORAGE_KEY = 'kspl_audience_my_team_id';

  let appState = null;
  let myTeamId = new URLSearchParams(window.location.search).get('team') || localStorage.getItem(MY_TEAM_STORAGE_KEY) || '';
  let lastEventSeenAt = 0;
  let activeAudTab = 'all';

  function setMyTeam(teamId) {
    myTeamId = teamId || '';
    if (myTeamId) {
      localStorage.setItem(MY_TEAM_STORAGE_KEY, myTeamId);
    } else {
      localStorage.removeItem(MY_TEAM_STORAGE_KEY);
    }
    const url = new URL(window.location.href);
    if (myTeamId) url.searchParams.set('team', myTeamId);
    else url.searchParams.delete('team');
    window.history.replaceState({}, '', url.toString());
    render();
  }

  function applyBranding(state) {
    if (!state?.tournament) return;
    if (state.tournament.theme) window.KSPLTheme.applyTheme(state.tournament.theme);
    const logoSrc = state.tournament.logo || '/assets/kspl-logo.svg';
    document.getElementById('brand-logo').src = logoSrc;
    document.getElementById('brand-title').textContent = state.tournament.name || 'Koshti Salvi Premier League';
    document.getElementById('brand-sub').textContent = `${state.tournament.season || 'Season 3'} • Audience Live Scoreboard`;
  }

  function render() {
    if (!appState) return;
    applyBranding(appState);

    const teams = appState.teams || [];
    const myTeam = teams.find((t) => t.id === myTeamId) || null;
    if (myTeamId && !myTeam) {
      myTeamId = '';
      localStorage.removeItem(MY_TEAM_STORAGE_KEY);
    }

    const livePill = document.getElementById('audience-live-pill');
    const headerTeamPill = document.getElementById('my-team-header-pill');
    const changeTeamBtn = document.getElementById('change-team-btn');
    const pickerSection = document.getElementById('team-picker-section');
    const mainView = document.getElementById('audience-main-view');

    const m = appState.match;
    if (m && m.status === 'live') {
      livePill.className = 'pill pill-live';
      livePill.innerHTML = '<span class="live-dot"></span> LIVE';
    } else if (m && m.status === 'completed') {
      livePill.className = 'pill pill-ok';
      livePill.textContent = 'FINAL RESULT';
    } else {
      livePill.className = 'pill';
      livePill.textContent = 'STANDBY';
    }

    if (activeAudTab === 'points') {
      headerTeamPill.style.display = myTeam ? 'inline-flex' : 'none';
      if (myTeam) headerTeamPill.textContent = `My Team: ${myTeam.shortName}`;
      changeTeamBtn.style.display = myTeam ? 'inline-flex' : 'none';
      pickerSection.style.display = 'none';
      mainView.style.display = 'none';
      renderPointsTableSection(myTeam);
      return;
    }

    if (!myTeam) {
      headerTeamPill.style.display = 'none';
      changeTeamBtn.style.display = 'none';
      pickerSection.style.display = 'block';
      mainView.style.display = 'none';
      renderTeamPicker(teams);
      renderPointsTableSection(null);
      return;
    }

    headerTeamPill.style.display = 'inline-flex';
    headerTeamPill.textContent = `My Team: ${myTeam.shortName}`;
    changeTeamBtn.style.display = 'inline-flex';
    pickerSection.style.display = 'none';
    mainView.style.display = 'block';

    renderLiveScoreboard(m, teams, myTeam);
    renderMyTeamOnly(myTeam, m);
    renderPointsTableSection(myTeam);
  }

  function renderPointsTableSection(myTeam) {
    const el = document.getElementById('points-table-section');
    if (!el) return;
    el.innerHTML = `
      <div class="card">
        <div class="card-header">
          <h2 class="card-title">Tournament Points Table</h2>
          <span class="pill">Win = 2 pts • Tie/NR = 1 pt</span>
        </div>
        ${renderPointsTableHtml(appState, myTeam ? myTeam.id : '')}
      </div>
    `;
  }

  function renderTeamPicker(teams) {
    const grid = document.getElementById('audience-team-choices');
    if (teams.length === 0) {
      grid.innerHTML = '<div class="muted">No teams have been added to the tournament yet.</div>';
      return;
    }
    grid.innerHTML = teams
      .map(
        (t) => `
      <div class="team-card team-card-selectable" data-pick-team="${escapeHtml(t.id)}" style="border-top: 4px solid ${escapeHtml(t.color || '#E2C063')};">
        <div style="display:flex;align-items:center;gap:14px;">
          ${renderTeamLogo(t, 58)}
          <div>
            <div style="font-weight:800;font-size:1.1rem;">${escapeHtml(t.name)}</div>
            <div class="muted">${escapeHtml(t.shortName)} • ${t.players.length} Players</div>
          </div>
        </div>
        <button class="btn btn-primary btn-sm" type="button">Follow ${escapeHtml(t.shortName)}</button>
      </div>`
      )
      .join('');

    grid.querySelectorAll('[data-pick-team]').forEach((card) => {
      card.addEventListener('click', () => setMyTeam(card.dataset.pickTeam));
    });
  }

  function renderLiveScoreboard(match, teams, myTeam) {
    const section = document.getElementById('live-scoreboard-section');
    if (!match) {
      section.innerHTML = `
        <div class="card scoreboard-hero">
          <div class="card-header">
            <h2 class="card-title">Live Match Scoreboard</h2>
            <span class="pill">No Match Live Yet</span>
          </div>
          <p class="muted" style="margin:0;">Waiting for the Admin Scorer to start a live match. Scoreboard updates automatically in real time.</p>
        </div>
      `;
      return;
    }

    const inn = match.innings[match.currentInningsIndex];
    const batTeam = teams.find((t) => t.id === inn.battingTeamId);
    const bowlTeam = teams.find((t) => t.id === inn.bowlingTeamId);
    const batPlayers = batTeam ? batTeam.players : [];
    const bowlPlayers = bowlTeam ? bowlTeam.players : [];

    const crr = calcRunRate(inn.runs, inn.legalBalls);
    const remainingBalls = Math.max(0, match.oversLimit * 6 - inn.legalBalls);
    const needRuns = match.target ? Math.max(0, match.target - inn.runs) : null;
    const rrr = match.target && remainingBalls > 0 ? ((needRuns * 6) / remainingBalls).toFixed(2) : null;

    let eventBannerHtml = '';
    if (appState.lastEvent && Date.now() - appState.lastEvent.at < 12000) {
      lastEventSeenAt = appState.lastEvent.at;
      eventBannerHtml = `<div class="event-banner event-${escapeHtml(appState.lastEvent.type)}">${escapeHtml(appState.lastEvent.label)}</div>`;
    } else if (lastEventSeenAt && appState.lastEvent?.at === lastEventSeenAt && Date.now() - lastEventSeenAt < 12000) {
      eventBannerHtml = `<div class="event-banner event-${escapeHtml(appState.lastEvent.type)}">${escapeHtml(appState.lastEvent.label)}</div>`;
    }

    const firstInn = match.innings[0];
    const firstInnTeam = firstInn ? teams.find((t) => t.id === firstInn.battingTeamId) : null;
    const striker = batPlayers.find((p) => p.id === inn.strikerId);
    const nonStriker = batPlayers.find((p) => p.id === inn.nonStrikerId);
    const bowler = bowlPlayers.find((p) => p.id === inn.bowlerId);

    const isMyTeamPlaying = match.teamAId === myTeam.id || match.teamBId === myTeam.id;

    section.innerHTML = `
      <div class="card scoreboard-hero">
        ${eventBannerHtml}
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <h2 class="card-title">${escapeHtml(match.title)}</h2>
            ${isMyTeamPlaying ? `<span class="pill pill-ok">Your Team Playing</span>` : ''}
          </div>
          <span class="pill">${match.status === 'live' ? `Innings ${match.currentInningsIndex + 1} • ${match.oversLimit} Ov` : escapeHtml(match.status.toUpperCase())}</span>
        </div>

        ${
          match.resultText
            ? `<div style="margin-bottom:12px;padding:8px 12px;border-radius:10px;background:rgba(var(--brand-accent-rgb),0.15);border:1px solid rgba(var(--brand-accent-rgb),0.38);font-weight:800;color:var(--brand-accent);">
                ${escapeHtml(match.resultText)}
               </div>`
            : ''
        }

        <div class="score-headline">
          <div class="batting-team-block">
            ${renderTeamLogo(batTeam, 62)}
            <div>
              <div style="font-size:0.86rem;font-weight:800;color:var(--brand-accent);text-transform:uppercase;">
                ${escapeHtml(batTeam?.name || 'Batting')} ${batTeam?.id === myTeam.id ? '★' : ''}
              </div>
              <div class="big-score">${inn.runs}/${inn.wickets}</div>
              <div class="big-overs">Overs ${formatOvers(inn.legalBalls)} / ${match.oversLimit}</div>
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
            <div class="metric-box">
              <div class="metric-label">Bowling</div>
              <div class="metric-value" style="font-size:0.95rem;">${escapeHtml(bowlTeam?.shortName || '')}</div>
            </div>
          </div>
        </div>

        ${
          match.currentInningsIndex === 1 && firstInnTeam
            ? `<div class="muted" style="margin-top:8px;">1st Innings: <strong>${escapeHtml(firstInnTeam.name)}</strong> ${firstInn.runs}/${firstInn.wickets} (${formatOvers(firstInn.legalBalls)} ov)</div>`
            : ''
        }

        <div class="over-balls">
          <span class="muted" style="font-weight:700;">THIS OVER:</span>
          ${
            inn.currentOverBalls.length === 0
              ? '<span class="muted">Over starting...</span>'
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

        <div class="grid-2" style="margin-top:16px;">
          <div class="table-wrap">
            <table class="score-table">
              <thead>
                <tr>
                  <th>Batters</th>
                  <th class="num">R</th>
                  <th class="num">B</th>
                  <th class="num">4s</th>
                  <th class="num">6s</th>
                  <th class="num">SR</th>
                </tr>
              </thead>
              <tbody>
                ${[
                  { p: striker, s: striker ? inn.batsmen[striker.id] : null, star: true },
                  { p: nonStriker, s: nonStriker ? inn.batsmen[nonStriker.id] : null, star: false },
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
                  .join('') || '<tr><td colspan="6" class="muted">Waiting for batters</td></tr>'}
              </tbody>
            </table>
          </div>

          <div class="table-wrap">
            <table class="score-table">
              <thead>
                <tr>
                  <th>Bowler</th>
                  <th class="num">O</th>
                  <th class="num">M</th>
                  <th class="num">R</th>
                  <th class="num">W</th>
                  <th class="num">ECON</th>
                </tr>
              </thead>
              <tbody>
                ${
                  bowler && inn.bowlers[bowler.id]
                    ? (() => {
                        const bs = inn.bowlers[bowler.id];
                        return `<tr>
                          <td><strong>${escapeHtml(bowler.name)}</strong></td>
                          <td class="num">${formatOvers(bs.legalBalls)}</td>
                          <td class="num">${bs.maidens}</td>
                          <td class="num">${bs.runs}</td>
                          <td class="num"><strong>${bs.wickets}</strong></td>
                          <td class="num">${calcRunRate(bs.runs, bs.legalBalls)}</td>
                        </tr>`;
                      })()
                    : '<tr><td colspan="6" class="muted">Waiting for bowler</td></tr>'
                }
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;
  }

  function renderMyTeamOnly(myTeam, match) {
    const section = document.getElementById('my-team-section');

    // Collect only THIS team's match batting/bowling stats if they are in the active match
    let teamBattingHtml = '';
    let teamBowlingHtml = '';
    if (match) {
      const myBatInnings = match.innings.find((inn) => inn.battingTeamId === myTeam.id);
      const myBowlInnings = match.innings.find((inn) => inn.bowlingTeamId === myTeam.id);

      if (myBatInnings) {
        const rows = myTeam.players
          .filter((p) => myBatInnings.batsmen[p.id])
          .map((p) => {
            const s = myBatInnings.batsmen[p.id];
            return `<tr>
              <td><strong>${escapeHtml(p.name)}</strong><div class="muted" style="font-size:0.75rem;">${escapeHtml(s.dismissalText)}</div></td>
              <td class="num"><strong>${s.runs}</strong></td>
              <td class="num">${s.balls}</td>
              <td class="num">${s.fours}</td>
              <td class="num">${s.sixes}</td>
            </tr>`;
          })
          .join('');
        if (rows) {
          teamBattingHtml = `
            <div style="margin-top:14px;">
              <h4 style="margin:0 0 8px;color:var(--brand-accent);font-size:0.85rem;text-transform:uppercase;">${escapeHtml(myTeam.shortName)} Batting Card</h4>
              <div class="table-wrap"><table class="score-table"><thead><tr><th>Player</th><th class="num">R</th><th class="num">B</th><th class="num">4s</th><th class="num">6s</th></tr></thead><tbody>${rows}</tbody></table></div>
            </div>`;
        }
      }

      if (myBowlInnings) {
        const rows = myTeam.players
          .filter((p) => myBowlInnings.bowlers[p.id])
          .map((p) => {
            const b = myBowlInnings.bowlers[p.id];
            return `<tr>
              <td><strong>${escapeHtml(p.name)}</strong></td>
              <td class="num">${formatOvers(b.legalBalls)}</td>
              <td class="num">${b.maidens}</td>
              <td class="num">${b.runs}</td>
              <td class="num"><strong>${b.wickets}</strong></td>
            </tr>`;
          })
          .join('');
        if (rows) {
          teamBowlingHtml = `
            <div style="margin-top:14px;">
              <h4 style="margin:0 0 8px;color:var(--brand-accent);font-size:0.85rem;text-transform:uppercase;">${escapeHtml(myTeam.shortName)} Bowling Card</h4>
              <div class="table-wrap"><table class="score-table"><thead><tr><th>Bowler</th><th class="num">O</th><th class="num">M</th><th class="num">R</th><th class="num">W</th></tr></thead><tbody>${rows}</tbody></table></div>
            </div>`;
        }
      }
    }

    section.innerHTML = `
      <div class="card" style="border-top: 4px solid ${escapeHtml(myTeam.color || '#E2C063')};">
        <div class="card-header">
          <div style="display:flex;align-items:center;gap:14px;">
            ${renderTeamLogo(myTeam, 58)}
            <div>
              <h2 class="card-title">${escapeHtml(myTeam.name)}</h2>
              <div class="muted">${escapeHtml(myTeam.shortName)} • My Team Squad (${myTeam.players.length} Players)</div>
            </div>
          </div>
          <span class="pill">My Team Only</span>
        </div>

        <div class="grid-2">
          <div>
            <h4 style="margin:0 0 10px;color:var(--brand-accent);font-size:0.85rem;text-transform:uppercase;">Team Roster</h4>
            <div class="player-list">
              ${
                myTeam.players.length === 0
                  ? '<div class="muted">No players added to this team yet.</div>'
                  : myTeam.players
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
                  </div>`
                      )
                      .join('')
              }
            </div>
          </div>

          <div>
            ${
              teamBattingHtml || teamBowlingHtml
                ? `${teamBattingHtml}${teamBowlingHtml}`
                : `<div class="card" style="background:rgba(0,0,0,0.2);">
                    <h4 style="margin:0 0 6px;color:var(--brand-accent);">Team Match Stats</h4>
                    <p class="muted" style="margin:0;">Your team's live batting and bowling scorecard appears here whenever ${escapeHtml(myTeam.name)} takes the field.</p>
                   </div>`
            }
          </div>
        </div>
      </div>
    `;
  }

  document.getElementById('change-team-btn').addEventListener('click', () => setMyTeam(''));

  document.querySelectorAll('[data-aud-tab]').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeAudTab = btn.dataset.audTab || 'all';
      document.querySelectorAll('[data-aud-tab]').forEach((b) => b.classList.toggle('active', b === btn));
      render();
    });
  });

  apiRequest('/api/state', { includeDeviceId: false })
    .then((state) => {
      appState = state;
      render();
    })
    .catch(() => {});

  connectEvents((state) => {
    appState = state;
    render();
  });
})();
