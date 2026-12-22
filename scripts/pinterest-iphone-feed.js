// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: red; icon-glyph: images;

// scripts/pinterest-iphone-feed.js
//
// Reads your real Pinterest home feed on your iPhone, so the Motivation slideshow can show it with
// the PC off. It runs inside the free Scriptable app (https://scriptable.app), NOT in Node. See
// README.md, "Pinterest home feed on the iPhone", for setup.
//
// This is the same rule as scripts/pinterest-lib.mjs, not an exception to it: the login is full
// account access, so it stays on a device of yours. Here that is this phone, in Scriptable's own
// browser storage, where you signed in yourself. This script never reads, copies or sends it: it
// asks Pinterest for the feed from inside a pinterest.com page, and the browser adds the cookies.
//
// What leaves the phone is a list of public picture addresses, written to its own app_data row
// ('pinterest-feed'). Every request to Pinterest is a GET of the feed; nothing is ever changed.
//
// readFeedInPage() mirrors normalizeFeedPin() and fetchHomeFeedPage() in pinterest-lib.mjs.
// Scriptable can't import them, so a change to how the feed is read is made in both places.

// Both already public in js/persistence.js; keep them matching that file.
const SUPABASE_URL = 'https://gsmzeqybnacjtxtrpuil.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdzbXplcXlibmFjanR4dHJwdWlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ1NDI3OTIsImV4cCI6MjEwMDExODc5Mn0.99hVBDa3ZWFxj4rRQFfBW28MCgsaWHT7PTJFZJqca8I';

const ROW_ID = 'pinterest-feed';
const WANTED = 200;     // eight refreshes of 25, ~13KB. js/motivation.js caps what it reads at the same number
const MAX_PAGES = 6;
const STATE_FILE = 'project25-pinterest-feed.json';
const LOGIN_URL = 'https://www.pinterest.com/login/';
// Any pinterest.com page gives the feed request its cookies, and this is the smallest one there is.
const SMALL_PAGE = 'https://www.pinterest.com/robots.txt';

// ---------------------------------------------------------------- reading the feed

// Runs INSIDE the Pinterest page, so it can use nothing from this file. It answers through
// Scriptable's completion() with { ok, pins } or { ok:false, code, detail }.
function readFeedInPage(wanted, maxPages){
  const fail = (code, detail) => { const e = new Error(detail || code); e.code = code; return e; };

  async function readPage(bookmark){
    const options = { field_set_key: 'hf_grid', in_nux: false, prependPartner: false, static_feed: false, page_size: 50 };
    if (bookmark) options.bookmarks = [bookmark];
    const qs = new URLSearchParams({ source_url: '/', data: JSON.stringify({ options, context: {} }) });
    const csrf = (document.cookie.match(/(?:^|;\s*)csrftoken=([^;]+)/) || [])[1] || '';
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 20000);
    let resp, text;
    try {
      // A relative address, because Pinterest may move the page to a country site first.
      resp = await fetch('/resource/UserHomefeedResource/get/?' + qs, {
        credentials: 'include',
        redirect: 'manual',
        signal: stop.signal,
        headers: {
          'Accept': 'application/json, text/javascript, */*, q=0.01',
          'X-Requested-With': 'XMLHttpRequest',
          'X-CSRFToken': csrf,
          'X-Pinterest-PWS-Handler': 'www/index.js',
        },
      });
      text = await resp.text();
    } catch (e) {
      throw fail('network', String((e && e.message) || e));
    } finally { clearTimeout(timer); }

    // Signed out, Pinterest sends you to the login page or refuses.
    if (resp.type === 'opaqueredirect' || resp.status === 401 || resp.status === 403) throw fail('signed_out', 'status ' + resp.status);
    if (!resp.ok) throw fail('http', 'Pinterest answered ' + resp.status);
    let body;
    try { body = JSON.parse(text); } catch (e) { throw fail('signed_out', 'a page instead of the feed'); }
    // A generic feed for signed-out visitors would look like success and fill the slideshow with
    // pins that have nothing to do with you.
    if (body.client_context && body.client_context.is_authenticated === false) throw fail('signed_out', 'not signed in');
    const rr = body.resource_response;
    if (!rr || !Array.isArray(rr.data)) throw fail('shape', 'Pinterest changed how it sends the feed');
    return { data: rr.data, bookmark: rr.bookmark || '' };
  }

  // '<pin id> <picture path>', which is all the app needs to rebuild a pin. '' = not usable.
  function pack(raw){
    if (!raw || typeof raw !== 'object') return '';
    const id = String(raw.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return '';
    if (raw.is_promoted || raw.is_promoted_by_pinner || raw.ad_match_reason) return ''; // an advert
    const images = raw.images || {};
    for (const size of ['736x', '564x', '474x', '236x', 'orig']) {
      const url = images[size] && images[size].url;
      const m = typeof url === 'string' && url.match(/^https:\/\/i\.pinimg\.com\/(?:\d+x|originals)\/([A-Za-z0-9/._-]+)$/);
      if (m) return id + ' ' + m[1];
    }
    return '';
  }

  (async () => {
    const pins = new Map();
    let bookmark = '';
    for (let page = 0; page < maxPages && pins.size < wanted; page++) {
      let got;
      try { got = await readPage(bookmark); }
      catch (e) { if (pins.size) break; throw e; } // keep what the earlier pages gave
      for (const raw of got.data) {
        const s = pack(raw);
        if (s) pins.set(s.split(' ')[0], s);
      }
      if (!got.bookmark || got.bookmark === '-end-') break;
      bookmark = got.bookmark;
    }
    if (!pins.size) throw fail('empty', 'the feed came back empty');
    return { ok: true, pins: [...pins.values()].slice(0, wanted) };
  })().then(r => completion(JSON.stringify(r)),
            e => completion(JSON.stringify({ ok: false, code: e.code || 'error', detail: String(e.message || e) })));
}

async function readFeed(){
  const view = new WebView();
  try { await view.loadURL(SMALL_PAGE); }
  catch (e) { return { ok: false, code: 'network', detail: e.message }; }
  const answer = await view.evaluateJavaScript(`(${readFeedInPage.toString()})(${WANTED}, ${MAX_PAGES}); null;`, true);
  return JSON.parse(answer);
}

// ---------------------------------------------------------------- saving the list

async function saveFeed(pins){
  const req = new Request(`${SUPABASE_URL}/rest/v1/app_data?on_conflict=id`);
  req.method = 'POST';
  req.headers = {
    'apikey': SUPABASE_ANON_KEY,
    'Authorization': `Bearer ${SUPABASE_ANON_KEY}`,
    'Content-Type': 'application/json',
    'Prefer': 'resolution=merge-duplicates,return=minimal',
  };
  req.body = JSON.stringify({ id: ROW_ID, data: { pins }, updated_at: new Date().toISOString() });
  req.timeoutInterval = 20;
  const text = await req.loadString();
  const status = req.response && req.response.statusCode;
  if (!(status >= 200 && status < 300)) throw new Error(`Couldn't save the list (${status}) ${String(text || '').slice(0, 120)}`);
}

// ---------------------------------------------------------------- talking to you

const WHY = {
  signed_out: 'You’re not signed in to Pinterest here.',
  network: 'Couldn’t reach Pinterest. Check your connection and try again.',
  empty: 'Pinterest sent an empty feed. Try again in a few minutes.',
};
const explain = r => WHY[r.code] || `Couldn’t read your feed: ${r.detail || r.code}`;

async function say(title, message, action = 'OK', cancel = ''){
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction(action);
  if (cancel) a.addCancelAction(cancel);
  return (await a.presentAlert()) === 0;
}

// At most one a day: the automation may run more often than you can sign in.
async function notifySignedOut(){
  const fm = FileManager.local();
  const file = fm.joinPath(fm.documentsDirectory(), STATE_FILE);
  const today = new Date().toDateString();
  try { if (JSON.parse(fm.readString(file)).notified === today) return; } catch (e) { /* first time */ }
  const n = new Notification();
  n.identifier = 'project25-pinterest-signin';
  n.title = 'Pinterest needs you to sign in';
  n.body = 'Open Scriptable and run pinterest-iphone-feed. Until then the slideshow uses the pins it already has.';
  await n.schedule();
  fm.writeString(file, JSON.stringify({ notified: today }));
}

async function signIn(){
  const go = await say('Sign in to Pinterest',
    'Pinterest opens next. Sign in with your email and password, wait until you see your home feed, then tap Close.\n\n'
    + '“Continue with Google” usually doesn’t work inside other apps. If that’s how you sign in, use “Forgot password” to set a password first.\n\n'
    + 'You stay signed in on this phone only.', 'Open Pinterest', 'Cancel');
  if (!go) return false;
  const view = new WebView();
  await view.loadURL(LOGIN_URL);
  await view.present(true); // resolves when you close it
  return true;
}

// ---------------------------------------------------------------- start

async function main(){
  let result = await readFeed();
  if (!config.runsInApp) { // the Shortcuts automation: nobody is there to answer a question
    if (result.ok) await saveFeed(result.pins);
    else if (result.code === 'signed_out') await notifySignedOut();
    Script.setShortcutOutput(result.ok ? `Saved ${result.pins.length} pins from your Pinterest feed.` : explain(result));
    return;
  }
  if (!result.ok && result.code === 'signed_out') {
    if (!(await signIn())) return;
    result = await readFeed();
  }
  if (!result.ok) { await say('No new pins', explain(result)); return; }
  await saveFeed(result.pins);
  await say('Your feed is saved', `${result.pins.length} pins from your Pinterest home feed are ready.\n\nGo back to Project 25 to see them.`);
}

try { await main(); }
catch (e) {
  console.error(e);
  if (config.runsInApp) await say('Something went wrong', String(e.message || e));
  else Script.setShortcutOutput(`Pinterest feed failed: ${e.message || e}`);
}
Script.complete();
