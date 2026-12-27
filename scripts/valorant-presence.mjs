#!/usr/bin/env node
// scripts/valorant-presence.mjs
//
// Who is in a VALORANT match right now: you, and any friend you can see online, with the round
// score. Read from the Riot Client's own loopback API, the same one its friends list is drawn
// from, so it makes no request to Riot, needs no saved session and costs no HenrikDev call.
//
// Driven by scripts/valorant-local-server.mjs's POST /val-presence, which the RR Tracker polls
// while it is on screen. From a terminal:
//
//   node scripts/valorant-presence.mjs
//
// Local for the same mechanical reason as tft-live.mjs: the port and password sit in a lockfile
// only this machine can read, and the certificate is self-signed. Every call is a GET. Nothing is
// written anywhere.
//
// No npm dependencies — nothing in scripts/ needs `npm install`.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lcuGet } from './tft-live.mjs';

function readLockfile(){
  const file = process.env.VALORANT_LOCKFILE
    || path.join(process.env.LOCALAPPDATA || '', 'Riot Games', 'Riot Client', 'Config', 'lockfile');
  try {
    const [, , port, password] = fs.readFileSync(file, 'utf8').trim().split(':'); // name:pid:port:password:protocol
    return Number(port) && password ? { port: Number(port), password } : null;
  } catch { return null; }
}

// Riot has moved these fields between the top level and nested groups (matchPresenceData,
// partyPresenceData) from one patch to the next, so they are looked up by name at either depth.
function field(blob, ...names){
  const places = [blob, ...Object.values(blob).filter(v => v && typeof v === 'object')];
  for (const name of names) for (const p of places) if (p[name] !== undefined && p[name] !== null) return p[name];
  return undefined;
}

export function readPresence(p){
  if (!p || p.product !== 'valorant' || !p.private) return null;
  let blob;
  try { blob = JSON.parse(Buffer.from(p.private, 'base64').toString('utf8')); } catch { return null; }
  if (!blob || typeof blob !== 'object') return null;
  const loop = String(field(blob, 'sessionLoopState') || '').toUpperCase();
  const flow = String(field(blob, 'provisioningFlow') || '');
  // the practice range reports itself as a match
  const phase = flow === 'ShootingRange' ? 'menus'
    : loop === 'INGAME' ? 'ingame' : loop === 'PREGAME' ? 'pregame' : 'menus';
  return {
    puuid: p.puuid || '', name: p.game_name || '', tag: p.game_tag || '', phase,
    queue: String(field(blob, 'queueId') || ''),
    map: String(field(blob, 'matchMap', 'partyOwnerMatchMap') || ''),
    ally: Number(field(blob, 'partyOwnerMatchScoreAllyTeam')) || 0,
    enemy: Number(field(blob, 'partyOwnerMatchScoreEnemyTeam')) || 0,
  };
}

// A lockfile can outlive the client that wrote it, so a refused connection means "closed" too.
export async function getValPresence(){
  const closed = { ok: true, client: false, players: [] };
  const lock = readLockfile();
  if (!lock) return closed;
  let res;
  try { res = await lcuGet(lock, '/chat/v4/presences'); } catch { return closed; }
  if (!res.json || !Array.isArray(res.json.presences)) return closed;
  return { ok: true, client: true, players: res.json.presences.map(readPresence).filter(Boolean) };
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const r = await getValPresence();
  if (!r.client) console.log('The Riot Client isn\'t running on this machine.');
  else if (!r.players.length) console.log('Nobody you can see is in VALORANT.');
  for (const p of r.players) {
    console.log(`${(p.name + '#' + p.tag).padEnd(26)} ${p.phase}${p.phase === 'ingame' ? ` ${p.ally}-${p.enemy} ${p.queue} ${p.map.split('/').pop()}` : ''}`);
  }
}
