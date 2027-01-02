/* ---------- offline app-shell cache ----------
   Precaches the static app shell (HTML/CSS/JS/icons/fonts/supabase-js) so the
   page can open with no connection. Actual data still comes from Supabase
   over the network (see js/persistence.js for the offline data fallback) —
   this worker deliberately leaves supabase.co requests alone so load()/save()
   see real network failures instead of a stale cached API response.
------------------------------------------------- */
const SHELL_CACHE = 'p25-shell-v111';
// Bumped to v2 alongside adding pinimg.com to LIVE_DATA_HOSTS below: the activate handler
// deletes every cache not in CURRENT_CACHES, so renaming this is what reclaims the Pinterest
// images an earlier build had already written into it.
const RUNTIME_CACHE = 'p25-runtime-v2';
// Every photo you uploaded, once per device. The installed iPhone app starts each time with an empty
// browser cache, so without this it downloaded all of them again on every open (measured: 44 photos,
// 3 MB, six times in a day), out of Supabase's 5 GB a month. Safe to keep for good: a photo's address is
// never reused (uploadCompressedImage() in js/core.js), and deleteStorageImage() drops it from here.
const PHOTO_CACHE = 'p25-photos-v1';
const PHOTO_MAX = 400; // oldest out first
const CURRENT_CACHES = [SHELL_CACHE, RUNTIME_CACHE, PHOTO_CACHE];

const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './manifest.json',
  // Same list, same order, as the <script> tags in index.html — cache.addAll() rejects as a unit,
  // so a name that drifts out of sync here fails the whole install and leaves the app with no
  // shell at all. A name merely *missing* is quieter and worse: it installs fine and the app then
  // boots offline with that tab's render function undefined.
  // first, exactly as in index.html: it decides the role before anything else runs
  './js/pin.js',
  './js/core.js',
  './js/merge.js',
  './js/persistence.js',
  './js/live.js',
  './js/protecteddays.js',
  './js/nav.js',
  './js/goals.js',
  './js/wall.js',
  './js/habits.js',
  './js/countdowns.js',
  './js/settings.js',
  './js/subtaborder.js',
  './js/backups.js',
  './js/access.js',
  './js/mantras.js',
  './js/motivation.js',
  './js/music.js',
  './js/checklists.js',
  './js/daypicture.js',
  './js/scratch.js',
  './js/finance.js',
  './js/wishlist.js',
  './js/jobs.js',
  './js/fitness.js',
  './js/food.js',
  './js/valorant.js',
  './js/clock.js',
  './js/calendar.js',
  './js/tft.js',
  './js/social.js',
  './js/weekboard.js',
  './js/uselog.js',
  './js/nextup.js',
  './js/quests.js',
  './js/trophies.js',
  './js/focusroom.js',
  './js/recap.js',
  './js/reminders.js',
  './js/insights.js',
  './js/main.js',
  './favicon.ico',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
  'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js',
  'https://fonts.googleapis.com/css2?family=Inter:opsz,wght@14..32,400..800&display=swap'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE)
      // 'reload' for our own files: a plain addAll() is answered from the browser's HTTP cache, so
      // right after a deploy it would store the previous build's files under the new cache name.
      .then(cache => cache.addAll(SHELL_ASSETS.map(u =>
        u.startsWith('./') ? new Request(u, { cache: 'reload' }) : u)))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => !CURRENT_CACHES.includes(k)).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);
  // Settings reads this file to learn the newest deployed version (renderAppVersion(), js/settings.js).
  // Answered from the cache it would call an old page the latest, so it always goes to the network.
  if (url.pathname === self.location.pathname) return;
  if (url.hostname.endsWith('.supabase.co') && url.pathname.startsWith('/storage/v1/object/public/icons/') && !req.headers.has('range')) {
    event.respondWith(photoFirst(event));
    return;
  }
  // Data reads/writes must always hit the network live — never intercept these,
  // so persistence.js's own offline handling (local cache fallback) kicks in. This
  // also covers the Valorant APIs (rank/history/store data changes constantly —
  // unlike the fonts/supabase-js bundle below, it must never be served from cache).
  // The YouTube IFrame API (session music, js/music.js) is a versioned loader that pulls the real
  // widget code itself — caching it would pin a stale player, and it's useless offline anyway.
  // Loopback is scripts/valorant-local-server.mjs (Valorant Local Helper / Live Match). Its
  // GET /status heartbeat is cross-origin, so without this it fell through to cacheFirst below
  // and the connection dot could keep reporting "connected" against a server that had been
  // stopped. Nothing it serves is cacheable — it's all live machine state.
  // api.metatft.com is the TFT rank/LP sync (js/tft.js). Same reasoning as the Valorant APIs: it's
  // live rank data that changes every game, so it must never come back from cache. Note this is
  // only the API host — raw.communitydragon.org (the TFT rank crests) is deliberately NOT listed,
  // since those are immutable art and are worth caching for offline.
  // The access log's IP-geolocation lookups (js/access.js). Listed for a sharper reason than the
  // rest: the cross-origin branch below is cache-FIRST, so a cached lookup would pin the answer to
  // whatever network the app was first opened on and every later session would claim that place.
  // Instagram and TikTok are the Motivation tab's video links (js/motivation.js), and they are
  // listed for a different reason again from the rest: a cross-origin IFRAME load is a
  // `mode: 'navigate'` request, so without this it falls into the navigate branch below and gets
  // networkFirst'd against the SHELL cache — which would write a third-party embed page into the
  // app shell and, on any network blip, serve './index.html' INTO the video frame, rendering the
  // whole app inside the player. This is also why youtube.com above already had to be here.
  // pinimg.com is the Motivation tab's Pinterest collections (i.pinimg.com stills, v*.pinimg.com
  // clips), and it is here for a reason of its own: those collections now show 25 DIFFERENT pins
  // every day rather than recycling one set, so the cache-first branch below would write 25 new
  // images a day into a RUNTIME_CACHE that is never evicted and never version-bumped — hundreds of
  // megabytes on a phone within a few months, for photos that are replaced tomorrow. Leaving them
  // to the browser's own HTTP cache keeps repeat views within a day just as cheap, and that cache
  // is size-managed and evicted, which Cache Storage is not.
  // cdninstagram.com and fbcdn.net are also where the story viewer's files come from (js/social.js). They
  // must never be kept: that tool promises nothing you looked at stays on the device.
  // The last three are the Fitness tab's food databases (js/food.js): every search is a new URL, so
  // cache-first would store each one forever, and a corrected product would never show.
  const LIVE_DATA_HOSTS = ['.supabase.co', 'api.henrikdev.xyz', 'valorant-api.com',
    'api.metatft.com', 'api.elevenlabs.io', 'ipwho.is', 'ipapi.co', 'get.geojs.io', 'pinimg.com',
    'youtube.com', 'youtube-nocookie.com', 'ytimg.com', 'ggpht.com',
    'instagram.com', 'cdninstagram.com', 'fbcdn.net', 'tiktok.com', 'tiktokcdn.com', 'tiktokcdn-us.com', 'ttwstatic.com',
    'api.nal.usda.gov', 'data.cityofnewyork.us', 'openfoodfacts.org',
    '127.0.0.1', 'localhost'];
  if (LIVE_DATA_HOSTS.some(h => url.hostname === h || url.hostname.endsWith(h))) return;

  if (req.mode === 'navigate' || url.origin === self.location.origin) {
    event.respondWith(networkFirst(req, SHELL_CACHE, req.mode === 'navigate' ? './index.html' : null));
    return;
  }
  // Cross-origin static assets (fonts, supabase-js CDN): cache-first, since
  // they're effectively immutable and this keeps things fast + reliable offline.
  event.respondWith(cacheFirst(req, RUNTIME_CACHE));
});

/* ---------- reminders ----------
   Sent by supabase/functions/push-reminders, switched on in js/reminders.js. Every push must show a
   notification: iOS drops the subscription of an app that receives one silently. */
self.addEventListener('push', (event) => {
  let m = {};
  try { m = event.data.json(); } catch (e) { /* shown with the defaults below */ }
  const show = self.registration.showNotification(m.title || 'Project 25', {
    body: m.body || 'Your dailies are waiting.', tag: 'p25-day', icon: './icons/icon-192.png',
  });
  const count = Number.isInteger(m.left) && self.navigator.setAppBadge ? self.navigator.setAppBadge(m.left).catch(() => {}) : null;
  event.waitUntil(Promise.all([show, count]));
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((open) =>
    open.length ? open[0].focus() : self.clients.openWindow('./index.html')));
});

async function networkFirst(req, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  // index.html asks for styles.css?v=N and js/*.js?v=N (N is the same number as SHELL_CACHE), so a new page
  // can never be handed an old file by a cache in front of this worker. Stored without the ?v=, so
  // the precached copy and the fetched one are the same entry and offline finds it either way.
  const key = req.url.replace(/\?v=\d+$/, '');
  try {
    // 'no-cache' = always ask the server whether our copy is current (a 304 when it is). GitHub Pages
    // serves everything with max-age=600, so without it "network first" meant "HTTP cache first" for
    // ten minutes after a deploy: the page reloaded as the new index.html with the OLD styles.css.
    const res = await fetch(req, { cache: 'no-cache' });
    if (res && res.ok) cache.put(key, res.clone());
    return res;
  } catch (e) {
    const cached = (await cache.match(key)) || (fallbackUrl && await cache.match(fallbackUrl));
    if (cached) return cached;
    throw e;
  }
}

async function photoFirst(event) {
  const url = event.request.url;
  const cache = await caches.open(PHOTO_CACHE);
  const kept = await cache.match(url, { ignoreVary: true });
  if (kept) return kept;
  let res;
  // asked for in the open ('cors'), because an opaque answer can't be told from an error page and
  // is counted against the device's storage as several megabytes
  try { res = await fetch(url, { mode: 'cors', credentials: 'omit' }); }
  catch (e) { return fetch(event.request); }
  if (res.ok) {
    const copy = res.clone();
    event.waitUntil(cache.put(url, copy).then(async () => {
      const keys = await cache.keys();
      await Promise.all(keys.slice(0, Math.max(0, keys.length - PHOTO_MAX)).map(k => cache.delete(k)));
    }).catch(() => {})); // a full device only means it is downloaded again
  }
  return res;
}

async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  // caches.match() as well, because install puts supabase-js and the font stylesheet in SHELL_CACHE.
  // Looking only in the runtime cache left them there unused: a first reopen offline had no
  // supabase-js, and the app couldn't even show the copy of the data it keeps on the device.
  const cached = (await cache.match(req)) || (await caches.match(req, { ignoreVary: true }));
  if (cached) return cached;
  const res = await fetch(req);
  if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
  return res;
}
