// scripts/valorant-browser-signin.mjs
//
// Renewing Riot sessions from your own everyday browser: you sign in on Riot's page as usual, and
// the extension in scripts/valorant-session-extension/ hands the finished session to the local
// helper, which files it under the right account and re-checks that store. See README.md,
// "Signing in with your own browser".
//
// Riot sees an ordinary sign-in in an ordinary browser, because that is what it is. The extension
// does what the DevTools copy-paste did: it reads your own cookie after you have signed in. It
// never touches the page, types nothing and hides nothing, and that must stay true.
//
// A "run" is one or more accounts waiting for a sign-in, in any order: a session names its own
// account, so nobody has to say which one they are signing in to. A browser holds one Riot session
// at a time, so between accounts the extension FORGETS the cookies locally and reopens Riot's page.
// It must never sign out instead, which may end the session that was just saved.
//
// Runs live in memory only. The extension's half of the pairing is helper.json in its own folder
// (gitignored): written here, read there, so there is no token to paste.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadSessions, readStoreSnapshot, isSessionError, checkAccountStore, recordAccountResult, recordAccountError, openInDefaultBrowser, RIOT_AUTHORIZE_URL } from './valorant-lib.mjs';
import { loginAccount } from './valorant-login.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PAIRING_FILE = path.join(__dirname, 'valorant-session-extension', 'helper.json');
const HELPER_FILE = path.join(__dirname, 'valorant-local-server.mjs');
const HELPER_URL = `http://127.0.0.1:${Number(process.env.VALORANT_LOCAL_PORT) || 8787}`; // as in that file
const RUN_MS = 15 * 60 * 1000;
// the daily check starts its run whether or not anyone is at the PC
const UNATTENDED_RUN_MS = 12 * 60 * 60 * 1000;
// the page you land on after signing in can reissue the cookie moments after it was saved
const JUST_SAVED_MS = 10 * 1000;

let run = null;
let seenThisSession = false;
let storesChecked = 0;

// ---- pairing with the extension ----------------------------------------------------------------

function readPairing(){
  try { return JSON.parse(fs.readFileSync(PAIRING_FILE, 'utf8')) || {}; } catch { return {}; }
}
export function writePairing({ url, token }){
  try { fs.writeFileSync(PAIRING_FILE, JSON.stringify({ ...readPairing(), url, token }, null, 2)); }
  catch (err) { console.error(`Could not write the sign-in extension's helper.json: ${err.message}`); }
}
// Remembered on disk, so the app knows it is installed before the browser has said so again.
export function extensionInstalled(){ return !!readPairing().seenAt; }

function noteExtension(){
  if (run) run.extension = true;
  if (seenThisSession) return;
  seenThisSession = true;
  try { fs.writeFileSync(PAIRING_FILE, JSON.stringify({ ...readPairing(), seenAt: Date.now() }, null, 2)); }
  catch { /* only a hint for the app */ }
}

// ---- runs --------------------------------------------------------------------------------------

const list = labels => labels.map(l => `"${l}"`).join(' or ');

function accountsNeedingSignIn(){
  const sessions = loadSessions();
  const stores = readStoreSnapshot().accounts;
  return Object.keys(sessions).filter(l => stores[l] && stores[l].error && isSessionError(stores[l].error));
}

function activeRun(){
  if (run && run.status === 'waiting' && run.labels.length && Date.now() - run.startedAt > (run.unattended ? UNATTENDED_RUN_MS : RUN_MS)) {
    run.status = 'error';
    run.error = 'Timed out waiting for the sign-in.';
  }
  return run && run.status === 'waiting' ? run : null;
}

export function getSignInStatus(){
  activeRun();
  if (!run) return { status: 'idle' };
  const { status, labels, done, note, error, extension, isNew } = run;
  return { status, labels, done: done.map(({ label, riotId, storeError }) => ({ label, riotId, storeError })), note, error, extension, isNew };
}

// For the token-free /status route. A run the daily check started is not reported as waiting: the
// app would lock its Re-login buttons for hours over a tab that may be long closed. The count is
// how the app notices a store that landed without it asking.
export function getSignInSummary(){
  return { signInWaiting: !!activeRun() && !run.unattended, signInChecks: storesChecked };
}

export function cancelSignIn(){
  if (!activeRun()) return false;
  run.status = 'cancelled';
  return true;
}

// `isNew` adds an account under a name nobody has used yet. Otherwise every other account that is
// also waiting for a sign-in joins in, so one click covers all of them.
export async function startSignIn({ labels = [], isNew = false, unattended = false } = {}){
  const sessions = loadSessions();
  if (isNew && labels.length !== 1) throw new Error('Give the new account a name first.');
  if (isNew && sessions[labels[0]]) isNew = false; // an existing name means "refresh that one"
  const wanted = isNew ? labels : [...new Set([...labels, ...accountsNeedingSignIn()])];
  if (!wanted.length) throw new Error('No account needs a sign-in right now.');
  run = { status: 'waiting', labels: wanted, done: [], isNew, unattended, note: '', error: '', extension: false, startedAt: Date.now(), activeAt: Date.now() };
  if (!await openInDefaultBrowser(RIOT_AUTHORIZE_URL)) {
    run.status = 'error';
    run.error = 'Could not open your browser.';
    throw new Error(run.error);
  }
  return getSignInStatus();
}

// The extension asks this first and sends cookies only when the answer is yes, so ordinary visits
// to Riot's sites send nothing anywhere.
export function sessionWanted(){
  noteExtension();
  return !!activeRun() || accountsNeedingSignIn().length > 0;
}

// Whose session this is. The ssid is a JWT whose `sub` is the account's PUUID, absent until the
// sign-in is finished. Read without verifying it, because it only decides whether to ask Riot at
// all: loginAccount() still checks the account from Riot's own answer before saving.
function sessionOwner(ssid){
  try { return JSON.parse(Buffer.from(String(ssid).split('.')[1], 'base64url').toString('utf8')).sub || null; }
  catch { return null; }
}

let queue = Promise.resolve();
export function receiveSession(cookies){
  const result = queue.then(() => handleSession(cookies || {}));
  queue = result.catch(() => {});
  return result;
}

// Answers { message?, next? }. `next` is a page to open after forgetting the Riot cookies, so that
// another account can sign in.
async function handleSession(cookies){
  noteExtension();
  const owner = sessionOwner(cookies.ssid);
  if (!owner) return {};
  const current = activeRun();
  const waiting = current ? current.labels : accountsNeedingSignIn();
  if (!waiting.length) return {};

  const sessions = loadSessions();
  const known = Object.keys(sessions).find(l => sessions[l].puuid === owner);
  const tryAgain = message => {
    // you were only browsing (hours after an unattended run opened, say): leave your browser alone
    if (!current || Date.now() - current.activeAt > RUN_MS) return {};
    current.note = message;
    return { message, next: RIOT_AUTHORIZE_URL };
  };

  let label = known;
  if (known && !waiting.includes(known)) {
    const saved = current && current.done.find(d => d.label === known);
    if (saved && Date.now() - saved.at < JUST_SAVED_MS) return {};
    return tryAgain(current && current.isNew
      ? `That was "${known}", which is already tracked. Sign in as the new account.`
      : `That was "${known}", which doesn't need it. Sign in as ${list(waiting)}.`);
  }
  if (!known) {
    // a new account, or one saved before PUUIDs were recorded
    const open = current && current.isNew ? waiting : waiting.filter(l => !(sessions[l] && sessions[l].puuid));
    if (open.length !== 1) return tryAgain(`That Riot account isn't tracked here. Sign in as ${list(waiting)}.`);
    label = open[0];
  }

  let riotId;
  try {
    ({ riotId } = await loginAccount(label, cookies));
  } catch (err) {
    if (err.code === 'wrong_account') return tryAgain(err.message);
    if (current) current.note = err.message;
    return { message: err.message };
  }

  const entry = { label, riotId, at: Date.now(), storeError: '' };
  checkStore(entry);
  if (!current) {
    await entry.check; // until it lands, this account still counts as waiting for a sign-in
    return { message: `"${label}" is renewed.` };
  }
  current.labels = current.labels.filter(l => l !== label);
  current.done.push(entry);
  current.activeAt = Date.now();
  if (current.labels.length) {
    current.note = `"${label}" is renewed. Now sign in as ${list(current.labels)}.`;
    return { message: current.note, next: RIOT_AUTHORIZE_URL };
  }
  current.note = '';
  Promise.all(current.done.map(d => d.check)).then(() => { if (current.status === 'waiting') current.status = 'done'; });
  return { message: current.isNew ? `"${label}" is added. You can close the Riot tab.` : 'All accounts are renewed. You can close the Riot tab.' };
}

// Not awaited by the reply above: the browser is waiting on it to move to the next account.
function checkStore(entry){
  entry.check = (async () => {
    try {
      await recordAccountResult(entry.label, await checkAccountStore(entry.label, loadSessions()[entry.label]));
      console.log(`Signed in and checked the store for "${entry.label}".`);
    } catch (err) {
      entry.storeError = err.message || String(err);
      console.error(`Signed in as "${entry.label}", but its store check failed: ${entry.storeError}`);
      await recordAccountError(entry.label, entry.storeError).catch(() => {});
    }
    storesChecked++;
  })();
}

// ---- for valorant-check-store.mjs, which is a separate process ------------------------------------

const helperIsUp = () => fetch(`${HELPER_URL}/status`, { signal: AbortSignal.timeout(2000) }).then(r => r.ok, () => false);

// Starts the helper hidden and on its own, so it outlives the check that needed it. It then stays
// up like one started by hand, until the app's Stop button or a shutdown.
async function startHelper(){
  try {
    const child = spawn(process.execPath, [HELPER_FILE], { cwd: path.dirname(__dirname), detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch { return false; }
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 500));
    if (await helperIsUp()) return true;
  }
  return false;
}

// Hands the expired accounts to the helper, starting it if need be. Returns null when that didn't
// work (nothing has been opened then), otherwise whether the extension is there to pick the
// sign-ins up.
export async function askHelperForSignIn(labels){
  if (!await helperIsUp()) {
    if (!await startHelper()) return null;
    console.log('Started the local helper.');
  }
  const { url, token } = readPairing(); // the helper writes it as it starts
  if (!url || !token) return null;
  const post = async (route, body) => {
    const resp = await fetch(url + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, ...body }), signal: AbortSignal.timeout(5000),
    });
    const json = await resp.json();
    if (!json.ok) throw new Error(json.error || `HTTP ${resp.status}`);
    return json;
  };
  try { await post('/browser-signin', { labels, unattended: true }); } catch { return null; }
  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try { if ((await post('/browser-signin-status')).extension) return { extension: true }; } catch { break; }
  }
  return { extension: false };
}
