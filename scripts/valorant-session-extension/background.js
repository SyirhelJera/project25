// The browser half of scripts/valorant-browser-signin.mjs, which explains the whole flow.
//
// After you sign in to Riot in this browser, it hands the session cookies to the helper on this
// computer (127.0.0.1) if the helper says an account needs them. It adds nothing to Riot's pages
// and never fills in or submits anything. Clicking its icon tries again by hand.

const RIOT_PAGES = ['https://*.riotgames.com/*', 'https://playvalorant.com/*'];
const SESSION_COOKIES = ['ssid', 'clid', 'csid', 'ccid', 'asid', 'sub', 'tdid'];
const SETTLE_MS = 1500; // a sign-in sets its cookies over several redirects

async function helper(route, body){
  // read every time: the helper may have been set up after this browser started
  const { url, token } = await (await fetch(chrome.runtime.getURL('helper.json'), { cache: 'no-store' })).json();
  const resp = await fetch(url + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token, ...body }),
  });
  const json = await resp.json();
  if (!json.ok) throw new Error(json.error || 'The helper refused the request.');
  return json;
}

function notify(message){
  return chrome.notifications.create('p25-riot', { type: 'basic', iconUrl: 'icon.png', title: 'Valorant shop tracker', message });
}

// Forgets the cookies in this browser only. Signing out at Riot could end the session that was just
// saved. tdid stays: it marks this browser as one Riot has already seen you use.
async function forgetRiotSession(){
  const cookies = await chrome.cookies.getAll({ domain: 'riotgames.com' });
  await Promise.all(cookies.filter(c => SESSION_COOKIES.includes(c.name) && c.name !== 'tdid')
    .map(c => chrome.cookies.remove({ url: `https://${c.domain.replace(/^\./, '')}${c.path}`, name: c.name })));
}

async function openSignIn(url){
  if (new URL(url).origin !== 'https://auth.riotgames.com') return;
  const tabs = await chrome.tabs.query({ url: RIOT_PAGES });
  const tab = tabs.sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  if (tab) await chrome.tabs.update(tab.id, { url, active: true });
  else await chrome.tabs.create({ url });
}

async function handOver(){
  const { wanted } = await helper('/browser-session', {});
  if (!wanted) return 'No account needs a new sign-in right now.';
  const cookies = {};
  for (const c of await chrome.cookies.getAll({ url: 'https://auth.riotgames.com/' })) {
    if (SESSION_COOKIES.includes(c.name) && c.value) cookies[c.name] = c.value;
  }
  if (!cookies.ssid) return 'Sign in to Riot in this browser first.';
  const { message, next } = await helper('/browser-session', { cookies });
  if (message) await notify(message);
  if (next) { await forgetRiotSession(); await openSignIn(next); }
  return '';
}

let timer = 0;
let busy = false;
let again = false;
async function run(){
  if (busy) { again = true; return; }
  busy = true;
  // a helper that isn't running is normal here: you may just be reading Riot's site
  try { await handOver(); } catch (e) { console.debug(e.message); }
  busy = false;
  if (again) { again = false; soon(); }
}
function soon(){ clearTimeout(timer); timer = setTimeout(run, SETTLE_MS); }

chrome.cookies.onChanged.addListener(({ removed, cookie }) => {
  if (!removed && cookie.name === 'ssid' && cookie.domain.endsWith('riotgames.com')) soon();
});
// also tells the helper the extension is here, as soon as Riot's page opens
chrome.tabs.onUpdated.addListener((id, info, tab) => {
  if (info.status === 'complete' && /^https:\/\/([^/]+\.)?(riotgames|playvalorant)\.com\//.test(tab.url || '')) soon();
});
chrome.runtime.onInstalled.addListener(soon);
chrome.action.onClicked.addListener(async () => {
  try {
    const why = await handOver();
    if (why) await notify(why);
  } catch (e) {
    await notify('The Project 25 helper isn\'t running on this computer. Start it from the Valorant tab, then click here again.');
  }
});
