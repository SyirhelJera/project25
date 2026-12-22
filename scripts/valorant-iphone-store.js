// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: red; icon-glyph: shopping-cart;

// scripts/valorant-iphone-store.js
//
// The daily Valorant store check, run by your iPhone instead of your PC. It runs inside the free
// Scriptable app (https://scriptable.app), NOT in Node: a Shortcuts automation starts it every
// morning, the Home Screen widget starts it again whenever iOS refreshes that widget, and the
// result lands in the same shared app_data row valorant-check-store.mjs writes. See README.md,
// "Running the daily check on your iPhone instead", for setup.
//
// This is still "runs on your own device", the rule that check was built around: a plain reauth
// with your own cookies, over your own connection, nothing disguised. If Riot refuses it, the
// answer is a fresh sign-in, never a trick.
//
// Four things that are deliberate:
//   - One file, no imports. Scriptable can't load valorant-lib.mjs (no Node, no fetch), so the
//     storefront code between the COPIED markers is a copy of it, on a small fetch() stand-in.
//     Change what a store result looks like there and change it here too.
//   - It never writes an error to the shared row. The phone's session and the PC's are separate,
//     so a dead one here must not put "session expired" over a store the PC just saved. Problems
//     are shown on this phone only.
//   - It asks Riot once per rotation. Both triggers may fire many times a day; a run that already
//     has today's store does nothing, and an expired session is not retried until you replace it.
//   - Cookies live in the iOS Keychain and go to auth.riotgames.com only. They are never written
//     to a file, a log or Supabase.

// Both already public in js/persistence.js; keep them matching that file.
const SUPABASE_URL = 'https://gsmzeqybnacjtxtrpuil.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdzbXplcXlibmFjanR4dHJwdWlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ1NDI3OTIsImV4cCI6MjEwMDExODc5Mn0.99hVBDa3ZWFxj4rRQFfBW28MCgsaWHT7PTJFZJqca8I';

const KEYCHAIN_KEY = 'project25-valorant-sessions';
const CACHE_FILE = 'project25-valorant-store.json';
const RETRY_MS = 30 * 60 * 1000;      // after a failure that may pass by itself
const ROTATION_SLACK_MS = 60 * 1000;  // don't ask in the same second the store flips

// ---------------------------------------------------------------- storage

function loadSessions(){
  if (!Keychain.contains(KEYCHAIN_KEY)) return {};
  return JSON.parse(Keychain.get(KEYCHAIN_KEY)) || {};
}
function saveSessions(accounts){
  Keychain.set(KEYCHAIN_KEY, JSON.stringify(accounts));
}

// { accounts: { <label>: { result, rotatesAt, wishlisted, unsynced, retryAt, needsSignIn, remindAt, message } } }
function cachePath(fm){ return fm.joinPath(fm.documentsDirectory(), CACHE_FILE); }
function loadCache(){
  const fm = FileManager.local();
  try {
    const raw = JSON.parse(fm.readString(cachePath(fm)));
    return { accounts: raw.accounts || {} };
  } catch (e) {
    return { accounts: {} };
  }
}
function saveCache(cache){
  const fm = FileManager.local();
  fm.writeString(cachePath(fm), JSON.stringify(cache));
}

// ---------------------------------------------------------------- network

// Just enough of fetch() for the copied code below. `redirect: 'manual'` matters: Riot returns the
// access token in the address it redirects to, so the redirect has to be read and not followed.
async function fetch(url, opts = {}){
  const req = new Request(url);
  req.method = opts.method || 'GET';
  req.headers = opts.headers || {};
  if (opts.body != null) req.body = opts.body;
  req.timeoutInterval = 20;
  let location = '';
  if (opts.redirect === 'manual') req.onRedirect = next => { location = next.url; return null; };

  let text = '';
  try {
    if (opts.redirect === 'manual') await req.load();
    else text = await req.loadString();
  } catch (e) {
    if (!location) throw e; // a stopped redirect may be reported as a failed load
  }
  const res = req.response || {};
  const status = res.statusCode || (location ? 303 : 0);
  if (!location) {
    const key = Object.keys(res.headers || {}).find(k => k.toLowerCase() === 'location');
    if (key) location = res.headers[key];
  }
  return {
    status, location,
    ok: status >= 200 && status < 300,
    cookies: res.cookies || [],
    text: async () => text || '',
    json: async () => JSON.parse(text),
  };
}

async function callRpc(fn, args){
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(args),
  });
  if (!resp.ok) throw new Error(`Could not save to Project 25 (HTTP ${resp.status}).`);
  return resp;
}

async function fetchWishlist(label){
  try {
    const list = await (await callRpc('valorant_get_wishlist', { p_label: label })).json();
    return Array.isArray(list) ? list : [];
  } catch (e) {
    return []; // a nice-to-have, exactly as in valorant-lib.mjs
  }
}

// ---------------------------------------------------------------- Riot sign-in

const RIOT_USER_AGENT = 'RiotClient/60 rso-auth (Windows;10;;Professional, x64)';
const RIOT_AUTHORIZE_URL = 'https://auth.riotgames.com/authorize?redirect_uri=https%3A%2F%2Fplayvalorant.com%2Fopt_in&client_id=play-valorant-web-prod&response_type=token%20id_token&nonce=1&scope=account%20openid';
const SESSION_COOKIE_NAMES = ['ssid', 'clid', 'csid', 'tdid', 'ccid', 'asid', 'sub'];

// Only an error carrying `signIn` stops the automatic retries, so it is set by hand where Riot
// itself refused the session. Matching on the message instead would let an iOS network error with
// the word "invalid" in it (hotel Wi-Fi does this) switch the daily check off.
function signInError(message){ return Object.assign(new Error(message), { signIn: true }); }

function tokenAccount(idToken){
  try {
    let b64 = String(idToken).split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const payload = JSON.parse(Data.fromBase64String(b64).toRawString());
    const acct = payload.acct || {};
    return {
      puuid: payload.sub || null,
      riotId: acct.game_name && acct.tag_line ? `${acct.game_name}#${acct.tag_line}` : '',
    };
  } catch (e) {
    return { puuid: null, riotId: '' };
  }
}

async function silentReauth(session){
  const resp = await fetch(RIOT_AUTHORIZE_URL, {
    redirect: 'manual',
    headers: {
      Cookie: SESSION_COOKIE_NAMES.filter(n => session[n]).map(n => `${n}=${session[n]}`).join('; '),
      'User-Agent': RIOT_USER_AGENT,
    },
  });
  const params = {};
  (resp.location.split('#')[1] || '').split('&').forEach(pair => {
    const at = pair.indexOf('=');
    if (at > 0) params[pair.slice(0, at)] = decodeURIComponent(pair.slice(at + 1));
  });
  if (!params.access_token || !params.id_token) {
    // only the bounce to Riot's login page means the session is dead; anything else is an outage
    if (!resp.location) throw new Error(`Riot's sign-in service didn't answer normally (HTTP ${resp.status}).`);
    if (!session.clid) throw signInError('Riot refused this session. It also needs the "clid" cookie, which sits beside ssid.');
    throw signInError('This Riot session has expired.');
  }

  // Riot hands out renewed cookies here. Keeping them is what a browser does.
  const renewed = {};
  resp.cookies.forEach(c => {
    if (SESSION_COOKIE_NAMES.includes(c.name) && c.value) renewed[c.name] = c.value;
  });
  return { accessToken: params.access_token, idToken: params.id_token, renewed };
}

// ---------------------------------------------------------------- COPIED from valorant-lib.mjs
// The reasoning behind each of these lives there; only what differs on a phone is noted here.

const VALORANT_API_BASE = 'https://valorant-api.com/v1';

function firstCostValue(cost){
  if (!cost) return 0;
  const vals = Object.values(cost);
  return vals.length ? vals[0] : 0;
}

const ACCESSORY_ITEM_TYPES = {
  'd5f120f8-ff8c-4aac-92ea-f2b5acbe9475': { label: 'Spray', path: 'sprays', icon: d => d.fullTransparentIcon || d.displayIcon || '' },
  'dd3bf334-87f3-40bd-b043-682a57a8dc3a': { label: 'Gun Buddy', path: 'buddies/levels', icon: d => d.displayIcon || '' },
  '3f296c07-64c3-494c-923b-fe692a4fa1bd': {
    label: 'Player Card',
    path: 'playercards',
    icon: d => d.wideArt || d.displayIcon || d.smallArt || '',
    art: d => ({ wide: d.wideArt || '', large: d.largeArt || '', small: d.smallArt || '' }),
  },
  'de7caa6b-adf7-4588-bbd1-143831e786c6': { label: 'Player Title', path: 'playertitles', icon: () => '' },
  'e7c63390-eda7-46e0-bb7a-a6abdacd2433': { label: 'Skin', path: 'weapons/skinlevels', icon: d => d.displayIcon || '' },
};

async function resolveAccessoryReward(reward){
  const uuid = reward?.ItemID || '';
  const type = ACCESSORY_ITEM_TYPES[reward?.ItemTypeID];
  if (!type) return { uuid, name: 'Unknown item', imageUrl: '', text: '', type: 'Accessory', art: null };
  try {
    const r = await fetch(`${VALORANT_API_BASE}/${type.path}/${uuid}`);
    const d = (await r.json())?.data || {};
    return {
      uuid,
      name: d.displayName || type.label,
      imageUrl: type.icon(d),
      text: d.titleText || '',
      type: type.label,
      art: type.art ? type.art(d) : null,
    };
  } catch {
    return { uuid, name: `Unknown ${type.label}`, imageUrl: '', text: '', type: type.label, art: null };
  }
}

async function fetchEquippedIdentity(shard, puuid, headers){
  try {
    let r = await fetch(`https://pd.${shard}.a.pvp.net/personalization/v3/players/${puuid}/playerloadout`, { headers });
    if (!r.ok) {
      r = await fetch(`https://pd.${shard}.a.pvp.net/personalization/v2/players/${puuid}/playerloadout`, { headers });
    }
    if (!r.ok) return null;
    const ident = (await r.json())?.Identity || {};
    const cardId = ident.PlayerCardID;
    if (!cardId) return null;
    const c = await fetch(`${VALORANT_API_BASE}/playercards/${cardId}`);
    const d = (await c.json())?.data || {};
    return {
      cardName: d.displayName || 'Player Card',
      cardSmall: d.smallArt || d.displayIcon || '',
      cardWide: d.wideArt || '',
      cardLarge: d.largeArt || '',
      level: ident.HideAccountLevel ? 0 : (ident.AccountLevel || 0),
    };
  } catch {
    return null;
  }
}

const CURRENCY_VP  = '85ad13f7-3d1b-5128-9eb2-7cd8ee0b5741';
const CURRENCY_RAD = 'e59aa87c-4cbf-517a-5983-6e81511be9b7';
const CURRENCY_KC  = '85ca954a-41f2-ce94-9b45-8ca3dd39a00d';

async function fetchWallet(shard, puuid, headers){
  try {
    const r = await fetch(`https://pd.${shard}.a.pvp.net/store/v1/wallet/${puuid}`, { headers });
    if (!r.ok) return null;
    const balances = (await r.json())?.Balances || {};
    return {
      vp: balances[CURRENCY_VP] || 0,
      rad: balances[CURRENCY_RAD] || 0,
      kc: balances[CURRENCY_KC] || 0,
    };
  } catch {
    return null;
  }
}

async function resolveFeaturedBundle(entry, featured){
  const bundleId = entry?.DataAssetID;
  if (!bundleId) return null;
  try {
    const r = await fetch(`${VALORANT_API_BASE}/bundles/${bundleId}`);
    const j = await r.json();
    const items = await Promise.all((entry.Items || []).map(async (it) => {
      const info = await resolveAccessoryReward(it?.Item || {});
      return {
        ...info,
        price: it?.BasePrice || 0,
        discountPrice: it?.DiscountedPrice || 0,
        isPromo: !!it?.IsPromoItem,
      };
    }));
    const legacy = featured?.Bundle?.DataAssetID === bundleId ? featured.Bundle : null;
    const baseCost = firstCostValue(entry.TotalBaseCost)
      || firstCostValue(legacy?.TotalBaseCost) || 0;
    return {
      uuid: bundleId,
      name: j?.data?.displayName || 'Featured Bundle',
      subText: j?.data?.displayNameSubText || '',
      description: j?.data?.extraDescription || j?.data?.promoDescription || '',
      imageUrl: j?.data?.displayIcon || '',
      price: baseCost,
      discountPrice: firstCostValue(entry.TotalDiscountedCost)
        || firstCostValue(legacy?.TotalDiscountedCost) || 0,
      remainingSeconds: entry.DurationRemainingInSeconds ?? featured?.BundleRemainingDurationInSeconds ?? 0,
      wholesaleOnly: !!entry.WholesaleOnly,
      items,
    };
  } catch {
    return null;
  }
}

const RIOT_ERROR_TEXT = {
  SCHEDULED_DOWNTIME: 'Valorant is down for scheduled maintenance.',
  INVALID_HEADERS: 'Riot refused the request headers, so this script may be out of date.',
  TOO_MANY_REQUESTS: 'Riot is rate-limiting this account.',
};
function storefrontError(status, body){
  let code = '';
  try { code = JSON.parse(body)?.errorCode || ''; } catch { /* not JSON, or an empty body */ }
  if (code === 'BAD_CLAIMS') return signInError('Riot refused this session. Sign in again.');
  return new Error(RIOT_ERROR_TEXT[code] || `Riot's store didn't answer (HTTP ${status}).`);
}

// checkAccountStore() from step 2 on: the sign-in is done by the caller, which has to look at
// whose token came back before anything is fetched with it.
async function fetchStore({ accessToken, idToken }){
  const entResp = await fetch('https://entitlements.auth.riotgames.com/api/token/v1', {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'User-Agent': RIOT_USER_AGENT },
    body: '{}',
  });
  if (!entResp.ok) throw new Error(`Riot's entitlements service didn't answer (HTTP ${entResp.status}).`);
  const { entitlements_token: entitlementsToken } = await entResp.json();

  const userResp = await fetch('https://auth.riotgames.com/userinfo', {
    headers: { Authorization: `Bearer ${accessToken}`, 'User-Agent': RIOT_USER_AGENT },
  });
  const puuid = (await userResp.json())?.sub;
  if (!puuid) throw new Error('Could not tell which account this is.');

  const geoResp = await fetch('https://riot-geo.pas.si.riotgames.com/pas/v1/product/valorant', {
    method: 'PUT',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', 'User-Agent': RIOT_USER_AGENT },
    body: JSON.stringify({ id_token: idToken }),
  });
  const shard = (await geoResp.json())?.affinities?.live;
  if (!shard) throw new Error('Could not find this account\'s region.');

  const verResp = await fetch(`${VALORANT_API_BASE}/version`);
  const clientVersion = (await verResp.json())?.data?.riotClientVersion;

  const clientPlatform = Data.fromString(JSON.stringify({
    platformType: 'PC',
    platformOS: 'Windows',
    platformOSVersion: '10.0.19042.1.256.64bit',
    platformChipset: 'Unknown',
  })).toBase64String();

  const commonHeaders = {
    Authorization: `Bearer ${accessToken}`,
    'X-Riot-Entitlements-JWT': entitlementsToken,
    'X-Riot-ClientVersion': clientVersion || '',
    'X-Riot-ClientPlatform': clientPlatform,
    'User-Agent': RIOT_USER_AGENT,
  };
  let storeResp = await fetch(`https://pd.${shard}.a.pvp.net/store/v3/storefront/${puuid}`, {
    method: 'POST',
    headers: { ...commonHeaders, 'Content-Type': 'application/json' },
    body: '{}',
  });
  if (!storeResp.ok) {
    storeResp = await fetch(`https://pd.${shard}.a.pvp.net/store/v2/storefront/${puuid}`, {
      headers: commonHeaders,
    });
  }
  if (!storeResp.ok) throw storefrontError(storeResp.status, await storeResp.text());
  const store = await storeResp.json();

  const offerUuids = store?.SkinsPanelLayout?.SingleItemOffers || [];
  const costsByUuid = {};
  (store?.SkinsPanelLayout?.SingleItemStoreOffers || []).forEach(o => { costsByUuid[o.OfferID] = o.Cost; });
  const items = await Promise.all(offerUuids.map(async (uuid) => {
    const price = firstCostValue(costsByUuid[uuid]);
    try {
      const r = await fetch(`${VALORANT_API_BASE}/weapons/skinlevels/${uuid}`);
      const j = await r.json();
      return { uuid, name: j?.data?.displayName || 'Unknown skin', imageUrl: j?.data?.displayIcon || '', price };
    } catch {
      return { uuid, name: 'Unknown skin', imageUrl: '', price };
    }
  }));

  const featured = store?.FeaturedBundle || {};
  const featuredEntries = (featured.Bundles || []).length
    ? featured.Bundles
    : (featured.Bundle ? [featured.Bundle] : []);
  const bundles = (await Promise.all(
    featuredEntries.map(entry => resolveFeaturedBundle(entry, featured))
  )).filter(Boolean);

  let nightMarket = null;
  const bonusOffers = store?.BonusStore?.BonusStoreOffers || [];
  if (bonusOffers.length) {
    const offers = await Promise.all(bonusOffers.map(async (entry) => {
      const offer = entry?.Offer || {};
      const info = await resolveAccessoryReward((offer.Rewards || [])[0] || {});
      return {
        ...info,
        price: firstCostValue(offer.Cost),
        discountPrice: firstCostValue(entry?.DiscountCosts),
        discountPercent: entry?.DiscountPercent || 0,
      };
    }));
    nightMarket = {
      offers,
      remainingSeconds: store?.BonusStore?.BonusStoreRemainingDurationInSeconds || 0,
    };
  }

  const accessoryOffers = store?.AccessoryStore?.AccessoryStoreOffers || [];
  const accessories = await Promise.all(accessoryOffers.map(async (entry) => {
    const offer = entry?.Offer || {};
    const info = await resolveAccessoryReward((offer.Rewards || [])[0] || {});
    return { ...info, price: firstCostValue(offer.Cost) };
  }));

  const identity = await fetchEquippedIdentity(shard, puuid, commonHeaders);
  const wallet = await fetchWallet(shard, puuid, commonHeaders);

  return {
    checkedAt: Date.now(),
    items,
    itemsRemainingSeconds: store?.SkinsPanelLayout?.SingleItemOffersRemainingDurationInSeconds || 0,
    bundles,
    accessories,
    accessoriesRemainingSeconds: store?.AccessoryStore?.AccessoryStoreRemainingDurationInSeconds || 0,
    nightMarket,
    identity,
    wallet,
    error: '',
  };
}

function collectOfferedItems(result){
  const out = [];
  (result?.items || []).forEach(it => out.push({ name: it.name, source: 'daily store' }));
  (result?.nightMarket?.offers || []).forEach(it => out.push({ name: it.name, source: 'night market' }));
  (result?.bundles || []).forEach(b => (b?.items || []).forEach(it => out.push({ name: it.name, source: 'bundle' })));
  (result?.accessories || []).forEach(it => out.push({ name: it.name, source: 'accessory shop' }));
  return out;
}

function wishlistMatchesForItem(itemName, wishlist){
  const lower = (itemName || '').toLowerCase();
  return (wishlist || []).filter(w => {
    const wl = (w.name || '').toLowerCase().trim();
    return wl && (lower.includes(wl) || wl.includes(lower));
  });
}
// ---------------------------------------------------------------- end COPIED

async function notify(id, title, body){
  try {
    const n = new Notification();
    n.identifier = id;
    n.title = title;
    n.body = body;
    n.sound = 'default';
    await n.schedule();
  } catch (e) {
    console.error(`notification failed: ${e.message}`);
  }
}

// ---------------------------------------------------------------- the check

function nextUtcMidnight(now){
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

// Signs in and refuses a token that belongs to a different account. iOS keeps a cookie store of
// its own, and Apple's documentation is not consistent about whether it can replace the Cookie
// header set above. If it ever does, a second account would be handed the first one's session, and
// without this its store would be saved under the wrong name.
async function signIn(label, sessions, session){
  const auth = await silentReauth(session);
  const { puuid, riotId } = tokenAccount(auth.idToken);
  if (puuid) {
    const who = riotId || 'a different Riot account';
    const other = Object.keys(sessions).find(l => l !== label && sessions[l].puuid === puuid);
    if ((session.puuid && session.puuid !== puuid) || other) {
      throw new Error(`Riot answered as ${who}${other ? `, which is saved as "${other}"` : ''}, not "${label}". Close Scriptable fully and try again. If it repeats, those cookies belong to the other account.`);
    }
  }
  const updated = { ...session, ...auth.renewed, ...(puuid ? { puuid } : {}) };
  return { auth, updated, riotId };
}

async function checkAccount(label, cache, { force = false } = {}){
  const now = Date.now();
  const entry = cache.accounts[label] || (cache.accounts[label] = {});

  // Riot answered earlier but Supabase didn't: finish that upload without asking Riot again.
  const fresh = entry.result && entry.rotatesAt > now;
  if (fresh && entry.unsynced && !force) {
    try { await uploadResult(label, entry); entry.message = ''; } catch (e) { entry.message = e.message; }
    return;
  }
  if (!force && entry.needsSignIn && !fresh) { await remindSignIn(label, entry); return; }
  if (!force && (fresh || entry.retryAt > now)) return;

  try {
    const sessions = loadSessions();
    if (!sessions[label]) throw signInError('No saved session on this iPhone.');
    const { auth, updated } = await signIn(label, sessions, sessions[label]);
    // Saved before the store is fetched: the old cookies may already be on their way out.
    saveSessions({ ...loadSessions(), [label]: updated });

    const result = await fetchStore(auth);
    const left = result.itemsRemainingSeconds;
    const rotatesAt = (left ? result.checkedAt + left * 1000 : nextUtcMidnight(result.checkedAt)) + ROTATION_SLACK_MS;
    cache.accounts[label] = { result, rotatesAt, wishlisted: [], unsynced: true, message: '' };
  } catch (e) {
    entry.message = e.message || String(e);
    entry.needsSignIn = !!e.signIn;
    entry.retryAt = now + RETRY_MS;
    if (e.signIn) await remindSignIn(label, entry);
    return;
  }

  const done = cache.accounts[label];
  const wishlist = await fetchWishlist(label);
  const hits = collectOfferedItems(done.result).filter(it => wishlistMatchesForItem(it.name, wishlist).length);
  done.wishlisted = hits.map(it => it.name);
  if (hits.length) {
    await notify(`p25-valorant-wishlist-${label}`, 'Valorant shop alert',
      `${label}: ${hits.map(it => `${it.name} (${it.source})`).join(', ')}. Wishlisted and on sale right now!`);
  }
  try { await uploadResult(label, done); } catch (e) { done.message = e.message; }
}

// Once a day at most, and without asking Riot again: only fresh cookies can change the answer.
async function remindSignIn(label, entry){
  if (entry.remindAt > Date.now()) return;
  entry.remindAt = Date.now() + 23 * 60 * 60 * 1000;
  await notify(`p25-valorant-signin-${label}`, 'Valorant sign-in needed',
    `${label}: ${entry.message} The daily shop check is paused on this iPhone. On your PC, press 📱 on the Shop Tracker in Project 25 and scan the code.`);
}

async function uploadResult(label, entry){
  await callRpc('valorant_set_daily_store', { p_label: label, p_result: entry.result });
  entry.unsynced = false;
}

async function checkAll(opts){
  const cache = loadCache();
  const labels = Object.keys(loadSessions());
  for (const label of labels) {
    await checkAccount(label, cache, opts);
    saveCache(cache); // after each one, so iOS ending the run early can't lose a finished account
  }
  return { cache, labels };
}

function summary({ cache, labels }){
  if (!labels.length) return 'No Valorant account on this iPhone yet. Open the script in Scriptable to add one.';
  return labels.map(label => {
    const e = cache.accounts[label] || {};
    const fresh = e.result && e.rotatesAt > Date.now();
    const lines = fresh ? e.result.items.map(it => `${(e.wishlisted || []).includes(it.name) ? '★ ' : ''}${it.name}, ${it.price} VP`) : [];
    if (e.message) lines.push(`⚠ ${e.message}`);
    return `${label}\n${lines.join('\n') || 'Nothing yet.'}`;
  }).join('\n\n');
}

// ---------------------------------------------------------------- adding an account

async function ask(title, message, actions, { cancel = 'Cancel', sheet = false } = {}){
  const a = new Alert();
  a.title = title;
  if (message) a.message = message;
  actions.forEach(t => a.addAction(t));
  a.addCancelAction(cancel);
  return sheet ? a.presentSheet() : a.presentAlert(); // -1 when cancelled
}
async function tell(title, message){
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction('OK');
  await a.presentAlert();
}

async function saveAccount(label, cookies){
  const sessions = loadSessions();
  const known = sessions[label] && sessions[label].puuid;
  const { updated, riotId } = await signIn(label, sessions, { ...cookies, ...(known ? { puuid: known } : {}) });
  saveSessions({ ...sessions, [label]: { ...updated, savedAt: Date.now() } });
  const cache = loadCache();
  if (cache.accounts[label]) {
    Object.assign(cache.accounts[label], { needsSignIn: false, retryAt: 0, remindAt: 0, message: '' });
    saveCache(cache);
  }
  // also the moment iOS asks to allow notifications, while you're here to answer
  await notify(`p25-valorant-signin-${label}`, 'Valorant shop check is ready', `${riotId || label} is set up on this iPhone.`);
}

// From the QR code valorant-phone-link.mjs shows on the PC. Any web page or QR code can open this
// address, so nothing is saved until you say so.
async function importFromLink(q){
  let more = [];
  try { more = JSON.parse(q.more || '[]'); } catch (e) { /* the first account can still be added */ }
  const found = [[q.label, q.ssid, q.clid], ...more]
    .map(([label, ssid, clid]) => ({ label: String(label || '').trim(), cookies: { ssid, ...(clid ? { clid } : {}) } }))
    .filter(a => a.label && a.cookies.ssid);
  if (!found.length) { await tell('Nothing to add', 'That code has no Valorant session in it.'); return; }
  const names = found.map(a => `"${a.label}"`).join(' and ');
  const go = await ask(found.length > 1 ? 'Add these accounts?' : 'Add this account?', `Save the Riot session for ${names} on this iPhone? Only do this if you just scanned the code on your own PC.`, ['Add']);
  if (go !== 0) return;
  await finishAdding(found);
}

async function addByHand(){
  const a = new Alert();
  a.title = 'Add or refresh an account';
  a.message = 'Use the same name the account has in Project 25. The two values are cookies under auth.riotgames.com, copied on a computer.';
  a.addTextField('Account name', '');
  a.addSecureTextField('ssid', '');
  a.addTextField('clid', '');
  a.addAction('Save');
  a.addCancelAction('Cancel');
  if (await a.presentAlert() !== 0) return;
  const [label, ssid, clid] = [0, 1, 2].map(i => a.textFieldValue(i).trim());
  if (!label || !ssid) { await tell('Not saved', 'The account name and ssid are both needed.'); return; }
  await finishAdding([{ label, cookies: { ssid, ...(clid ? { clid } : {}) } }]);
}

// One account failing must not cost the others, so each is saved and reported on its own.
async function finishAdding(accounts){
  const report = [];
  let saved = 0;
  for (const { label, cookies } of accounts) {
    try {
      await saveAccount(label, cookies);
    } catch (e) {
      report.push(`${label}\n⚠ Not saved. ${e.message}`);
      continue;
    }
    saved++;
    const cache = loadCache();
    await checkAccount(label, cache, { force: true });
    saveCache(cache);
    report.push(summary({ cache, labels: [label] }));
  }
  await tell(!saved ? 'Not saved' : saved > 1 ? 'Accounts added' : 'Account added', report.join('\n\n'));
}

async function removeAccount(){
  const sessions = loadSessions();
  const labels = Object.keys(sessions);
  if (!labels.length) { await tell('No accounts', 'There is nothing to remove.'); return; }
  const i = await ask('Remove from this iPhone', 'Its history in Project 25 is kept.', labels, { sheet: true });
  if (i < 0) return;
  delete sessions[labels[i]];
  saveSessions(sessions);
  const cache = loadCache();
  delete cache.accounts[labels[i]];
  saveCache(cache);
}

async function menu(){
  const labels = Object.keys(loadSessions());
  const i = await ask('Valorant shop', labels.length ? `On this iPhone: ${labels.join(', ')}` : 'No account on this iPhone yet.',
    ['Check now', 'Add or refresh an account', 'Remove an account', 'Preview the widget'], { sheet: true });
  if (i === 0) await tell('Valorant shop', summary(await checkAll({ force: true })));
  if (i === 1) await addByHand();
  if (i === 2) await removeAccount();
  if (i === 3) await (await buildWidget(loadCache(), 'medium', '')).presentMedium();
}

// ---------------------------------------------------------------- the widget

const INK = new Color('#ECE8E1');
const DIM = new Color('#ECE8E1', 0.6);
const RED = new Color('#FF4655');
const GOLD = new Color('#F5C451');

function addLine(to, text, font, color){
  const t = to.addText(text);
  t.font = font;
  t.textColor = color;
  t.lineLimit = 1;
  t.minimumScaleFactor = 0.7;
  return t;
}

async function skinImage(url){
  if (!url) return null;
  try { return await new Request(url).loadImage(); } catch (e) { return null; }
}

async function buildWidget(cache, family, wanted){
  let labels;
  try { labels = Object.keys(loadSessions()); } catch (e) { labels = Object.keys(cache.accounts); } // Keychain unreadable: draw the last result
  const label = labels.find(l => l.toLowerCase() === String(wanted || '').trim().toLowerCase()) || labels[0];
  const e = (label && cache.accounts[label]) || {};
  const now = Date.now();
  const fresh = !!e.result && e.rotatesAt > now;
  const w = new ListWidget();
  // a hint only; iOS decides. Every refresh runs this script, so it doubles as a second trigger.
  w.refreshAfterDate = new Date(fresh && !e.unsynced ? e.rotatesAt : now + RETRY_MS);

  if (family && family.startsWith('accessory')) {
    const hits = (e.wishlisted || []).length;
    addLine(w, fresh ? (hits ? `★ ${e.wishlisted[0]}` : 'No wishlist hits today') : 'Shop not checked yet', Font.mediumSystemFont(12), Color.white());
    return w;
  }

  w.backgroundColor = new Color('#0F1923');
  w.setPadding(12, 14, 12, 14);
  const head = w.addStack();
  head.centerAlignContent();
  addLine(head, label || 'Valorant shop', Font.boldSystemFont(12), RED);
  head.addSpacer();
  if (fresh && family !== 'small') {
    const d = head.addDate(new Date(e.rotatesAt - ROTATION_SLACK_MS));
    d.applyTimerStyle();
    d.font = Font.mediumMonospacedSystemFont(11);
    d.textColor = DIM;
    d.rightAlignText();
  }
  w.addSpacer(6);

  if (!label || !fresh) {
    addLine(w, !label ? 'Open Scriptable to add an account.' : (e.message || "Today's shop hasn't been checked yet."), Font.systemFont(12), INK).lineLimit = 4;
    w.addSpacer();
    return w;
  }

  const items = e.result.items.slice(0, 4);
  const cell = (to, it, image, height) => {
    const hit = (e.wishlisted || []).includes(it.name);
    if (image) {
      const img = to.addImage(image);
      img.imageSize = new Size(110, height);
      img.applyFittingContentMode();
    }
    addLine(to, `${hit ? '★ ' : ''}${it.name}`, Font.semiboldSystemFont(11), hit ? GOLD : INK);
    addLine(to, `${it.price.toLocaleString()} VP`, Font.systemFont(10), DIM);
  };
  if (family === 'small') {
    items.forEach((it, i) => { if (i) w.addSpacer(3); cell(w, it, null, 0); });
  } else {
    const images = await Promise.all(items.map(it => skinImage(it.imageUrl)));
    const height = family === 'large' ? 62 : 26;
    for (let r = 0; r < items.length; r += 2) {
      if (r) w.addSpacer(family === 'large' ? 14 : 4);
      const row = w.addStack();
      items.slice(r, r + 2).forEach((it, c) => {
        if (c) row.addSpacer();
        const col = row.addStack();
        col.layoutVertically();
        col.size = new Size(140, 0);
        cell(col, it, images[r + c], height);
      });
    }
  }
  if (e.message) addLine(w, `⚠ ${e.message}`, Font.systemFont(9), GOLD);
  w.addSpacer();
  return w;
}

// ---------------------------------------------------------------- start

async function main(){
  if (config.runsInWidget) {
    let cache = loadCache();
    try { ({ cache } = await checkAll({})); } catch (e) { console.error(e.message); } // still draw what we have
    Script.setWidget(await buildWidget(cache, config.widgetFamily, args.widgetParameter));
    return;
  }
  const q = args.queryParameters || {};
  if (config.runsInApp && q.ssid) { await importFromLink(q); return; }
  if (config.runsInApp && args.shortcutParameter == null) { await menu(); return; }
  // From the Shortcuts automation: no questions, and the text is there if the shortcut wants it.
  Script.setShortcutOutput(summary(await checkAll({})));
}

await main();
Script.complete();
