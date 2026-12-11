(function () {
  'use strict';

  const DEVICE_ID_KEY = 'kspl_admin_device_id';
  const DEVICE_NAME_KEY = 'kspl_admin_device_name';

  function getOrCreateDeviceId() {
    let id = localStorage.getItem(DEVICE_ID_KEY);
    if (!id) {
      id = 'dev-' + (crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2) + Date.now().toString(36));
      localStorage.setItem(DEVICE_ID_KEY, id);
    }
    return id;
  }

  function getDefaultDeviceName() {
    const saved = localStorage.getItem(DEVICE_NAME_KEY);
    if (saved) return saved;
    const ua = navigator.userAgent || '';
    let label = 'Desktop Browser';
    if (/Android/i.test(ua)) label = 'Android Device';
    else if (/iPhone|iPad/i.test(ua)) label = 'iOS Device';
    else if (/Windows/i.test(ua)) label = 'Windows PC';
    else if (/Mac/i.test(ua)) label = 'Mac';
    const shortId = getOrCreateDeviceId().slice(-4).toUpperCase();
    return `${label} (${shortId})`;
  }

  function setDeviceName(name) {
    if (name && name.trim()) {
      localStorage.setItem(DEVICE_NAME_KEY, name.trim().slice(0, 48));
    }
  }

  async function apiRequest(url, options = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    if (options.includeDeviceId !== false) {
      headers['x-device-id'] = getOrCreateDeviceId();
    }
    const resp = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.message || data.error || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function connectEvents(onState) {
    let source = null;
    let closed = false;

    function open() {
      if (closed) return;
      source = new EventSource('/api/events');
      const handleEvent = (ev) => {
        try {
          const parsed = JSON.parse(ev.data);
          if (parsed && parsed.data) {
            onState(parsed.data, parsed.type);
          }
        } catch {
          // ignore malformed SSE
        }
      };
      ['init', 'state_update', 'score_updated', 'match_updated', 'teams_updated', 'branding_updated', 'devices_updated', 'points_updated'].forEach(
        (evtName) => source.addEventListener(evtName, handleEvent)
      );
      source.onerror = () => {
        if (source) source.close();
        if (!closed) {
          setTimeout(open, 2500);
        }
      };
    }

    open();
    return () => {
      closed = true;
      if (source) source.close();
    };
  }

  function formatOvers(legalBalls) {
    const balls = Number(legalBalls) || 0;
    return `${Math.floor(balls / 6)}.${balls % 6}`;
  }

  function calcRunRate(runs, legalBalls) {
    if (!legalBalls) return '0.00';
    return ((runs * 6) / legalBalls).toFixed(2);
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderTeamLogo(team, size = 44) {
    if (!team) return '';
    if (team.logo) {
      return `<img class="team-logo-img" src="${escapeHtml(team.logo)}" alt="${escapeHtml(team.name)} logo" style="width:${size}px;height:${size}px;" />`;
    }
    const bg = team.color || '#E2C063';
    const textCol = window.KSPLTheme ? window.KSPLTheme.bestTextColor(bg) : '#0A2240';
    return `<div class="team-logo-fallback" style="width:${size}px;height:${size}px;background:${escapeHtml(bg)};color:${textCol};font-size:${Math.max(11, Math.round(size * 0.34))}px;">${escapeHtml(team.shortName || team.name.slice(0, 3).toUpperCase())}</div>`;
  }

  function compressImageFile(file, maxSize = 360) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('Invalid image file.'));
        img.onload = () => {
          const scale = Math.min(1, maxSize / Math.max(img.width, img.height));
          const w = Math.max(1, Math.round(img.width * scale));
          const h = Math.max(1, Math.round(img.height * scale));
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          const mime = file.type === 'image/png' || file.type === 'image/svg+xml' ? 'image/png' : 'image/jpeg';
          resolve(canvas.toDataURL(mime, 0.88));
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(file);
    });
  }

  function showToast(message, type = 'info') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      document.body.appendChild(container);
    }
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.classList.add('toast-hide');
      setTimeout(() => el.remove(), 300);
    }, 3200);
  }

  function computePointsTable(state) {
    const teams = state?.teams || [];
    const completed = state?.completedMatches || [];
    const adjustments = state?.pointsAdjustments || {};
    const map = new Map();

    teams.forEach((t) => {
      map.set(t.id, {
        team: t,
        played: 0,
        won: 0,
        lost: 0,
        tied: 0,
        points: 0,
        runsFor: 0,
        oversFor: 0,
        runsAgainst: 0,
        oversAgainst: 0,
        nrr: 0,
      });
    });

    completed.forEach((m) => {
      const a = map.get(m.teamAId);
      const b = map.get(m.teamBId);
      if (!a || !b) return;
      a.played += 1;
      b.played += 1;

      if (m.winnerTeamId === a.team.id) {
        a.won += 1;
        a.points += 2;
        b.lost += 1;
      } else if (m.winnerTeamId === b.team.id) {
        b.won += 1;
        b.points += 2;
        a.lost += 1;
      } else {
        a.tied += 1;
        b.tied += 1;
        a.points += 1;
        b.points += 1;
      }

      const inns = Array.isArray(m.inningsSummary) ? m.inningsSummary : [];
      const oversLimit = Number(m.oversLimit) || 6;
      if (inns.length === 2) {
        inns.forEach((inn) => {
          const batRow = map.get(inn.battingTeamId);
          const oppId = inn.battingTeamId === m.teamAId ? m.teamBId : m.teamAId;
          const bowlRow = map.get(oppId);
          if (!batRow || !bowlRow) return;
          const oversUsed = inn.allOut ? oversLimit : (Number(inn.legalBalls) || 0) / 6;
          const runs = Number(inn.runs) || 0;
          batRow.runsFor += runs;
          batRow.oversFor += oversUsed;
          bowlRow.runsAgainst += runs;
          bowlRow.oversAgainst += oversUsed;
        });
      }
    });

    const rows = Array.from(map.values()).map((row) => {
      const adj = adjustments[row.team.id] || {};
      row.played += Number(adj.played) || 0;
      row.won += Number(adj.won) || 0;
      row.lost += Number(adj.lost) || 0;
      row.tied += Number(adj.tied) || 0;
      row.points = row.won * 2 + row.tied + (Number(adj.bonusPoints) || 0);
      const forRate = row.oversFor > 0 ? row.runsFor / row.oversFor : 0;
      const againstRate = row.oversAgainst > 0 ? row.runsAgainst / row.oversAgainst : 0;
      row.nrr = forRate - againstRate + (Number(adj.nrrOffset) || 0);
      return row;
    });

    rows.sort((x, y) => {
      if (y.points !== x.points) return y.points - x.points;
      if (Math.abs(y.nrr - x.nrr) > 0.0001) return y.nrr - x.nrr;
      if (y.won !== x.won) return y.won - x.won;
      return x.team.name.localeCompare(y.team.name);
    });

    return rows;
  }

  function renderPointsTableHtml(state, highlightTeamId) {
    const rows = computePointsTable(state);
    if (rows.length === 0) {
      return '<div class="muted">No teams in tournament yet.</div>';
    }
    return `
      <div class="table-wrap">
        <table class="score-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Team</th>
              <th class="num">P</th>
              <th class="num">W</th>
              <th class="num">L</th>
              <th class="num">T/NR</th>
              <th class="num">NRR</th>
              <th class="num">PTS</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map((r, idx) => {
                const isHighlight = highlightTeamId && r.team.id === highlightTeamId;
                const nrrStr = (r.nrr >= 0 ? '+' : '') + r.nrr.toFixed(3);
                return `
                  <tr class="${isHighlight ? 'striker-row' : ''}">
                    <td><strong>${idx + 1}</strong></td>
                    <td>
                      <div style="display:flex;align-items:center;gap:10px;">
                        ${renderTeamLogo(r.team, 30)}
                        <div>
                          <strong>${escapeHtml(r.team.name)}</strong>
                          ${isHighlight ? '<span class="pill pill-ok" style="padding:1px 7px;font-size:0.68rem;margin-left:6px;">MY TEAM</span>' : ''}
                          <div class="muted" style="font-size:0.74rem;">${escapeHtml(r.team.shortName)}</div>
                        </div>
                      </div>
                    </td>
                    <td class="num">${r.played}</td>
                    <td class="num">${r.won}</td>
                    <td class="num">${r.lost}</td>
                    <td class="num">${r.tied}</td>
                    <td class="num" style="color:${r.nrr >= 0 ? '#86efac' : '#fca5a5'};">${nrrStr}</td>
                    <td class="num"><strong style="color:var(--brand-accent);font-size:1rem;">${r.points}</strong></td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  window.KSPL = {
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
    computePointsTable,
    renderPointsTableHtml,
  };
})();
