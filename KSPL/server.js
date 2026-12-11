'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const MAX_ADMIN_DEVICES = 2;

const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DATA_FILE = path.join(DATA_DIR, 'tournament.json');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
};

const DEFAULT_THEME = {
  primary: '#0A2240',
  primaryDark: '#061529',
  surface: '#0F2A4D',
  secondary: '#FDF6D8',
  accent: '#E2C063',
  accentText: '#0A2240',
  textOnPrimary: '#FDF6D8',
};

function createInitialState() {
  const team1Id = 'team-kspl-royals';
  const team2Id = 'team-kspl-strikers';

  return {
    tournament: {
      name: 'Koshti Salvi Premier League',
      season: 'Season 3',
      logo: '/assets/kspl-logo.jpg',
      theme: { ...DEFAULT_THEME },
      adminPin: '',
    },
    adminDevices: [],
    teams: [
      {
        id: team1Id,
        name: 'Salvi Royals',
        shortName: 'SLR',
        color: '#E2C063',
        logo: '',
        players: [
          { id: 'p-slr-1', name: 'Aarav Koshti', role: 'Batsman', jersey: 7, isCaptain: true },
          { id: 'p-slr-2', name: 'Rohan Salvi', role: 'Wicketkeeper', jersey: 18, isCaptain: false },
          { id: 'p-slr-3', name: 'Vikram Patil', role: 'All-Rounder', jersey: 12, isCaptain: false },
          { id: 'p-slr-4', name: 'Siddharth Joshi', role: 'Bowler', jersey: 24, isCaptain: false },
          { id: 'p-slr-5', name: 'Karan More', role: 'Bowler', jersey: 99, isCaptain: false },
          { id: 'p-slr-6', name: 'Omkar Desai', role: 'Batsman', jersey: 45, isCaptain: false },
        ],
      },
      {
        id: team2Id,
        name: 'Koshti Strikers',
        shortName: 'KSS',
        color: '#5EC2F2',
        logo: '',
        players: [
          { id: 'p-kss-1', name: 'Pratik Salvi', role: 'All-Rounder', jersey: 10, isCaptain: true },
          { id: 'p-kss-2', name: 'Nikhil Shinde', role: 'Batsman', jersey: 33, isCaptain: false },
          { id: 'p-kss-3', name: 'Aditya Kulkarni', role: 'Wicketkeeper', jersey: 1, isCaptain: false },
          { id: 'p-kss-4', name: 'Mayur Jadhav', role: 'Bowler', jersey: 14, isCaptain: false },
          { id: 'p-kss-5', name: 'Tejas Sawant', role: 'Bowler', jersey: 55, isCaptain: false },
          { id: 'p-kss-6', name: 'Yash Pawar', role: 'Batsman', jersey: 21, isCaptain: false },
        ],
      },
    ],
    match: null,
    completedMatches: [],
    pointsAdjustments: {},
    undoStack: [],
    lastEvent: null,
    updatedAt: new Date().toISOString(),
  };
}

function ensureDataStore() {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  if (!fs.existsSync(DATA_FILE)) {
    const initial = createInitialState();
    fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed.tournament) parsed.tournament = createInitialState().tournament;
    if (!parsed.tournament.theme) parsed.tournament.theme = { ...DEFAULT_THEME };
    if (!Array.isArray(parsed.adminDevices)) parsed.adminDevices = [];
    if (!Array.isArray(parsed.teams)) parsed.teams = [];
    if (!Array.isArray(parsed.completedMatches)) parsed.completedMatches = [];
    if (!parsed.pointsAdjustments || typeof parsed.pointsAdjustments !== 'object') parsed.pointsAdjustments = {};
    if (!Array.isArray(parsed.undoStack)) parsed.undoStack = [];
    return parsed;
  } catch (err) {
    console.error('Failed to read tournament.json, recreating:', err);
    const initial = createInitialState();
    fs.writeFileSync(DATA_FILE, JSON.stringify(initial, null, 2), 'utf8');
    return initial;
  }
}

let state = ensureDataStore();
const sseClients = new Set();

function saveState() {
  state.updatedAt = new Date().toISOString();
  const tmpFile = `${DATA_FILE}.tmp`;
  fs.writeFileSync(tmpFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpFile, DATA_FILE);
}

function getPublicState() {
  return {
    tournament: {
      name: state.tournament.name,
      season: state.tournament.season,
      logo: state.tournament.logo,
      theme: state.tournament.theme,
      hasPin: Boolean(state.tournament.adminPin),
    },
    adminDevices: state.adminDevices.map((d) => ({
      slot: d.slot,
      deviceId: d.deviceId,
      deviceName: d.deviceName,
      claimedAt: d.claimedAt,
      lastSeenAt: d.lastSeenAt,
    })),
    maxAdminDevices: MAX_ADMIN_DEVICES,
    teams: state.teams,
    match: state.match,
    completedMatches: state.completedMatches,
    pointsAdjustments: state.pointsAdjustments || {},
    canUndo: Array.isArray(state.undoStack) && state.undoStack.length > 0,
    lastEvent: state.lastEvent,
    updatedAt: state.updatedAt,
  };
}

function broadcast(eventType = 'state_update') {
  const payload = JSON.stringify({ type: eventType, data: getPublicState() });
  const frame = `event: ${eventType}\ndata: ${payload}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(frame);
    } catch {
      sseClients.delete(res);
    }
  }
}

function sendJson(res, statusCode, body) {
  const json = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(json);
}

function readJsonBody(req, maxBytes = 8 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        resolve(parsed);
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });
    req.on('error', reject);
  });
}

function getDeviceId(req) {
  const id = req.headers['x-device-id'];
  return typeof id === 'string' ? id.trim() : '';
}

function requireAuthorizedDevice(req, res) {
  const deviceId = getDeviceId(req);
  if (!deviceId) {
    sendJson(res, 403, {
      error: 'DEVICE_ID_MISSING',
      message: 'Missing device identifier. Open the Admin console to claim a scorer slot.',
    });
    return null;
  }
  const found = state.adminDevices.find((d) => d.deviceId === deviceId);
  if (!found) {
    sendJson(res, 403, {
      error: 'DEVICE_NOT_AUTHORIZED',
      message: 'This device is not one of the 2 active scorer devices.',
      adminDevices: state.adminDevices,
    });
    return null;
  }
  found.lastSeenAt = new Date().toISOString();
  return found;
}

function findTeam(teamId) {
  return state.teams.find((t) => t.id === teamId) || null;
}

function findPlayer(team, playerId) {
  if (!team || !playerId) return null;
  return team.players.find((p) => p.id === playerId) || null;
}

function createInnings(battingTeamId, bowlingTeamId) {
  return {
    battingTeamId,
    bowlingTeamId,
    runs: 0,
    wickets: 0,
    legalBalls: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
    strikerId: null,
    nonStrikerId: null,
    bowlerId: null,
    lastBowlerId: null,
    batsmen: {},
    bowlers: {},
    currentOverBalls: [],
    ballHistory: [],
    completed: false,
  };
}

function ensureBatsmanStat(innings, playerId) {
  if (!playerId) return null;
  if (!innings.batsmen[playerId]) {
    innings.batsmen[playerId] = {
      runs: 0,
      balls: 0,
      fours: 0,
      sixes: 0,
      out: false,
      dismissalText: 'not out',
    };
  }
  return innings.batsmen[playerId];
}

function ensureBowlerStat(innings, playerId) {
  if (!playerId) return null;
  if (!innings.bowlers[playerId]) {
    innings.bowlers[playerId] = {
      legalBalls: 0,
      maidens: 0,
      runs: 0,
      wickets: 0,
      currentOverRuns: 0,
    };
  }
  return innings.bowlers[playerId];
}

function pushUndoSnapshot() {
  if (!state.match) return;
  state.undoStack.push({
    match: JSON.parse(JSON.stringify(state.match)),
    lastEvent: state.lastEvent ? { ...state.lastEvent } : null,
  });
  if (state.undoStack.length > 300) {
    state.undoStack.shift();
  }
}

function swapStrike(innings) {
  const temp = innings.strikerId;
  innings.strikerId = innings.nonStrikerId;
  innings.nonStrikerId = temp;
}

function getMaxWickets(innings) {
  const team = findTeam(innings.battingTeamId);
  const squadSize = team ? team.players.length : 11;
  return Math.max(1, Math.min(10, squadSize - 1));
}

function finalizeInningsOrMatch(match, inningsIndex) {
  const inn = match.innings[inningsIndex];
  const maxWickets = getMaxWickets(inn);
  const maxBalls = match.oversLimit * 6;
  const battingTeam = findTeam(inn.battingTeamId);
  const bowlingTeam = findTeam(inn.bowlingTeamId);

  if (inningsIndex === 0) {
    if (inn.wickets >= maxWickets || inn.legalBalls >= maxBalls) {
      inn.completed = true;
      match.target = inn.runs + 1;
      match.status = 'innings_break';
      match.resultText = `${battingTeam ? battingTeam.name : 'Team 1'} scored ${inn.runs}/${inn.wickets}. Target: ${match.target}`;
    }
    return;
  }

  // Second innings
  const target = match.target;
  if (inn.runs >= target) {
    inn.completed = true;
    match.status = 'completed';
    const wicketsLeft = Math.max(1, maxWickets - inn.wickets);
    match.winnerTeamId = inn.battingTeamId;
    match.resultText = `${battingTeam ? battingTeam.name : 'Batting Team'} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? '' : 's'}!`;
    archiveCompletedMatch(match);
  } else if (inn.wickets >= maxWickets || inn.legalBalls >= maxBalls) {
    inn.completed = true;
    match.status = 'completed';
    if (inn.runs === target - 1) {
      match.winnerTeamId = null;
      match.resultText = 'Match Tied!';
    } else {
      const margin = target - 1 - inn.runs;
      match.winnerTeamId = inn.bowlingTeamId;
      match.resultText = `${bowlingTeam ? bowlingTeam.name : 'Bowling Team'} won by ${margin} run${margin === 1 ? '' : 's'}!`;
    }
    archiveCompletedMatch(match);
  }
}

function archiveCompletedMatch(match) {
  const exists = state.completedMatches.some((m) => m.id === match.id);
  if (!exists) {
    state.completedMatches.unshift({
      id: match.id,
      teamAId: match.teamAId,
      teamBId: match.teamBId,
      oversLimit: match.oversLimit,
      resultText: match.resultText,
      winnerTeamId: match.winnerTeamId,
      completedAt: new Date().toISOString(),
      inningsSummary: match.innings.map((inn) => ({
        battingTeamId: inn.battingTeamId,
        runs: inn.runs,
        wickets: inn.wickets,
        legalBalls: inn.legalBalls,
        allOut: inn.wickets >= getMaxWickets(inn),
      })),
    });
  }
}

function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method;

  // Health & state
  if (method === 'GET' && pathname === '/api/state') {
    return sendJson(res, 200, getPublicState());
  }

  // Server-Sent Events stream for real-time updates
  if (method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    const initPayload = JSON.stringify({ type: 'init', data: getPublicState() });
    res.write(`event: init\ndata: ${initPayload}\n\n`);
    sseClients.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 20000);
    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
    return;
  }

  // Claim 1 of max 2 admin scorer slots
  if (method === 'POST' && pathname === '/api/admin/claim') {
    return readJsonBody(req)
      .then((body) => {
        const deviceId = String(body.deviceId || getDeviceId(req) || '').trim();
        if (!deviceId) {
          return sendJson(res, 400, { error: 'INVALID_DEVICE_ID', message: 'Device ID is required.' });
        }
        const deviceName = String(body.deviceName || 'Scorer Device').trim().slice(0, 48) || 'Scorer Device';
        const pin = String(body.pin || '');

        if (state.tournament.adminPin && pin !== state.tournament.adminPin) {
          const alreadyAuthorized = state.adminDevices.some((d) => d.deviceId === deviceId);
          if (!alreadyAuthorized) {
            return sendJson(res, 401, {
              error: 'INVALID_PIN',
              message: 'Incorrect Admin PIN.',
              hasPin: true,
              adminDevices: state.adminDevices,
            });
          }
        }

        const existing = state.adminDevices.find((d) => d.deviceId === deviceId);
        const now = new Date().toISOString();
        if (existing) {
          existing.deviceName = deviceName;
          existing.lastSeenAt = now;
          saveState();
          broadcast('devices_updated');
          return sendJson(res, 200, {
            authorized: true,
            slot: existing.slot,
            devices: state.adminDevices,
            maxAdminDevices: MAX_ADMIN_DEVICES,
          });
        }

        if (state.adminDevices.length >= MAX_ADMIN_DEVICES) {
          return sendJson(res, 403, {
            authorized: false,
            error: 'DEVICE_LIMIT_REACHED',
            message: 'Live scoring is locked to 2 active devices. Release a slot from an active device to take control.',
            devices: state.adminDevices,
            maxAdminDevices: MAX_ADMIN_DEVICES,
          });
        }

        const takenSlots = new Set(state.adminDevices.map((d) => d.slot));
        const slot = takenSlots.has(1) ? 2 : 1;
        state.adminDevices.push({
          slot,
          deviceId,
          deviceName,
          claimedAt: now,
          lastSeenAt: now,
        });
        state.adminDevices.sort((a, b) => a.slot - b.slot);
        saveState();
        broadcast('devices_updated');
        return sendJson(res, 200, {
          authorized: true,
          slot,
          devices: state.adminDevices,
          maxAdminDevices: MAX_ADMIN_DEVICES,
        });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Heartbeat from active admin device
  if (method === 'POST' && pathname === '/api/admin/heartbeat') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    saveState();
    return sendJson(res, 200, { ok: true, slot: device.slot, devices: state.adminDevices });
  }

  // Release a scorer device slot
  if (method === 'POST' && pathname === '/api/admin/release') {
    return readJsonBody(req)
      .then((body) => {
        const callerId = getDeviceId(req);
        const targetDeviceId = String(body.targetDeviceId || callerId || '').trim();
        const pin = String(body.pin || '');
        const callerIsAuthorized = state.adminDevices.some((d) => d.deviceId === callerId);
        const pinOverride = Boolean(state.tournament.adminPin && pin === state.tournament.adminPin);

        if (!callerIsAuthorized && !pinOverride) {
          return sendJson(res, 403, {
            error: 'NOT_ALLOWED',
            message: 'Only an active scorer device (or Admin PIN if configured) can release a scorer slot.',
          });
        }

        const before = state.adminDevices.length;
        state.adminDevices = state.adminDevices.filter((d) => d.deviceId !== targetDeviceId);
        if (state.adminDevices.length !== before) {
          saveState();
          broadcast('devices_updated');
        }
        return sendJson(res, 200, {
          ok: true,
          devices: state.adminDevices,
          maxAdminDevices: MAX_ADMIN_DEVICES,
        });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Update tournament branding, logo & dynamic theme
  if (method === 'PUT' && pathname === '/api/tournament/branding') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    return readJsonBody(req)
      .then((body) => {
        if (typeof body.name === 'string' && body.name.trim()) {
          state.tournament.name = body.name.trim().slice(0, 80);
        }
        if (typeof body.season === 'string') {
          state.tournament.season = body.season.trim().slice(0, 40);
        }
        if (typeof body.logo === 'string' && body.logo.trim()) {
          state.tournament.logo = body.logo.trim();
        }
        if (body.theme && typeof body.theme === 'object') {
          state.tournament.theme = {
            ...DEFAULT_THEME,
            ...state.tournament.theme,
            ...body.theme,
          };
        }
        if (body.clearAdminPin === true) {
          state.tournament.adminPin = '';
        } else if (typeof body.adminPin === 'string' && body.adminPin.trim()) {
          state.tournament.adminPin = body.adminPin.trim().slice(0, 20);
        }
        saveState();
        broadcast('branding_updated');
        return sendJson(res, 200, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Create team
  if (method === 'POST' && pathname === '/api/teams') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    return readJsonBody(req)
      .then((body) => {
        const name = String(body.name || '').trim();
        if (!name) return sendJson(res, 400, { error: 'TEAM_NAME_REQUIRED', message: 'Team name is required.' });
        const shortName =
          String(body.shortName || '')
            .trim()
            .toUpperCase()
            .slice(0, 5) ||
          name
            .split(/\s+/)
            .map((w) => w[0])
            .join('')
            .toUpperCase()
            .slice(0, 4);
        const team = {
          id: `team-${crypto.randomUUID().slice(0, 8)}`,
          name: name.slice(0, 50),
          shortName,
          color: String(body.color || '#E2C063').trim(),
          logo: typeof body.logo === 'string' ? body.logo : '',
          players: [],
        };
        state.teams.push(team);
        saveState();
        broadcast('teams_updated');
        return sendJson(res, 201, { team, state: getPublicState() });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Update team (including modifying team logo & color)
  const teamMatch = pathname.match(/^\/api\/teams\/([^/]+)$/);
  if (teamMatch && method === 'PUT') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    const team = findTeam(decodeURIComponent(teamMatch[1]));
    if (!team) return sendJson(res, 404, { error: 'TEAM_NOT_FOUND' });
    return readJsonBody(req)
      .then((body) => {
        if (typeof body.name === 'string' && body.name.trim()) team.name = body.name.trim().slice(0, 50);
        if (typeof body.shortName === 'string' && body.shortName.trim()) {
          team.shortName = body.shortName.trim().toUpperCase().slice(0, 5);
        }
        if (typeof body.color === 'string' && body.color.trim()) team.color = body.color.trim();
        if (typeof body.logo === 'string') team.logo = body.logo;
        saveState();
        broadcast('teams_updated');
        return sendJson(res, 200, { team, state: getPublicState() });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Delete team
  if (teamMatch && method === 'DELETE') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    const teamId = decodeURIComponent(teamMatch[1]);
    if (
      state.match &&
      state.match.status !== 'completed' &&
      (state.match.teamAId === teamId || state.match.teamBId === teamId)
    ) {
      return sendJson(res, 400, {
        error: 'TEAM_IN_ACTIVE_MATCH',
        message: 'End the active match before deleting a playing team.',
      });
    }
    state.teams = state.teams.filter((t) => t.id !== teamId);
    saveState();
    broadcast('teams_updated');
    return sendJson(res, 200, getPublicState());
  }

  // Add player to team
  const addPlayerMatch = pathname.match(/^\/api\/teams\/([^/]+)\/players$/);
  if (addPlayerMatch && method === 'POST') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    const team = findTeam(decodeURIComponent(addPlayerMatch[1]));
    if (!team) return sendJson(res, 404, { error: 'TEAM_NOT_FOUND' });
    return readJsonBody(req)
      .then((body) => {
        const name = String(body.name || '').trim();
        if (!name) return sendJson(res, 400, { error: 'PLAYER_NAME_REQUIRED', message: 'Player name is required.' });
        const isCaptain = Boolean(body.isCaptain);
        if (isCaptain) {
          team.players.forEach((p) => {
            p.isCaptain = false;
          });
        }
        const player = {
          id: `p-${crypto.randomUUID().slice(0, 8)}`,
          name: name.slice(0, 50),
          role: String(body.role || 'All-Rounder').trim(),
          jersey: body.jersey !== undefined && body.jersey !== '' ? Number(body.jersey) : null,
          isCaptain,
        };
        team.players.push(player);
        saveState();
        broadcast('teams_updated');
        return sendJson(res, 201, { player, state: getPublicState() });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Update / Delete player
  const playerMatch = pathname.match(/^\/api\/teams\/([^/]+)\/players\/([^/]+)$/);
  if (playerMatch && method === 'PUT') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    const team = findTeam(decodeURIComponent(playerMatch[1]));
    if (!team) return sendJson(res, 404, { error: 'TEAM_NOT_FOUND' });
    const player = findPlayer(team, decodeURIComponent(playerMatch[2]));
    if (!player) return sendJson(res, 404, { error: 'PLAYER_NOT_FOUND' });
    return readJsonBody(req)
      .then((body) => {
        if (typeof body.name === 'string' && body.name.trim()) player.name = body.name.trim().slice(0, 50);
        if (typeof body.role === 'string' && body.role.trim()) player.role = body.role.trim();
        if (body.jersey !== undefined) player.jersey = body.jersey === '' || body.jersey === null ? null : Number(body.jersey);
        if (typeof body.isCaptain === 'boolean') {
          if (body.isCaptain) team.players.forEach((p) => { p.isCaptain = false; });
          player.isCaptain = body.isCaptain;
        }
        saveState();
        broadcast('teams_updated');
        return sendJson(res, 200, { player, state: getPublicState() });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  if (playerMatch && method === 'DELETE') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    const team = findTeam(decodeURIComponent(playerMatch[1]));
    if (!team) return sendJson(res, 404, { error: 'TEAM_NOT_FOUND' });
    const playerId = decodeURIComponent(playerMatch[2]);
    team.players = team.players.filter((p) => p.id !== playerId);
    saveState();
    broadcast('teams_updated');
    return sendJson(res, 200, getPublicState());
  }

  // Start / setup a new match
  if (method === 'POST' && pathname === '/api/match/setup') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    return readJsonBody(req)
      .then((body) => {
        const teamA = findTeam(body.teamAId);
        const teamB = findTeam(body.teamBId);
        if (!teamA || !teamB || teamA.id === teamB.id) {
          return sendJson(res, 400, { error: 'INVALID_TEAMS', message: 'Select two different teams.' });
        }
        if (teamA.players.length < 2 || teamB.players.length < 2) {
          return sendJson(res, 400, {
            error: 'NOT_ENOUGH_PLAYERS',
            message: 'Both teams must have at least 2 players to start a match.',
          });
        }
        const oversLimit = Math.max(1, Math.min(50, Number(body.oversLimit) || 6));
        const tossWinnerId = body.tossWinnerId === teamB.id ? teamB.id : teamA.id;
        const tossDecision = body.tossDecision === 'bowl' ? 'bowl' : 'bat';
        const firstBatId =
          tossDecision === 'bat'
            ? tossWinnerId
            : tossWinnerId === teamA.id
            ? teamB.id
            : teamA.id;
        const firstBowlId = firstBatId === teamA.id ? teamB.id : teamA.id;

        state.undoStack = [];
        state.lastEvent = null;
        state.match = {
          id: `match-${crypto.randomUUID().slice(0, 8)}`,
          title: String(body.title || `${teamA.shortName} vs ${teamB.shortName}`).trim(),
          teamAId: teamA.id,
          teamBId: teamB.id,
          oversLimit,
          tossWinnerId,
          tossDecision,
          currentInningsIndex: 0,
          target: null,
          status: 'live',
          winnerTeamId: null,
          resultText: '',
          startedAt: new Date().toISOString(),
          innings: [createInnings(firstBatId, firstBowlId)],
        };

        // Pre-populate openers/bowler if provided
        const inn = state.match.innings[0];
        if (body.strikerId) {
          inn.strikerId = body.strikerId;
          ensureBatsmanStat(inn, body.strikerId);
        }
        if (body.nonStrikerId && body.nonStrikerId !== body.strikerId) {
          inn.nonStrikerId = body.nonStrikerId;
          ensureBatsmanStat(inn, body.nonStrikerId);
        }
        if (body.bowlerId) {
          inn.bowlerId = body.bowlerId;
          ensureBowlerStat(inn, body.bowlerId);
        }

        saveState();
        broadcast('match_updated');
        return sendJson(res, 200, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Set active striker / non-striker / bowler
  if (method === 'POST' && pathname === '/api/match/players') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    if (!state.match) return sendJson(res, 400, { error: 'NO_ACTIVE_MATCH' });
    return readJsonBody(req)
      .then((body) => {
        const inn = state.match.innings[state.match.currentInningsIndex];
        if (!inn) return sendJson(res, 400, { error: 'NO_INNINGS' });
        pushUndoSnapshot();

        if (body.strikerId !== undefined) {
          inn.strikerId = body.strikerId || null;
          if (inn.strikerId) ensureBatsmanStat(inn, inn.strikerId);
        }
        if (body.nonStrikerId !== undefined) {
          inn.nonStrikerId = body.nonStrikerId || null;
          if (inn.nonStrikerId) ensureBatsmanStat(inn, inn.nonStrikerId);
        }
        if (body.bowlerId !== undefined) {
          inn.bowlerId = body.bowlerId || null;
          if (inn.bowlerId) ensureBowlerStat(inn, inn.bowlerId);
        }
        if (body.swapStrike) {
          swapStrike(inn);
        }
        saveState();
        broadcast('score_updated');
        return sendJson(res, 200, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Record a ball
  if (method === 'POST' && pathname === '/api/match/ball') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    if (!state.match || state.match.status !== 'live') {
      return sendJson(res, 400, { error: 'MATCH_NOT_LIVE', message: 'Match is not currently live.' });
    }
    return readJsonBody(req)
      .then((body) => {
        const idx = state.match.currentInningsIndex;
        const inn = state.match.innings[idx];
        if (!inn || inn.completed) {
          return sendJson(res, 400, { error: 'INNINGS_COMPLETED', message: 'Current innings has already ended.' });
        }
        if (!inn.strikerId || !inn.nonStrikerId || !inn.bowlerId) {
          return sendJson(res, 400, {
            error: 'PLAYERS_NOT_SELECTED',
            message: 'Select Striker, Non-Striker, and Bowler before recording a ball.',
          });
        }

        pushUndoSnapshot();

        const extraType = body.extraType || null; // null | 'WD' | 'NB' | 'B' | 'LB'
        const runsInput = Math.max(0, Math.min(7, Number(body.runs) || 0));
        const isWicket = Boolean(body.isWicket);
        const dismissalType = String(body.dismissalType || 'Bowled');
        const outBatterRole = body.outBatterRole === 'nonStriker' ? 'nonStriker' : 'striker';

        const strikerStat = ensureBatsmanStat(inn, inn.strikerId);
        const bowlerStat = ensureBowlerStat(inn, inn.bowlerId);

        let isLegalDelivery = true;
        let teamRunsAdded = 0;
        let bowlerRunsAdded = 0;
        let batRunsAdded = 0;
        let label = '';

        if (extraType === 'WD') {
          isLegalDelivery = false;
          teamRunsAdded = 1 + runsInput;
          bowlerRunsAdded = 1 + runsInput;
          inn.extras.wides += teamRunsAdded;
          inn.extras.total += teamRunsAdded;
          label = runsInput > 0 ? `WD+${runsInput}` : 'WD';
        } else if (extraType === 'NB') {
          isLegalDelivery = false;
          batRunsAdded = runsInput;
          teamRunsAdded = 1 + runsInput;
          bowlerRunsAdded = 1 + runsInput;
          inn.extras.noBalls += 1;
          inn.extras.total += 1;
          strikerStat.balls += 1;
          strikerStat.runs += batRunsAdded;
          if (batRunsAdded === 4) strikerStat.fours += 1;
          if (batRunsAdded === 6) strikerStat.sixes += 1;
          label = runsInput > 0 ? `NB+${runsInput}` : 'NB';
        } else if (extraType === 'B' || extraType === 'LB') {
          isLegalDelivery = true;
          teamRunsAdded = runsInput;
          strikerStat.balls += 1;
          if (extraType === 'B') inn.extras.byes += runsInput;
          else inn.extras.legByes += runsInput;
          inn.extras.total += runsInput;
          label = `${runsInput}${extraType}`;
        } else {
          isLegalDelivery = true;
          batRunsAdded = runsInput;
          teamRunsAdded = runsInput;
          bowlerRunsAdded = runsInput;
          strikerStat.balls += 1;
          strikerStat.runs += batRunsAdded;
          if (batRunsAdded === 4) strikerStat.fours += 1;
          if (batRunsAdded === 6) strikerStat.sixes += 1;
          label = String(batRunsAdded);
        }

        inn.runs += teamRunsAdded;
        bowlerStat.runs += bowlerRunsAdded;
        bowlerStat.currentOverRuns += bowlerRunsAdded;

        if (isLegalDelivery) {
          inn.legalBalls += 1;
          bowlerStat.legalBalls += 1;
        }

        // Handle wicket
        if (isWicket) {
          inn.wickets += 1;
          const outPlayerId = outBatterRole === 'nonStriker' ? inn.nonStrikerId : inn.strikerId;
          const outStat = ensureBatsmanStat(inn, outPlayerId);
          const bowlingTeam = findTeam(inn.bowlingTeamId);
          const bowlerPlayer = findPlayer(bowlingTeam, inn.bowlerId);
          outStat.out = true;
          outStat.dismissalText =
            dismissalType === 'Run Out'
              ? 'run out'
              : `${dismissalType.toLowerCase()} b ${bowlerPlayer ? bowlerPlayer.name : 'Bowler'}`;

          if (dismissalType !== 'Run Out') {
            bowlerStat.wickets += 1;
          }
          if (outBatterRole === 'nonStriker') {
            inn.nonStrikerId = null;
          } else {
            inn.strikerId = null;
          }
          label = label === '0' ? 'W' : `${label}+W`;
        }

        // Strike rotation on odd runs (if neither batter left crease or after run out we still rotate on odd completed runs)
        const runsForRotation = extraType === 'WD' || extraType === 'NB' ? runsInput : teamRunsAdded;
        if (runsForRotation % 2 === 1 && inn.strikerId && inn.nonStrikerId) {
          swapStrike(inn);
        }

        const ballEvent = {
          id: `b-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          label,
          runs: teamRunsAdded,
          batRuns: batRunsAdded,
          extraType,
          isWicket,
          isLegalDelivery,
          over: Math.floor((inn.legalBalls - (isLegalDelivery ? 1 : 0)) / 6),
          ballInOver: isLegalDelivery ? ((inn.legalBalls - 1) % 6) + 1 : null,
          recordedBySlot: device.slot,
        };
        inn.currentOverBalls.push(ballEvent);
        inn.ballHistory.push(ballEvent);

        // Determine broadcast highlight event
        let highlight = null;
        if (isWicket) highlight = { type: 'WICKET', label: 'WICKET!' };
        else if (batRunsAdded === 6) highlight = { type: 'SIX', label: 'MAXIMUM SIX!' };
        else if (batRunsAdded === 4) highlight = { type: 'FOUR', label: 'CRACKING FOUR!' };
        state.lastEvent = highlight ? { ...highlight, at: Date.now() } : null;

        // End of over check
        if (isLegalDelivery && inn.legalBalls > 0 && inn.legalBalls % 6 === 0) {
          if (bowlerStat.currentOverRuns === 0) {
            bowlerStat.maidens += 1;
          }
          bowlerStat.currentOverRuns = 0;
          inn.lastBowlerId = inn.bowlerId;
          inn.bowlerId = null;
          inn.currentOverBalls = [];
          swapStrike(inn);
        }

        finalizeInningsOrMatch(state.match, idx);
        saveState();
        broadcast('score_updated');
        return sendJson(res, 200, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Undo last scoring action
  if (method === 'POST' && pathname === '/api/match/undo') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    if (!state.undoStack || state.undoStack.length === 0) {
      return sendJson(res, 400, { error: 'NOTHING_TO_UNDO', message: 'No recent ball or action to undo.' });
    }
    const previous = state.undoStack.pop();
    const prevId = state.match ? state.match.id : null;
    state.match = previous.match;
    state.lastEvent = previous.lastEvent;
    if (prevId) {
      state.completedMatches = state.completedMatches.filter((m) => m.id !== prevId || state.match.status === 'completed');
    }
    saveState();
    broadcast('score_updated');
    return sendJson(res, 200, getPublicState());
  }

  // Manually end 1st innings or start 2nd innings
  if (method === 'POST' && pathname === '/api/match/next-innings') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    if (!state.match) return sendJson(res, 400, { error: 'NO_ACTIVE_MATCH' });
    return readJsonBody(req)
      .then((body) => {
        if (state.match.currentInningsIndex === 0) {
          const firstInn = state.match.innings[0];
          firstInn.completed = true;
          state.match.target = firstInn.runs + 1;
          state.match.currentInningsIndex = 1;
          const secondInn = createInnings(firstInn.bowlingTeamId, firstInn.battingTeamId);
          if (body.strikerId) {
            secondInn.strikerId = body.strikerId;
            ensureBatsmanStat(secondInn, body.strikerId);
          }
          if (body.nonStrikerId && body.nonStrikerId !== body.strikerId) {
            secondInn.nonStrikerId = body.nonStrikerId;
            ensureBatsmanStat(secondInn, body.nonStrikerId);
          }
          if (body.bowlerId) {
            secondInn.bowlerId = body.bowlerId;
            ensureBowlerStat(secondInn, body.bowlerId);
          }
          state.match.innings.push(secondInn);
          state.match.status = 'live';
          state.match.resultText = `Target: ${state.match.target} runs`;
          state.lastEvent = null;
          saveState();
          broadcast('match_updated');
          return sendJson(res, 200, getPublicState());
        }
        return sendJson(res, 400, { error: 'ALREADY_SECOND_INNINGS' });
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // End match manually
  if (method === 'POST' && pathname === '/api/match/end') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    if (!state.match) return sendJson(res, 400, { error: 'NO_ACTIVE_MATCH' });
    return readJsonBody(req)
      .then((body) => {
        state.match.status = 'completed';
        if (!state.match.winnerTeamId && state.match.innings.length === 2) {
          const [i0, i1] = state.match.innings;
          if (i0.runs > i1.runs) state.match.winnerTeamId = i0.battingTeamId;
          else if (i1.runs > i0.runs) state.match.winnerTeamId = i1.battingTeamId;
        }
        if (typeof body.resultText === 'string' && body.resultText.trim()) {
          state.match.resultText = body.resultText.trim();
        } else if (!state.match.resultText) {
          state.match.resultText = 'Match Completed';
        }
        archiveCompletedMatch(state.match);
        saveState();
        broadcast('match_updated');
        return sendJson(res, 200, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Record a completed match directly to Points Table
  if (method === 'POST' && pathname === '/api/points/match') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    return readJsonBody(req)
      .then((body) => {
        const teamA = findTeam(body.teamAId);
        const teamB = findTeam(body.teamBId);
        if (!teamA || !teamB || teamA.id === teamB.id) {
          return sendJson(res, 400, { error: 'INVALID_TEAMS', message: 'Select two different teams.' });
        }
        const oversLimit = Math.max(1, Math.min(50, Number(body.oversLimit) || 6));
        const runsA = Math.max(0, Number(body.runsA) || 0);
        const wicketsA = Math.max(0, Math.min(10, Number(body.wicketsA) || 0));
        const ballsA = Math.max(0, Number(body.ballsA ?? oversLimit * 6));
        const allOutA = Boolean(body.allOutA);
        const runsB = Math.max(0, Number(body.runsB) || 0);
        const wicketsB = Math.max(0, Math.min(10, Number(body.wicketsB) || 0));
        const ballsB = Math.max(0, Number(body.ballsB ?? oversLimit * 6));
        const allOutB = Boolean(body.allOutB);

        const winnerMode = body.winner || 'auto';
        let winnerTeamId = null;
        let resultText = String(body.resultText || '').trim();
        if (winnerMode === 'tie') {
          winnerTeamId = null;
          if (!resultText) resultText = 'Match Tied / No Result';
        } else if (winnerMode === teamA.id || winnerMode === teamB.id) {
          winnerTeamId = winnerMode;
          const winName = winnerMode === teamA.id ? teamA.name : teamB.name;
          if (!resultText) resultText = `${winName} won`;
        } else {
          if (runsA > runsB) {
            winnerTeamId = teamA.id;
            if (!resultText) resultText = `${teamA.name} won by ${runsA - runsB} runs`;
          } else if (runsB > runsA) {
            winnerTeamId = teamB.id;
            if (!resultText) resultText = `${teamB.name} won`;
          } else {
            winnerTeamId = null;
            if (!resultText) resultText = 'Match Tied';
          }
        }

        state.completedMatches.unshift({
          id: `match-${crypto.randomUUID().slice(0, 8)}`,
          teamAId: teamA.id,
          teamBId: teamB.id,
          oversLimit,
          resultText,
          winnerTeamId,
          completedAt: new Date().toISOString(),
          inningsSummary: [
            { battingTeamId: teamA.id, runs: runsA, wickets: wicketsA, legalBalls: ballsA, allOut: allOutA },
            { battingTeamId: teamB.id, runs: runsB, wickets: wicketsB, legalBalls: ballsB, allOut: allOutB },
          ],
        });
        saveState();
        broadcast('points_updated');
        return sendJson(res, 201, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  // Delete a completed match from Points Table
  const delPointsMatch = pathname.match(/^\/api\/points\/match\/([^/]+)$/);
  if (delPointsMatch && method === 'DELETE') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    const matchId = decodeURIComponent(delPointsMatch[1]);
    state.completedMatches = state.completedMatches.filter((m) => m.id !== matchId);
    saveState();
    broadcast('points_updated');
    return sendJson(res, 200, getPublicState());
  }

  // Manual points adjustment
  if (method === 'PUT' && pathname === '/api/points/adjustment') {
    const device = requireAuthorizedDevice(req, res);
    if (!device) return;
    return readJsonBody(req)
      .then((body) => {
        if (!findTeam(body.teamId)) {
          return sendJson(res, 404, { error: 'TEAM_NOT_FOUND' });
        }
        if (!state.pointsAdjustments) state.pointsAdjustments = {};
        if (body.reset) {
          delete state.pointsAdjustments[body.teamId];
        } else {
          state.pointsAdjustments[body.teamId] = {
            played: Number(body.played) || 0,
            won: Number(body.won) || 0,
            lost: Number(body.lost) || 0,
            tied: Number(body.tied) || 0,
            bonusPoints: Number(body.bonusPoints) || 0,
            nrrOffset: Number(body.nrrOffset) || 0,
          };
        }
        saveState();
        broadcast('points_updated');
        return sendJson(res, 200, getPublicState());
      })
      .catch((err) => sendJson(res, 400, { error: err.message }));
  }

  sendJson(res, 404, { error: 'API_NOT_FOUND' });
}

function serveStatic(req, res, pathname) {
  let relPath = pathname;
  if (relPath === '/' || relPath === '') relPath = '/index.html';
  else if (relPath === '/admin') relPath = '/admin.html';
  else if (relPath === '/audience') relPath = '/audience.html';

  const safePath = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);

  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' || ext === '.js' || ext === '.css' ? 'no-store' : 'public, max-age=300',
    });
    res.end(content);
  });
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (urlObj.pathname.startsWith('/api/')) {
    return handleApi(req, res, urlObj);
  }
  return serveStatic(req, res, urlObj.pathname);
});

function getLanAddresses() {
  const interfaces = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        ips.push(iface.address);
      }
    }
  }
  return ips;
}

server.listen(PORT, HOST, () => {
  console.log('\n==============================================================');
  console.log('  KOSHTI SALVI PREMIER LEAGUE — SEASON 3 LIVE SCOREBOARD');
  console.log('==============================================================');
  console.log(`  Portal:   http://localhost:${PORT}/`);
  console.log(`  Admin:    http://localhost:${PORT}/admin   (Max 2 live devices)`);
  console.log(`  Audience: http://localhost:${PORT}/audience`);
  for (const ip of getLanAddresses()) {
    console.log(`  LAN:      http://${ip}:${PORT}/`);
  }
  console.log('==============================================================\n');
});
