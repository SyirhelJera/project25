  /* ================= VALORANT ================= */
  const HENRIK_BASE = 'https://api.henrikdev.xyz/valorant';
  const VAL_REGION_LABELS = { na:'NA', eu:'EU', ap:'APAC', kr:'KR', latam:'LATAM', br:'BR' };
  const VALORANT_API_BASE = 'https://valorant-api.com/v1';

  // Rank tier icons (id -> {name, small, large}), fetched once from the public valorant-api.com
  // reference API (no key required) and cached for the session.
  let valTierIconCache = null;
  let valTierIconPromise = null;
  function ensureValTierIcons(){
    if(valTierIconCache) return Promise.resolve(valTierIconCache);
    if(valTierIconPromise) return valTierIconPromise;
    valTierIconPromise = fetch(VALORANT_API_BASE+'/competitivetiers')
      .then(r=>r.json())
      .then(json=>{
        const episodes = (json && Array.isArray(json.data)) ? json.data : [];
        const latest = episodes[episodes.length-1];
        const map = {};
        if(latest && Array.isArray(latest.tiers)){
          latest.tiers.forEach(t=>{
            map[t.tier] = { name: t.tierName, small: t.smallIcon, large: t.largeIcon };
          });
        }
        valTierIconCache = map;
        renderValorant();
        return map;
      })
      .catch(()=>{ valTierIconCache = {}; return valTierIconCache; });
    return valTierIconPromise;
  }
  ensureValTierIcons();

  // Agent reference art (name lowercased -> {name, icon, background}), used to paint a faint
  // watermark of the last-played agent behind an account's card. Same no-key public API as tiers.
  let valAgentCache = null;
  let valAgentPromise = null;
  function ensureValAgentIcons(){
    if(valAgentCache) return Promise.resolve(valAgentCache);
    if(valAgentPromise) return valAgentPromise;
    valAgentPromise = fetch(VALORANT_API_BASE+'/agents?isPlayableCharacter=true')
      .then(r=>r.json())
      .then(json=>{
        const map = {};
        (json && Array.isArray(json.data) ? json.data : []).forEach(a=>{
          if(!a.displayName) return;
          const entry = {
            name: a.displayName,
            icon: a.displayIcon,
            portrait: a.displayIconSmall || a.displayIcon,
            role: (a.role && a.role.displayName) || '',
            background: a.fullPortrait || a.background,
          };
          map[a.displayName.toLowerCase()] = entry;
          // Riot's live-match endpoints identify agents by CharacterID (a uuid), not by name, so
          // the same entries are keyed both ways off this one fetch — see valAgentByUuid().
          if(a.uuid) map[a.uuid.toLowerCase()] = entry;
        });
        valAgentCache = map;
        renderValorant();
        return map;
      })
      .catch(()=>{ valAgentCache = {}; return valAgentCache; });
    return valAgentPromise;
  }
  ensureValAgentIcons();
  function valAgentByUuid(uuid){
    return (uuid && valAgentCache) ? (valAgentCache[String(uuid).toLowerCase()] || null) : null;
  }

  // Map reference data (mapUrl -> {name, splash, icon}), for the Live Match panel's header. The
  // MapID the live-match endpoints return IS the mapUrl string, so it keys directly. Same
  // lazy-once-per-session shape as the tier/agent caches above.
  let valMapCache = null;
  let valMapPromise = null;
  function ensureValMapDb(){
    if(valMapCache) return Promise.resolve(valMapCache);
    if(valMapPromise) return valMapPromise;
    valMapPromise = fetch(VALORANT_API_BASE+'/maps')
      .then(r=>r.json())
      .then(json=>{
        const map = {};
        (json && Array.isArray(json.data) ? json.data : []).forEach(m=>{
          if(!m.mapUrl) return;
          map[m.mapUrl.toLowerCase()] = { name: m.displayName || '', splash: m.splash || '', icon: m.listViewIcon || '' };
        });
        valMapCache = map;
        renderValLive();
        return map;
      })
      .catch(()=>{ valMapCache = {}; return valMapCache; });
    return valMapPromise;
  }

  // Weapon skin database (uuid/name/icon), used to power the wishlist's search-as-you-type
  // picker so users pick a real skin (with its actual thumbnail) instead of typing a name from
  // memory. Same no-key public reference API as tiers/agents above. Entries with no
  // contentTierUuid are the weapon's own default "Standard" skin (and the "Random Favorite Skin"
  // selector) — neither is ever sold in the daily store, so they're filtered out here.
  let valSkinDbCache = null;
  let valSkinDbPromise = null;
  function ensureValSkinDb(){
    if(valSkinDbCache) return Promise.resolve(valSkinDbCache);
    if(valSkinDbPromise) return valSkinDbPromise;
    valSkinDbPromise = fetch(VALORANT_API_BASE+'/weapons/skins?language=en-US')
      .then(r=>r.json())
      .then(json=>{
        const skins = (json && Array.isArray(json.data)) ? json.data : [];
        valSkinDbCache = skins
          .filter(s=> s.contentTierUuid && s.displayName)
          .map(s=>({
            uuid: s.uuid,
            name: s.displayName,
            // kept for the wishlist total: valorant-api publishes no prices, but a skin's content
            // tier implies its standard one (see VAL_TIER_STD_PRICE)
            tier: s.contentTierUuid,
            icon: s.displayIcon
              || (s.chromas && s.chromas[0] && (s.chromas[0].displayIcon || s.chromas[0].fullRender))
              || (s.levels && s.levels[0] && s.levels[0].displayIcon)
              || ''
          }));
        return valSkinDbCache;
      })
      .catch(()=>{ valSkinDbCache = []; return valSkinDbCache; });
    return valSkinDbPromise;
  }
  ensureValSkinDb();

  /* Content tiers (Select/Deluxe/Premium/Exclusive/Ultra), fetched once from the same keyless
     reference API. Resolved by uuid -> devName rather than hardcoding the five tier uuids: they're
     stable, but they're reverse-engineered constants and a wrong one here would silently misprice
     a whole tier. Riot prices skins by tier, so the tier is the only price signal available for a
     skin that isn't currently in anyone's store — valorant-api publishes no prices at all. These
     are the standard figures and are *estimates*: Exclusive and Ultra in particular vary per skin,
     so anything derived from them is labelled as approximate wherever it's shown. */
  const VAL_TIER_STD_PRICE = { Select:875, Deluxe:1275, Premium:1775, Exclusive:2175, Ultra:2475 };

  /* Melee is the exception that breaks tier-based pricing, so it's excluded from it entirely.
     Two separate problems, either one fatal: melee skins are priced on a different scale from
     guns (1,750-5,950 rather than 875-2,475), and Riot tags essentially every melee skin
     "Exclusive" regardless of what it costs — Recon Balisong (1,750) and Elderflame Dagger
     (5,950) carry the identical content-tier uuid. So no melee price can be inferred from a tier,
     and pretending otherwise is how Soulstrife Scythe (3,550) came out as 2,175. A melee skin
     gets a price only from somewhere real: today's store, a price seen in a past check, or one
     typed in by hand. The Melee "weapon" in valorant-api owns every melee skin, which is how
     they're identified. */
  let valMeleeCache = null;
  let valMeleePromise = null;
  function ensureValMeleeSkins(){
    if(valMeleeCache) return Promise.resolve(valMeleeCache);
    if(valMeleePromise) return valMeleePromise;
    valMeleePromise = fetch(VALORANT_API_BASE+'/weapons?language=en-US')
      .then(r=>r.json())
      .then(json=>{
        const melee = ((json && json.data) || []).find(w=>/melee/i.test(w.displayName||''));
        const uuids = new Set(), names = new Set();
        ((melee && melee.skins) || []).forEach(s=>{
          if(s.uuid) uuids.add(s.uuid);
          if(s.displayName) names.add(s.displayName.toLowerCase());
        });
        valMeleeCache = { uuids, names };
        return valMeleeCache;
      })
      // an empty set fails *open* — melee then falls back to the tier estimate, which is the old
      // (wrong) behaviour but only when the lookup itself is unavailable
      .catch(()=>{ valMeleeCache = { uuids:new Set(), names:new Set() }; return valMeleeCache; });
    return valMeleePromise;
  }
  ensureValMeleeSkins();
  function valIsMeleeSkin(skinUuid, name){
    if(!valMeleeCache) return false;
    if(skinUuid && valMeleeCache.uuids.has(skinUuid)) return true;
    return !!(name && valMeleeCache.names.has(name.trim().toLowerCase()));
  }
  let valContentTierCache = null;
  let valContentTierPromise = null;
  function ensureValContentTiers(){
    if(valContentTierCache) return Promise.resolve(valContentTierCache);
    if(valContentTierPromise) return valContentTierPromise;
    valContentTierPromise = fetch(VALORANT_API_BASE+'/contenttiers')
      .then(r=>r.json())
      .then(json=>{
        const map = {};
        ((json && json.data) || []).forEach(t=>{
          const dev = (t.devName||t.displayName||'');
          // substring match, highest tier last — same "don't trust the exact string" posture as
          // resolveTierRank() in valorant-lib.mjs
          const key = Object.keys(VAL_TIER_STD_PRICE).find(k=> dev.toLowerCase().includes(k.toLowerCase()));
          if(t.uuid && key) map[t.uuid] = key;
        });
        valContentTierCache = map;
        return map;
      })
      .catch(()=>{ valContentTierCache = {}; return valContentTierCache; });
    return valContentTierPromise;
  }
  ensureValContentTiers();

  function valTierColor(tierName){
    if(!tierName) return '#8B92A8';
    const t = tierName.toLowerCase();
    if(t.includes('iron')) return '#6B7280';
    if(t.includes('bronze')) return '#A9714B';
    if(t.includes('silver')) return '#9CA6AF';
    if(t.includes('gold')) return '#E8B94B';
    if(t.includes('platinum')) return '#2FB6B0';
    if(t.includes('diamond')) return '#B084F0';
    if(t.includes('ascendant')) return '#2FBE7A';
    if(t.includes('immortal')) return '#C33E6B';
    if(t.includes('radiant')) return '#E9DE8E';
    return '#6366F1';
  }
  function hexToRgba(hex, alpha){
    const h = hex.replace('#','');
    const r = parseInt(h.substring(0,2),16), g = parseInt(h.substring(2,4),16), b = parseInt(h.substring(4,6),16);
    return 'rgba('+r+','+g+','+b+','+alpha+')';
  }

  /* ---------- HenrikDev: one queue for every call ----------
     The key's allowance (30 a minute on a free one) is shared by the RR Tracker, the deathmatch
     history and every other open device, and HenrikDev counts its own background request to Riot as
     well as ours, so one call costs one to three. Calls therefore go out one at a time, the most
     wanted first, and the queue stops before the allowance runs out instead of after a 429.
     Lanes: 0 a click, 1 the RR Tracker's own checks, 2 deathmatch history. Never a bare fetch. */
  const VAL_HENRIK_SPARE = 3;
  const valHenrik = { queue:[], running:false, remaining:null, resetAt:0, waitUntil:0 };
  const valSleep = ms => new Promise(r=> setTimeout(r, Math.max(0, ms)));
  function valHenrikGet(path, lane){
    return new Promise(done=>{
      valHenrik.queue.push({ path, lane: lane || 0, done, tries: 0 });
      if(!valHenrik.running) valHenrikRun();
    });
  }
  async function valHenrikRun(){
    const q = valHenrik;
    q.running = true;
    while(q.queue.length){
      if(q.remaining !== null && q.remaining < VAL_HENRIK_SPARE && Date.now() < q.resetAt){
        q.waitUntil = q.resetAt + 300;
        paintValHenrikWait();
        await valSleep(q.waitUntil - Date.now());
        q.waitUntil = 0; q.remaining = null;
        paintValHenrikWait();
      }
      // chosen after the wait, so a click made during it goes first
      const job = q.queue.reduce((a, b)=> b.lane < a.lane ? b : a);
      q.queue.splice(q.queue.indexOf(job), 1);
      const res = await valHenrikFetch(job.path);
      if(res.status === 429 && ++job.tries < 4) q.queue.unshift(job); else job.done(res);
    }
    q.running = false;
  }
  async function valHenrikFetch(path){
    const headers = { 'Accept':'application/json' };
    if(state.valorant.apiKey) headers['Authorization'] = state.valorant.apiKey;
    let res;
    try{ res = await fetch(HENRIK_BASE + path, { headers, signal: AbortSignal.timeout(20000) }); }
    catch(e){ return { ok:false, status:0, json:null }; }
    // a missing header is null, and Number(null) is 0: read as "none left", or as "try again now"
    const num = h =>{ const v = res.headers.get(h); return v === null || v === '' || isNaN(v) ? null : Number(v); };
    const left = num('x-ratelimit-remaining'), reset = num('x-ratelimit-reset');
    if(left !== null) valHenrik.remaining = left;
    if(reset !== null) valHenrik.resetAt = Date.now() + reset * 1000;
    if(res.status === 429){
      valHenrik.remaining = 0;
      valHenrik.resetAt = Date.now() + (reset || 60) * 1000;
      return { ok:false, status:429, json:null };
    }
    return { ok:res.ok, status:res.status, json: await res.json().catch(()=>null) };
  }
  function valHenrikWaitText(){
    const left = Math.ceil((valHenrik.waitUntil - Date.now()) / 1000);
    return left > 0 ? 'HenrikDev limit reached, continuing in '+left+'s' : '';
  }
  function paintValHenrikWait(){
    paintValRr();
    if(valDm.busy) renderValDm();
  }

  /* ---------- RR Tracker: keeping ranks current ----------
     README, "RR Tracker updates". Two sources, and the second only ever adds to the first:
     - HenrikDev, from any device. It keeps an answer for five minutes, so asking again sooner
       spends the allowance on the same reply. One call says whether an account has played since;
       the history and the match itself are read only when it has.
     - the local helper on the PC you play on: who is in a match and its score (the Riot Client's
       own friends list, no request to Riot), and the new RR seconds after a ranked match ends.
     What is happening right now lives in valRr and is never saved. A check that found nothing new
     doesn't save either: every save re-uploads the whole shared row. */
  const VAL_RR_EVERY_MS = 5 * 60 * 1000 + 10000;
  const VAL_RR_HISTORY_CAP = 60;
  const VAL_RR_SETTLE_WAITS = [4000, 6000, 8000, 10000, 15000, 20000, 30000, 30000, 45000, 60000];
  const valRr = {
    loading: new Set(), err: new Map(), triedAt: new Map(), matchTries: new Map(),
    live: new Map(),     // account id -> that player's presence, from the helper
    settle: new Map(),   // account id -> a ranked match just ended, its RR isn't in yet
    fresh: new Set(),    // a new result arrived: its bar animates on the next draw, once
    client: false, helperNote: '', helperAt: 0, riotOffUntil: 0,
    timer: null, ticking: false, saveTimer: null, redraw: false,
  };

  const valRrMs = d => { const t = Date.parse(d); return isNaN(t) ? 0 : t; };
  // to the second: the two sources need not agree on the milliseconds of one match
  const valRrSec = d => Math.floor(valRrMs(d) / 1000);
  function valRrNewest(acc){ return (acc.history || [])[acc.history.length - 1] || null; }
  // is this result later than everything already held for the account?
  function valRrIsNews(acc, matchId, date){
    const last = valRrNewest(acc);
    if(!last) return true;
    return !(matchId && last.m === matchId) && valRrSec(date) > valRrSec(last.date);
  }
  // HenrikDev returns about twenty matches; older ones already held are kept, up to the cap
  function valRrMerge(acc, list){
    const same = (a, b)=> (a.m && a.m === b.m) || valRrSec(a.date) === valRrSec(b.date);
    const kept = (acc.history || []).filter(h=> !list.some(n=> same(n, h)));
    acc.history = kept.concat(list).sort((a,b)=> valRrMs(a.date) - valRrMs(b.date)).slice(-VAL_RR_HISTORY_CAP);
  }
  function valRrSaveSoon(){
    clearTimeout(valRr.saveTimer);
    valRr.saveTimer = setTimeout(save, 1500);   // one upload for a round of accounts, not one each
  }

  async function fetchValorantAccount(accId, lane){
    const acc = state.valorant.accounts.find(a=>a.id===accId);
    if(!acc || valRr.loading.has(accId)) return;
    valRr.loading.add(accId);
    valRr.triedAt.set(accId, Date.now());
    paintValRr();
    const before = JSON.stringify([acc.name, acc.tag, acc.puuid, acc.current, acc.history, acc.lastMatch]);
    const hadErr = valRr.err.has(accId);
    try{
      // the player id outlives a Riot ID change and saves HenrikDev looking the name up
      const at = kind => '/'+(kind === 'mmr' ? 'v3' : 'v2')+(acc.puuid ? '/by-puuid' : '')+'/'+kind+'/'+acc.region+'/'+acc.platform+'/'
        + (acc.puuid || encodeURIComponent(acc.name)+'/'+encodeURIComponent(acc.tag));
      const res = await valHenrikGet(at('mmr'), lane);
      const d = res.json && res.json.data;
      if(!res.ok || !d || !d.current){
        const said = res.json && res.json.errors && res.json.errors[0] && res.json.errors[0].message;
        throw new Error(res.status === 429 ? 'HenrikDev is over its limit. It will be tried again shortly.'
          : said || (res.status ? 'Could not fetch rank (HTTP '+res.status+'). Check the Riot ID, region, and API key.'
          : 'Could not reach HenrikDev.'));
      }
      const who = d.account || {};
      if(who.puuid) acc.puuid = who.puuid;
      if(who.name && who.tag){ acc.name = who.name; acc.tag = who.tag; }

      const latest = d.latest_update || {};
      const last = valRrNewest(acc);
      // the PC may already have read a match HenrikDev's kept answer doesn't know about yet
      const behind = last && valRrMs(latest.date) && latest.match_id !== last.m && valRrSec(latest.date) < valRrSec(last.date);
      if(!behind){
        const tier = d.current.tier || {};
        acc.current = {
          tierName: tier.name || 'Unranked',
          tierId: typeof tier.id === 'number' ? tier.id : null,
          rr: typeof d.current.rr === 'number' ? d.current.rr : 0,
          lastChange: d.current.last_change || 0,
          elo: d.current.elo || 0,
          peakTierName: (d.peak && d.peak.tier) ? d.peak.tier.name : ''
        };
        const news = valRrMs(latest.date) ? valRrIsNews(acc, latest.match_id, latest.date) : !last;
        if(news){
          const h = await valHenrikGet(at('mmr-history'), lane);
          const list = h.ok && h.json && h.json.data && h.json.data.history;
          if(Array.isArray(list)){
            valRrMerge(acc, list.filter(x=> valRrMs(x.date)).map(x=> ({
              date: x.date, m: x.match_id || '', tier: x.tier ? x.tier.name : '',
              tierId: (x.tier && typeof x.tier.id === 'number') ? x.tier.id : null, rr: x.rr, lastChange: x.last_change
            })));
            if(last && acc.history.length) valRr.fresh.add(accId);
          }
        }
        else if(last && !last.m && valRrSec(latest.date) === valRrSec(last.date)) last.m = latest.match_id;  // saved before ids were kept
        if(latest.match_id && valRrMs(latest.date)) await valRrReadMatch(acc, latest.match_id, lane);
      }
      acc.lastFetched = Date.now();
      valRr.err.delete(accId);
    }catch(e){
      valRr.err.set(accId, (e && e.message) || 'Failed to fetch. Check your Riot ID, region, and API key.');
    }
    valRr.loading.delete(accId);
    const changed = before !== JSON.stringify([acc.name, acc.tag, acc.puuid, acc.current, acc.history, acc.lastMatch]);
    if(changed) valRrSaveSoon();
    if(changed || hadErr || valRr.err.has(accId)) renderValRrSoon();
    paintValRr();
  }

  // The score, K/D/A and agent of the newest ranked match: read once per match, tried twice.
  async function valRrReadMatch(acc, matchId, lane){
    if(!matchId || (acc.lastMatch && acc.lastMatch.id === matchId)) return;
    const key = acc.id+'|'+matchId, tries = valRr.matchTries.get(key) || 0;
    if(tries >= 2) return;
    valRr.matchTries.set(key, tries + 1);
    const res = await valHenrikGet('/v4/match/'+acc.region+'/'+encodeURIComponent(matchId), lane);
    const m = res.ok && res.json && res.json.data;
    const low = s => String(s || '').toLowerCase();
    const me = m && (m.players || []).find(p=> acc.puuid ? p.puuid === acc.puuid : (low(p.name) === low(acc.name) && low(p.tag) === low(acc.tag)));
    if(!me) return;
    const team = (m.teams || []).find(t=> t.team_id === me.team_id);
    const rounds = (team && team.rounds) || {}, st = me.stats || {}, meta = m.metadata || {};
    acc.lastMatch = {
      id: matchId, map: (meta.map && meta.map.name) || '', agent: (me.agent && me.agent.name) || '',
      w: rounds.won || 0, l: rounds.lost || 0, k: st.kills || 0, d: st.deaths || 0, a: st.assists || 0
    };
    if(acc.lastMatch.agent) acc.lastAgent = acc.lastMatch.agent;
    ensureValAgentIcons();
  }

  /* ---- the local helper ---- */
  function valRrHelperReady(){
    return !valLiveUnavailable() && valLocalStatus.connected && !!state.valorant.localServerToken;
  }
  async function valRrHelper(route, body){
    const res = await fetch(valLocalUrl()+route, {
      method:'POST', headers:{ 'Content-Type':'application/json' }, signal: AbortSignal.timeout(20000),
      body: JSON.stringify(Object.assign({ token: state.valorant.localServerToken }, body))
    });
    return { status: res.status, json: await res.json().catch(()=>null) };
  }
  async function valRrReadPresence(){
    if(!valRrHelperReady()){ valRr.client = false; valRr.helperNote = ''; valRr.live.clear(); return; }
    if(Date.now() < valRr.helperAt) return;
    let r;
    try{ r = await valRrHelper('/val-presence'); }catch(e){ return; }
    if(!r.json || !r.json.ok){
      valRr.client = false; valRr.live.clear();
      valRr.helperAt = Date.now() + 60000;
      valRr.helperNote = r.status === 404 ? 'Restart the local helper to see live matches'
        : r.status === 401 ? 'The local helper rejected its token, see Settings' : '';
      return;
    }
    valRr.client = !!r.json.client; valRr.helperNote = '';
    const now = new Map(), low = s => String(s || '').toLowerCase();
    (r.json.players || []).forEach(p=>{
      const acc = state.valorant.accounts.find(a=> a.puuid ? a.puuid === p.puuid : (low(a.name) === low(p.name) && low(a.tag) === low(p.tag)));
      if(acc) now.set(acc.id, p);
    });
    // out of a ranked match: its RR is worth asking for until it shows up
    valRr.live.forEach((was, id)=>{
      const p = now.get(id);
      if(was.phase === 'ingame' && was.queue === 'competitive' && !(p && p.phase === 'ingame'))
        valRr.settle.set(id, { puuid: was.puuid, tries: 0, at: Date.now() + VAL_RR_SETTLE_WAITS[0] });
    });
    valRr.live = now;
    if([...now.values()].some(p=> p.map)) ensureValMapDb().then(paintValRr);
  }
  async function valRrSettleDue(){
    for(const [id, s] of [...valRr.settle]){
      const acc = state.valorant.accounts.find(a=> a.id === id);
      // giving up is fine: the ordinary check picks the match up a few minutes later
      if(!acc || !valRrHelperReady() || Date.now() < valRr.riotOffUntil || s.tries >= VAL_RR_SETTLE_WAITS.length){ valRr.settle.delete(id); continue; }
      if(Date.now() < s.at) continue;
      s.tries++;
      s.at = Date.now() + (VAL_RR_SETTLE_WAITS[s.tries] || 0);
      let r;
      try{ r = await valRrHelper('/val-rr', { puuid: acc.puuid || s.puuid, region: acc.region }); }catch(e){ continue; }
      const j = r.json || {};
      if(!j.ok){
        if(j.code === 'no_session' || j.code === 'auth_failed' || r.status !== 200) valRr.riotOffUntil = Date.now() + 10 * 60 * 1000;
        continue;
      }
      if(await valRrApplyRiot(acc, j.matches || [])) valRr.settle.delete(id);
    }
  }
  function valRrTierName(id){
    const t = valTierInfo(id);
    return t && t.name ? t.name.toLowerCase().replace(/\b[a-z]/g, c=> c.toUpperCase()) : 'Tier '+id;
  }
  // true once the match that just ended is in
  async function valRrApplyRiot(acc, matches){
    const list = matches.slice().sort((a,b)=> a.at - b.at);
    const newest = list[list.length - 1];
    if(!newest || !valRrIsNews(acc, newest.id, new Date(newest.at).toISOString())) return false;
    await ensureValTierIcons();
    const had = !!valRrNewest(acc);
    valRrMerge(acc, list.map(m=> ({
      date: new Date(m.at).toISOString(), m: m.id, tier: valRrTierName(m.tier), tierId: m.tier, rr: m.rr, lastChange: m.change
    })));
    acc.current = {
      tierName: valRrTierName(newest.tier), tierId: newest.tier, rr: newest.rr, lastChange: newest.change,
      // HenrikDev's own scale: 100 a division, and one shared ladder from Immortal up
      elo: newest.tier >= 24 ? 2100 + newest.rr : Math.max(0, (newest.tier - 3) * 100 + newest.rr),
      peakTierName: (acc.current && acc.current.peakTierName) || ''
    };
    acc.lastFetched = Date.now();
    valRr.triedAt.set(acc.id, Date.now());
    if(had) valRr.fresh.add(acc.id);
    valRrSaveSoon();
    renderValRrSoon();
    if(state.valorant.apiKey) valRrReadMatch(acc, newest.id, 1).then(()=>{ valRrSaveSoon(); renderValRrSoon(); });
    return true;
  }

  /* ---- the loop: runs only while the tracker is on screen ---- */
  function valRrVisible(){
    const pane = el('valSubtabRR');
    return !document.hidden && !!pane && pane.offsetParent !== null;
  }
  function valRrShouldRun(){
    return state.valorant.rrAuto !== false && appCanWrite() && state.valorant.accounts.length > 0
      && valRrVisible() && (!!state.valorant.apiKey || valRrHelperReady());
  }
  function valRrCheckDue(){
    if(!state.valorant.apiKey) return;
    const seen = a => Math.max(a.lastFetched || 0, valRr.triedAt.get(a.id) || 0);
    state.valorant.accounts.filter(a=>{
      const p = valRr.live.get(a.id);
      // nothing about a rank moves during a match
      return Date.now() - seen(a) > ((p && p.phase === 'ingame') ? 6 : 1) * VAL_RR_EVERY_MS;
    }).sort((a,b)=> valLastMatchTime(b) - valLastMatchTime(a)).forEach(a=> fetchValorantAccount(a.id, 1));
  }
  async function valRrTick(){
    valRr.timer = null; valRr.ticking = true;
    try{
      await valRrReadPresence();
      await valRrSettleDue();
      valRrCheckDue();
      if(valRr.redraw) renderValRrSoon();
    }catch(e){ console.error('RR tracker check failed', e); }
    valRr.ticking = false;
    paintValRr();
    if(valRrShouldRun()) valRr.timer = setTimeout(valRrTick, valRr.client ? 5000 : 15000);
  }
  function syncValRrLoop(){
    if(valRr.ticking) return;
    if(!valRrShouldRun()){ clearTimeout(valRr.timer); valRr.timer = null; return; }
    if(!valRr.timer) valRrTick();
  }
  document.addEventListener('visibilitychange', syncValRrLoop);

  /* ---- drawing ---- */
  // A result can land while someone is typing a subgroup or dragging a card: that redraw waits.
  function renderValRrSoon(){
    if(!valRrVisible()) return;   // opening the pane draws it
    const a = document.activeElement;
    valRr.redraw = !!draggedValAccId || !!(a && a.classList.contains('val-group-input'));
    if(!valRr.redraw) renderValRr();
  }
  function valRrNowText(p){
    if(!p || p.phase === 'menus') return '';
    if(p.phase === 'pregame') return 'Agent select';
    const m = p.map && valMapCache ? valMapCache[p.map.toLowerCase()] : null;
    return 'In game ' + p.ally + '–' + p.enemy + (m && m.name ? ' · ' + m.name : '');
  }
  // What changes every few seconds is written in place, so the cards aren't rebuilt for it.
  function paintValRr(){
    if(!valRrVisible()) return;
    document.querySelectorAll('#valAccountList .val-account-card').forEach(card=>{
      const acc = state.valorant.accounts.find(a=> a.id === card.dataset.accId);
      if(!acc) return;
      card.querySelector('[data-refresh]').classList.toggle('spinning', valRr.loading.has(acc.id));
      const now = card.querySelector('.val-now');
      const text = valRrNowText(valRr.live.get(acc.id)) || (valRr.settle.has(acc.id) ? 'Match over, getting RR' : '');
      now.hidden = !text; now.textContent = text;
      const upd = card.querySelector('.val-updated');
      if(upd) upd.textContent = acc.lastFetched ? 'updated '+valTimeAgo(acc.lastFetched) : '';
    });
    const n = valRr.loading.size;
    el('valRrStatus').textContent = (n && valHenrikWaitText())
      || (n ? 'Checking '+n+' account'+(n === 1 ? '' : 's')+'…'
      : state.valorant.rrAuto === false || !appCanWrite() ? ''
      : valRr.client ? 'Live from your PC'
      : valRr.helperNote || (state.valorant.apiKey ? 'Checks every 5 minutes' : ''));
  }

  // Higher tierId = higher rank (per valorant-api competitivetiers ordering). Accounts with no
  // fetched rank yet sort to the bottom regardless of sort mode.
  function valRankSortValue(acc){
    if(!acc.current) return -1;
    const tierId = typeof acc.current.tierId === 'number' ? acc.current.tierId : 0;
    return tierId * 1000 + (acc.current.rr||0);
  }
  // "Recent activity": the account's last fetched match changed RR — up or down — so the card
  // gets a colored accent to draw the eye without the user having to open every account.
  function valRecentActivityClass(acc){
    if(!acc.current || !acc.current.lastChange) return '';
    return acc.current.lastChange > 0 ? 'val-recent-up' : 'val-recent-down';
  }
  // Timestamp of the account's most recent competitive match, taken from its RR history (not
  // from when the app last refreshed the data) — so "played July 24" always outranks "played
  // July 23," regardless of which one was refreshed more recently in the app.
  function valLastMatchTime(acc){
    const hist = acc.history || [];
    if(!hist.length) return 0;
    const last = hist[hist.length-1]; // history is stored sorted ascending by date
    const t = last && last.date ? new Date(last.date).getTime() : 0;
    return isNaN(t) ? 0 : t;
  }
  // human-readable "how long ago" for a timestamp, e.g. "30 mins ago", "2 hrs ago", "1 day ago"
  function valTimeAgo(ts){
    if(!ts) return '';
    const diff = Date.now() - ts;
    if(diff < 60000) return 'just now';
    const mins = Math.floor(diff/60000);
    if(mins < 60) return mins+' min'+(mins===1?'':'s')+' ago';
    const hrs = Math.floor(mins/60);
    if(hrs < 24) return hrs+' hr'+(hrs===1?'':'s')+' ago';
    const days = Math.floor(hrs/24);
    if(days < 30) return days+' day'+(days===1?'':'s')+' ago';
    const months = Math.floor(days/30);
    if(months < 12) return months+' month'+(months===1?'':'s')+' ago';
    const years = Math.floor(months/12);
    return years+' year'+(years===1?'':'s')+' ago';
  }
  function sortedValorantAccounts(){
    const accounts = state.valorant.accounts.slice();
    if(state.valorant.sortMode === 'rank'){
      accounts.sort((a,b)=> valRankSortValue(b) - valRankSortValue(a));
    } else if(state.valorant.sortMode === 'name'){
      accounts.sort((a,b)=> a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    } else if(state.valorant.sortMode === 'recent'){
      // whoever played their last match most recently (e.g. Jul 24) shows before someone whose
      // last match was earlier (e.g. Jul 23); accounts with no match history sink to the bottom
      accounts.sort((a,b)=> valLastMatchTime(b) - valLastMatchTime(a));
    }
    return accounts;
  }

  // subgroup collapse state — session-only, like the checklist subgroup headers
  const valGroupCollapsed = {};

  /* drag-to-reorder valorant accounts — only active while sort mode is "manual" */
  let draggedValAccId = null;
  const valAccountListEl = el('valAccountList');
  valAccountListEl.addEventListener('dragstart', e=>{
    const handle = e.target.closest('.val-drag-handle');
    if(!handle || state.valorant.sortMode !== 'manual') return;
    const card = handle.closest('.val-account-card');
    draggedValAccId = card ? card.dataset.accId : null;
    e.dataTransfer.effectAllowed = 'move';
  });
  valAccountListEl.addEventListener('dragover', e=>{
    if(!draggedValAccId) return;
    e.preventDefault();
    const overCard = e.target.closest('.val-account-card');
    valAccountListEl.querySelectorAll('.val-account-card.drag-over').forEach(c=>c.classList.remove('drag-over'));
    if(overCard && overCard.dataset.accId !== draggedValAccId) overCard.classList.add('drag-over');
  });
  valAccountListEl.addEventListener('drop', e=>{
    if(!draggedValAccId) return;
    e.preventDefault();
    valAccountListEl.querySelectorAll('.val-account-card.drag-over').forEach(c=>c.classList.remove('drag-over'));
    const overCard = e.target.closest('.val-account-card');
    const toId = overCard ? overCard.dataset.accId : null;
    const fromId = draggedValAccId; draggedValAccId = null;
    if(!toId || toId === fromId) return;
    const fromIdx = state.valorant.accounts.findIndex(x=>x.id===fromId);
    const toIdx = state.valorant.accounts.findIndex(x=>x.id===toId);
    if(fromIdx<0 || toIdx<0) return;
    const [moved] = state.valorant.accounts.splice(fromIdx,1);
    state.valorant.accounts.splice(toIdx,0,moved);
    save(); renderValorant();
  });
  valAccountListEl.addEventListener('dragend', ()=>{ draggedValAccId = null; valAccountListEl.querySelectorAll('.val-account-card.drag-over').forEach(c=>c.classList.remove('drag-over')); });

  el('valSortMode').addEventListener('change', e=>{
    state.valorant.sortMode = e.target.value;
    save(); renderValorant();
  });
  el('valRefreshAllBtn').addEventListener('click', ()=>{
    // one read moments ago would only get HenrikDev's kept answer again
    state.valorant.accounts.forEach(acc=>{
      if(valRr.err.has(acc.id) || Date.now() - (acc.lastFetched || 0) > 60000) fetchValorantAccount(acc.id, 0);
    });
    paintValRr();
  });
  el('valRrAuto').addEventListener('change', e=>{
    state.valorant.rrAuto = e.target.checked;
    if(!e.target.checked){ valRr.live.clear(); valRr.settle.clear(); valRr.client = false; }
    save(); syncValRrLoop(); paintValRr();
  });

  /* ---- Shop Tracker / RR Tracker / Live Match sub-tabs: the Valorant view got crowded once the
     store + wishlist card was added alongside rank tracking, so they're split into switchable
     panels instead of one long scroll. Ordered by how often they're opened, not by urgency — the
     store is the daily reason to come here (and the pane the tab now always lands on, see
     showGameSubTab() in tft.js), while Live Match only has anything to show during a match. ---- */
  const VAL_SUBTABS = ['shop','rr','live','dm','vod'];
  function renderValSubtabs(){
    const active = VAL_SUBTABS.includes(state.valorant.activeSubtab) ? state.valorant.activeSubtab : 'shop';
    VAL_SUBTABS.forEach(key=>{
      const id = key === 'rr' ? 'RR' : (key.charAt(0).toUpperCase() + key.slice(1));
      el('valSubtabBtn'+id).classList.toggle('active', active === key);
      el('valSubtab'+id).style.display = active === key ? 'block' : 'none';
    });
  }
  el('valSubtabToggle').addEventListener('click', e=>{
    const btn = e.target.closest('[data-subtab]');
    if(!btn) return;
    state.valorant.activeSubtab = btn.dataset.subtab;
    save();
    // asking for the Live Match panel is asking to look at it, so let it re-centre on the way in
    // (centreValLiveCard() is otherwise once-per-lobby — see the comment on valLiveCentredFor)
    if(state.valorant.activeSubtab === 'live') valLiveCentredFor = '';
    // renderValorant() rather than renderValSubtabs() + renderValLive(): panels are now built
    // lazily, so revealing one is the moment it has to be brought up to date. It still ends in
    // syncValLivePolling() whichever panel won, so the live poll starts and stops as before.
    renderValorant();
  });
  renderValSubtabs();

  /* ---- daily store: written by scripts/valorant-check-store.mjs, run locally on the app
     owner's machine (see README.md — Riot's bot detection blocks this reauth flow from cloud
     infrastructure) into state.valorant.dailyStores, keyed by the label chosen when running
     scripts/valorant-login.mjs (e.g. "main", "smurf") — this client only ever reads/displays it,
     never fetches or authenticates to Riot itself. One or more accounts render as separate
     labeled sections so multiple Riot accounts' stores can be checked at a glance. ---- */
  /* ---- wishlist: gun/skin names the user wants a heads-up about when they rotate into the
     daily store — one list per tracked account label (state.valorant.wishlist[label]), so a skin
     wishlisted on one account doesn't tick for another. Matching is a simple case-insensitive
     substring check in either direction, so a wishlist entry of "Vandal" matches a store item
     named "Reaver Vandal", and a full skin name pasted in ("Reaver Vandal") still matches itself
     exactly. The account switcher above the store (same selectedStoreLabel used to filter which
     account's store shows) also picks which account's wishlist is being viewed/edited here. ---- */
  function valWishlistMatchesForItem(itemName, label){
    if(!itemName || !label) return [];
    const lower = itemName.toLowerCase();
    return (state.valorant.wishlist[label]||[]).filter(w=>{
      const wl = (w.name||'').toLowerCase().trim();
      return wl && (lower.includes(wl) || wl.includes(lower));
    });
  }
  // Every featured bundle in one store check. Riot features one most weeks and two often enough
  // that reading a single `bundle` key quietly dropped the second one from every panel that reads
  // the store — the banner, the wishlist match, the learned prices. `bundles` is what a store check
  // writes now; `bundle` is what every record written before it carries, and both have to render.
  function valStoreBundles(ds){
    if(!ds) return [];
    const list = (ds.bundles||[]).filter(b=>b && b.name);
    if(list.length) return list;
    return (ds.bundle && ds.bundle.name) ? [ds.bundle] : [];
  }
  // One bundle item's two prices, resolved identically everywhere they're read (the contents list
  // and the owned-skin breakdown under it). `isPromo` is Riot's own flag for the things a bundle
  // throws in for nothing; a zero discountPrice is never *inferred* to mean free, since a store
  // checked before that flag existed reports 0 for "not recorded" as well.
  function valBundleItemPrice(it){
    const base = parseInt(it.price,10) || 0;
    const disc = parseInt(it.discountPrice,10) || 0;
    const free = !!it.isPromo;
    return { free, price: free ? 0 : (disc || base), was: free ? base : ((disc && base > disc) ? base : 0) };
  }

  // Everything one account has for sale right now, flattened across all four panels and tagged
  // with which one it came from. The wishlist is matched against all of it — a skin you're waiting
  // for arrives in the featured bundle or the night market just as often as in the four daily
  // offers, and matching only `items` (which is all this used to do) stayed silent through both.
  // Mirrors collectOfferedItems() in scripts/valorant-lib.mjs, which does the same for the push.
  function valOfferedItems(ds){
    if(!ds) return [];
    return [].concat(
      (ds.items||[]).map(it=>({ name:it.name, source:'daily' })),
      ((ds.nightMarket && ds.nightMarket.offers)||[]).map(it=>({ name:it.name, source:'night' })),
      valStoreBundles(ds).flatMap(b=>(b.items||[]).map(it=>({ name:it.name, source:'bundle' }))),
      (ds.accessories||[]).map(it=>({ name:it.name, source:'accessory' })),
    );
  }
  /* ---- what a wishlist entry would cost ---------------------------------------------------
     Two sources, in this order:
       1. the store itself, when the item is on sale for this account right now — an exact number,
          and the discounted one where a discount applies (night market, bundle);
       2. the skin's content tier, which is what Riot prices by. An estimate, and flagged as one
          everywhere it surfaces.
     A free-text entry like "Vandal" names a gun rather than a skin and resolves to neither, so it
     counts as unpriced rather than being guessed at. Accessories are deliberately not a source:
     they're Kingdom Credits, and adding them to a VP total would produce a number in no currency
     at all. ---- */
  // what each price cell's tooltip says about where its number came from
  const VAL_PRICE_SOURCE_HINT = {
    manual: 'Price you entered — clear the field to go back to the automatic one',
    store:  'Price in this account\'s store right now',
    seen:   'Real price, from a past store check',
    tier:   'Estimated from the skin\'s tier — type the real price to correct it',
    melee:  'Melee skins can\'t be estimated (Riot tags them all one tier, from 1,750 to 5,950 VP) — type the real price',
    '':     'No price known — type it in to include this in the total',
  };
  function valOfferedPricedItems(ds){
    if(!ds) return [];
    const vpOf = it => parseInt(it.discountPrice,10) || parseInt(it.price,10) || 0;
    return [].concat(
      (ds.items||[]).map(it=>({ name: it.name, vp: parseInt(it.price,10)||0 })),
      ((ds.nightMarket && ds.nightMarket.offers)||[]).map(it=>({ name: it.name, vp: vpOf(it) })),
      valStoreBundles(ds).flatMap(b=>(b.items||[]).map(it=>({ name: it.name, vp: vpOf(it) }))),
    ).filter(x=>x.vp > 0);
  }
  /* Prices actually seen. Every store check reports real VP prices for whatever was on sale, and
     those numbers are worth keeping long after that rotation ends: a skin seen once is priced
     exactly, forever, with no API that publishes prices and no estimate involved. This is the only
     way melee ever gets a real price without typing one in. Recorded from the *undiscounted*
     figure — a night-market or bundle discount is a property of that offer, not of the skin. */
  function valLearnStorePrices(){
    const seen = state.valorant.skinPrices || (state.valorant.skinPrices = {});
    let changed = false;
    const put = (name, vp) => {
      const k = (name||'').trim().toLowerCase();
      if(!k || !vp || seen[k] === vp) return;
      seen[k] = vp; changed = true;
    };
    Object.values(state.valorant.dailyStores || {}).forEach(ds=>{
      if(!ds) return;
      (ds.items||[]).forEach(it=> put(it.name, parseInt(it.price,10)||0));
      ((ds.nightMarket && ds.nightMarket.offers)||[]).forEach(it=> put(it.name, parseInt(it.price,10)||0));
      valStoreBundles(ds).forEach(b=> (b.items||[]).forEach(it=> put(it.name, parseInt(it.price,10)||0)));
    });
    if(changed) save(); // only when something new was actually learned — this runs on every render
  }

  // Exact name match here, not the loose substring match the wishlist uses for *alerting*: "is
  // some Vandal skin in my store" is a useful notification and a useless price.
  function valSkinStdPrice(skinUuid, name){
    if(!valSkinDbCache || !valContentTierCache) return 0;
    if(valIsMeleeSkin(skinUuid, name)) return 0; // see ensureValMeleeSkins() — tier says nothing here
    let rec = skinUuid ? valSkinDbCache.find(s=>s.uuid === skinUuid) : null;
    if(!rec && name){
      const n = name.trim().toLowerCase();
      rec = valSkinDbCache.find(s=>(s.name||'').toLowerCase() === n);
    }
    return rec ? (VAL_TIER_STD_PRICE[valContentTierCache[rec.tier]] || 0) : 0;
  }
  // Sources in falling order of authority: what you typed, what it costs right now, what it cost
  // when it was last seen, what its tier implies. Only the last one is a guess.
  function valWishlistItemPrice(w, label){
    const nm = (w.name||'').trim().toLowerCase();
    if(!nm) return { vp:0, source:'' };
    const manual = parseInt(w.price,10)||0;
    if(manual) return { vp: manual, source:'manual' };
    const live = valOfferedPricedItems((state.valorant.dailyStores||{})[label]).find(x=>(x.name||'').toLowerCase() === nm);
    if(live) return { vp: live.vp, source:'store' };
    const seen = parseInt((state.valorant.skinPrices||{})[nm],10)||0;
    if(seen) return { vp: seen, source:'seen' };
    const est = valSkinStdPrice(w.skinUuid, w.name);
    if(est) return { vp: est, source:'tier' };
    return { vp:0, source: valIsMeleeSkin(w.skinUuid, w.name) ? 'melee' : '' };
  }

  // every {wishlist item, offer} pairing currently sitting in any tracked account's store —
  // drives both the red nav tick and the "matched" styling on wishlist chips
  function valCurrentWishlistMatches(){
    const stores = state.valorant.dailyStores || {};
    const matches = [];
    Object.keys(stores).forEach(label=>{
      valOfferedItems(stores[label]).forEach(it=>{
        valWishlistMatchesForItem(it.name, label).forEach(w=>{
          matches.push({ wishlistId: w.id, itemName: it.name, label, source: it.source });
        });
      });
    });
    return matches;
  }
  // accounts whose last store check failed because the saved Riot session went stale — their store
  // is unknown rather than empty, so "no wishlist hits" would be misleading without a separate tick
  function valExpiredSessionLabels(){
    const stores = state.valorant.dailyStores || {};
    return Object.keys(stores).filter(label=>{
      const err = stores[label] && stores[label].error;
      // "incomplete" is the pre-clid saved session: not expired, but fixed the same way
      return !!err && /expired|incomplete/i.test(err);
    });
  }
  function updateValWishlistBadge(){
    // the per-account ★ on the switcher chips is the same signal, so it refreshes here too
    renderValAcctSwitcher();
    // one wishlist entry can match two store items, so count wishlisted skins, not pairings
    const matches = valCurrentWishlistMatches();
    const hits = new Set(matches.map(m=>m.label+'::'+m.wishlistId)).size;
    const badge = el('valWishlistBadge');
    if(badge){
      badge.style.display = hits ? 'inline-flex' : 'none';
      badge.textContent = hits ? String(hits) : '';
      badge.title = hits===1 ? 'A wishlisted skin is in today\'s store'
                             : hits+' wishlisted skins are in today\'s store';
    }
    const stale = valExpiredSessionLabels();
    const warn = el('valStoreStaleBadge');
    if(warn){
      warn.style.display = stale.length ? 'inline-flex' : 'none';
      warn.title = 'Session expired — couldn\'t check today\'s store for: '+stale.join(', ');
    }
    // glow the nav shield too — the badge is tiny and shrinks into the icon in the collapsed nav
    const navItem = document.querySelector('.nav-item[data-tab="games"]');
    if(navItem) navItem.classList.toggle('wish-glow', hits>0);
    // and the icon that opens the wishlist modal: with the list no longer sitting open beside the
    // store, this is the only place a hit shows while you're actually looking at the store. The
    // icon has no visible label, so the same sentence has to be its accessible name, not just a
    // hover tooltip — title alone leaves a screen reader with a bare star.
    const openBtn = el('valWishlistOpenBtn');
    if(openBtn){
      openBtn.classList.toggle('has-hit', hits>0);
      const txt = hits ? (hits===1 ? 'Wishlist — a wishlisted skin is in today\'s store'
                                   : 'Wishlist — '+hits+' wishlisted skins are in today\'s store')
                       : 'Wishlist — skins to watch for in the daily store';
      openBtn.title = txt;
      openBtn.setAttribute('aria-label', txt);
    }
  }

  /* Every wishlist edit has to redraw the *store*, not just the list: the red tile border, the ★
     badge on a tile and the "account with a match sorts first" ordering are all derived from the
     wishlist at render time, so a list that changed while the store kept its old HTML leaves a
     removed entry still flagged in today's offers (and a newly added one unflagged until something
     unrelated triggers a redraw). Both mutation sites go through here so neither can forget. */
  function commitValWishlistChange(){
    save();
    renderValWishlist();
    renderValorantStore();
  }

  function renderValWishlist(){
    const listEl = el('valWishlistList');
    if(!listEl) return;
    const label = state.valorant.selectedStoreLabel;
    const bodyEl = el('valWishlistBody');
    const noAccEl = el('valWishlistNoAccount');
    if(!label){
      // "All accounts" is selected in the switcher above — wishlists are per-account, so there's
      // no single list to show or add to until one specific account is picked
      bodyEl.style.display = 'none';
      if(noAccEl) noAccEl.style.display = 'block';
      el('valWishlistCount').textContent = '';
      updateValWishlistBadge();
      return;
    }
    if(noAccEl) noAccEl.style.display = 'none';
    const wishlist = state.valorant.wishlist[label] || (state.valorant.wishlist[label] = []);
    bodyEl.style.display = 'block';
    // the count rides as a badge on the icon that opens the modal, so the list's size is readable
    // without opening it — bare number, the pill is the parenthesis
    el('valWishlistCount').textContent = wishlist.length ? String(wishlist.length) : '';
    el('valWishlistEmpty').style.display = wishlist.length ? 'none' : 'block';
    const matches = valCurrentWishlistMatches();
    // fixed-size rows (not variable-width pills) so a long skin name doesn't blow up its own
    // chip while a short one sits tiny next to it — name truncates with an ellipsis instead
    valLearnStorePrices();
    const prices = wishlist.map(w=>valWishlistItemPrice(w, label));
    listEl.innerHTML = wishlist.map((w,i)=>{
      const hit = matches.find(m=>m.wishlistId===w.id);
      const p = prices[i];
      // The price cell is an input, always: every source below "you typed it" can be wrong or
      // missing, and the fix has to be one click away rather than a settings trip. What's resolved
      // automatically shows as the placeholder; typing over it pins that number for good.
      const auto = p.source === 'manual' ? 0 : p.vp;
      const hint = VAL_PRICE_SOURCE_HINT[p.source] || VAL_PRICE_SOURCE_HINT[''];
      const priceHtml = '<input type="number" class="val-wishlist-row-price'+(p.source==='tier'?' is-est':'')+'"'
        + ' min="0" step="25" inputmode="numeric" data-wish-price="'+w.id+'"'
        + ' aria-label="VP price for '+escapeHtml(w.name)+'" title="'+escapeHtml(hint)+'"'
        + ' placeholder="'+(auto ? (p.source==='tier'?'~':'')+auto.toLocaleString() : '—')+'"'
        + (p.source === 'manual' ? ' value="'+p.vp+'"' : '') + '>';
      return '<div class="val-wishlist-row'+(hit?' matched':'')+'" data-wish-id="'+w.id+'">'
        + (w.imageUrl ? '<img class="val-wishlist-row-img" alt="" data-img-src="'+escapeHtml(w.imageUrl)+'">' : '<span class="val-wishlist-row-img"></span>')
        + '<span class="val-wishlist-row-name" data-tile-title="'+escapeHtml(w.name)+'">'+escapeHtml(w.name)+'</span>'
        + priceHtml
        + (hit ? '<span class="val-wishlist-row-hit" title="In today\'s store"><span aria-hidden="true">✓</span></span>' : '')
        + '<button type="button" class="val-icon-btn" data-wish-del="'+w.id+'" data-tile-title="Remove '+escapeHtml(w.name)+' from wishlist"><span aria-hidden="true">✕</span></button>'
        + '</div>';
    }).join('');
    applyValTileTitles(listEl);
    // committed on change (not on every keystroke): re-rendering mid-type would take the caret,
    // and the total is only meaningful once a whole number has been entered
    listEl.querySelectorAll('[data-wish-price]').forEach(inp=>{
      inp.addEventListener('change', ()=>{
        const entry = (state.valorant.wishlist[label]||[]).find(x=>x.id === inp.dataset.wishPrice);
        if(!entry) return;
        const v = Math.max(0, parseInt(inp.value,10)||0);
        if(v) entry.price = v; else delete entry.price; // cleared -> back to the automatic price
        save(); renderValWishlist();
      });
    });
    renderValWishlistTotal(wishlist, prices, label);
    listEl.querySelectorAll('[data-img-src]').forEach(img=>{ img.src = img.dataset.imgSrc; });
    listEl.querySelectorAll('[data-wish-del]').forEach(btn=>{
      btn.addEventListener('click', ()=>{
        state.valorant.wishlist[label] = (state.valorant.wishlist[label]||[]).filter(w=>w.id!==btn.dataset.wishDel);
        commitValWishlistChange();
      });
    });
    updateValWishlistBadge();
  }

  /* What the whole list would cost, and what it'd take to afford it — the same top-up planner the
     item preview uses, pointed at the sum instead of one price. The counts above it are the point
     as much as the total is: a wishlist half-full of free-text entries ("Vandal") produces a
     number that's missing items, and a total that doesn't say so is worse than no total. */
  function renderValWishlistTotal(wishlist, prices, label){
    const wrap = el('valWishlistTotal'); if(!wrap) return;
    if(!wishlist.length){ wrap.innerHTML = ''; wrap.style.display = 'none'; return; }
    wrap.style.display = 'block';
    const totalVp = prices.reduce((s,p)=>s + p.vp, 0);
    const estimated = prices.filter(p=>p.source === 'tier').length;
    const melee = prices.filter(p=>p.source === 'melee').length;
    const unpriced = prices.filter(p=>!p.vp && p.source !== 'melee').length;
    if(!totalVp){
      wrap.innerHTML = '<div class="val-vp-calc-note">No prices known for these entries yet. Type one into any row to count it, or wait until the item turns up in a store check — real prices are remembered from then on.</div>';
      return;
    }
    const notes = [];
    if(estimated) notes.push(estimated+' price'+(estimated===1?'':'s')+' estimated from tier');
    // melee is called out separately from "no specific skin": one is unknowable from the API and
    // fixed by typing a number, the other means the entry doesn't name a single skin at all
    if(melee) notes.push(melee+' melee skin'+(melee===1?'':'s')+' need a price typed in');
    if(unpriced) notes.push(unpriced+' entr'+(unpriced===1?'y':'ies')+' not counted (no specific skin)');
    wrap.innerHTML = valVpCalcHtml(totalVp, label, {
      title: 'Buying the whole list',
      priceLabel: (estimated || unpriced) ? 'Total (approx)' : 'Total',
      note: notes.join(' · '),
    });
  }

  /* ---- wishlist modal: the list used to be a column beside the store, which cost the store a
     third of its width permanently for something read a few seconds a day. Same open/close
     grammar as the item preview above — backdrop click, Escape, and focus handed back to the
     button that opened it. Nothing about which account it edits changes: it still follows the
     account dropdown in the switcher row. ---- */
  let valWishlistReturnFocus = null;
  function openValWishlist(){
    renderValWishlist(); // the store may have been re-checked since it was last open
    // Pricing the list needs the skin catalogue and the tier table. Both are fetched once at load,
    // so this is normally already resolved and re-renders immediately; it only matters on a cold
    // open with a slow network. Kicked off from here rather than from renderValWishlist(), which
    // it calls back into — the other way round is a render loop.
    Promise.all([ensureValSkinDb(), ensureValContentTiers(), ensureValMeleeSkins()]).then(()=>{
      if(el('valWishlistOverlay').style.display === 'flex') renderValWishlist();
    });
    el('valWishlistOverlay').style.display = 'flex';
    valWishlistReturnFocus = document.activeElement;
    // the input is the point of opening this — unless no account is picked, in which case there's
    // nothing to type into and the close button is the only control.
    // Never on touch: focusing a field there throws up the keyboard and iOS scroll-zooms onto it,
    // so opening the list to *read* it starts by fighting the keyboard back down. A tap on the
    // field is one gesture away; on a mouse+keyboard the autofocus saves a click and costs nothing.
    const input = el('valWishlistInput');
    const autoFocus = !window.matchMedia || window.matchMedia('(hover:hover) and (pointer:fine)').matches;
    if(state.valorant.selectedStoreLabel && autoFocus) input.focus();
    else el('valWishlistCloseBtn').focus();
  }
  function closeValWishlist(){
    el('valWishlistOverlay').style.display = 'none';
    hideValWishlistSuggest();
    if(valWishlistReturnFocus && document.contains(valWishlistReturnFocus)) valWishlistReturnFocus.focus();
    valWishlistReturnFocus = null;
  }
  el('valWishlistOpenBtn').addEventListener('click', openValWishlist);
  el('valWishlistCloseBtn').addEventListener('click', closeValWishlist);
  el('valWishlistOverlay').addEventListener('click', e=>{
    if(e.target === el('valWishlistOverlay')) closeValWishlist();
  });
  document.addEventListener('keydown', e=>{
    if(e.key !== 'Escape' || el('valWishlistOverlay').style.display !== 'flex') return;
    // Escape with the suggestion list open dismisses just the suggestions — the modal itself is
    // the second press, same as any search field inside a dialog
    if(el('valWishlistSuggest').style.display === 'block'){ hideValWishlistSuggest(); return; }
    closeValWishlist();
  });

  // shared by the freeform "+ Add to Wishlist" button and by clicking a search suggestion below —
  // imageUrl/skinUuid are only known when the entry came from the skin database picker; adds to
  // whichever account is currently picked in the switcher above the store
  function addValWishlistEntry(name, imageUrl, skinUuid){
    const label = state.valorant.selectedStoreLabel;
    if(!label) return;
    name = (name||'').trim();
    if(!name) return;
    const list = state.valorant.wishlist[label] || (state.valorant.wishlist[label] = []);
    if(list.some(w=>w.name.toLowerCase()===name.toLowerCase())) return;
    list.push({ id: uid(), name, imageUrl: imageUrl||'', skinUuid: skinUuid||'', createdAt: Date.now() });
    commitValWishlistChange();
  }

  function hideValWishlistSuggest(){
    const box = el('valWishlistSuggest');
    if(box){ box.style.display = 'none'; box.innerHTML = ''; }
  }

  // search-as-you-type dropdown of real skins (name + thumbnail) pulled from ensureValSkinDb() —
  // picking one adds it straight to the wishlist with its actual image
  function renderValWishlistSuggest(query){
    const box = el('valWishlistSuggest');
    if(!box) return;
    const q = (query||'').trim().toLowerCase();
    const db = valSkinDbCache || [];
    if(!q || !db.length){ hideValWishlistSuggest(); return; }
    const results = db.filter(s=>s.name.toLowerCase().includes(q)).slice(0,8);
    if(!results.length){ hideValWishlistSuggest(); return; }
    box.innerHTML = results.map(s=>
      '<div class="val-wishlist-suggest-item" data-skin-uuid="'+escapeHtml(s.uuid)+'">'
      + (s.icon ? '<img src="'+escapeHtml(s.icon)+'" alt="">' : '<span class="val-wishlist-suggest-noimg"></span>')
      + '<span>'+escapeHtml(s.name)+'</span>'
      + '</div>'
    ).join('');
    box.style.display = 'block';
    box.querySelectorAll('[data-skin-uuid]').forEach(item=>{
      // mousedown (not click) fires before the input's blur handler, so the suggestion is still
      // in the DOM to be clicked instead of getting hidden out from under the pointer first
      item.addEventListener('mousedown', (e)=>{
        e.preventDefault();
        const skin = db.find(s=>s.uuid===item.dataset.skinUuid);
        if(!skin) return;
        addValWishlistEntry(skin.name, skin.icon, skin.uuid);
        el('valWishlistInput').value = '';
        hideValWishlistSuggest();
      });
    });
  }

  el('valWishlistInput').addEventListener('input', e=> renderValWishlistSuggest(e.target.value));
  el('valWishlistInput').addEventListener('focus', e=> renderValWishlistSuggest(e.target.value));
  el('valWishlistInput').addEventListener('blur', ()=> setTimeout(hideValWishlistSuggest, 150));

  el('valWishlistAddBtn').addEventListener('click', ()=>{
    const input = el('valWishlistInput');
    addValWishlistEntry(input.value);
    input.value = '';
    hideValWishlistSuggest();
  });
  el('valWishlistInput').addEventListener('keydown', e=>{ if(e.key==='Enter') el('valWishlistAddBtn').click(); });

  // Valorant's own store editions are priced in fixed VP bands (Select/Deluxe/Premium/Exclusive/
  // Ultra), so a skin's price alone is a reliable stand-in for its edition color — the per-item
  // fetch in valorant-lib.mjs never resolves contentTier, but this gets the same visual language
  // (the colored corner flash under each skin in-game) without touching the check-store pipeline.
  function valSkinRarityInfo(price){
    const p = parseInt(price,10)||0;
    if(p >= 2900) return { name:'Ultra', color:'#F0D449' };
    if(p >= 2100) return { name:'Exclusive', color:'#F0954B' };
    if(p >= 1600) return { name:'Premium', color:'#E058CF' };
    if(p >= 1000) return { name:'Deluxe', color:'#2FBE7A' };
    return { name:'Select', color:'#4B9EF0' };
  }
  // Accessory-shop tiles have no VP price band to infer a rarity color from (Kingdom Credit
  // offers aren't tiered), so they're colored by item type instead — enough to tell a spray from
  // a buddy at a glance without pretending the color means rarity.
  const VAL_ACCESSORY_TYPE_COLORS = { 'Spray':'#4BC6F0', 'Gun Buddy':'#F0954B', 'Player Card':'#8B7BF0', 'Player Title':'#2FBE7A', 'Skin':'#E058CF' };
  // The night market's own accent. Its tiles deliberately don't take a price-band rarity color the
  // way daily offers do: the discount is what you're reading there, and two color scales on one
  // tile (rarity edge + discount flag) fight each other.
  const VAL_NIGHT_COLOR = '#7B61FF';
  function valAccessoryTypeColor(type){ return VAL_ACCESSORY_TYPE_COLORS[type] || '#8B92A8'; }

  // Every rotation timer the store check records (weekly accessories, the featured bundle) is a
  // snapshot taken at checkedAt — so the elapsed time since the check has to be subtracted, or a
  // store checked two days ago would still claim a week left. Returns '' when there's nothing
  // meaningful to show.
  function valStoreTimeLeft(checkedAt, remainingSeconds){
    if(!remainingSeconds || !checkedAt) return '';
    const left = remainingSeconds - Math.floor((Date.now() - checkedAt)/1000);
    if(left <= 0) return 'rotated — re-check';
    const days = Math.floor(left/86400), hrs = Math.floor((left%86400)/3600), mins = Math.floor((left%3600)/60);
    if(days) return days+'d '+hrs+'h left';
    if(hrs) return hrs+'h '+mins+'m left';
    return mins+'m left';
  }

  // Account label plus the player card equipped on that account (written by fetchEquippedIdentity()
  // in valorant-lib.mjs). The avatar is what makes several tracked accounts tellable apart without
  // reading their labels, so it leads the header — but it's absent from stores checked before this
  // was added, and from any check whose loadout lookup failed, so the header must read fine
  // without it.
  function valStoreHeader(label, ds){
    const checkedHtml = ds.checkedAt
      ? '<span class="val-store-checked" title="'+escapeHtml(fmtDate(ds.checkedAt))+'">Checked '+escapeHtml(valTimeAgo(ds.checkedAt))+'</span>'
      : '';
    const id = ds.identity || null;
    const avatarHtml = (id && id.cardSmall)
      // a real <button> for the same reason the store tiles are: the three card crops are only
      // viewable through the preview modal, and clicking art that enlarges everywhere else in
      // this tab should enlarge here too
      ? '<button type="button" class="val-store-account-card"'
        + ' data-preview-kind="identity" data-preview-label="'+escapeHtml(label)+'"'
        + ' data-tile-title="'+escapeHtml(id.cardName + (id.level ? ' — Level '+id.level : '') + ' — click to enlarge')+'">'
        + '<img src="'+escapeHtml(id.cardSmall)+'" alt="">'
        + '</button>'
      : '';
    const levelHtml = (id && id.level) ? '<span class="val-store-account-level">Lv '+escapeHtml(String(id.level))+'</span>' : '';
    // What this account can actually afford, in the currencies the shops below price in — the
    // whole point of a store list is deciding, and that decision needs the balance next to the
    // price. Same currency icons as the tiles, so 2,150 in the header and 1,775 on a tile are
    // obviously the same unit. Absent on stores checked before the wallet lookup existed.
    // Radianite buys nothing in either shop — it upgrades skins already owned — but it's the
    // third balance fetchWallet() in scripts/valorant-lib.mjs has always returned, and it's the
    // figure you need when a store offer is a skin line you'd want to level up. Riot's own wallet
    // order (VP, RP, KC) is kept so the row reads the way the client does.
    const w = ds.wallet || null;
    const walletHtml = w
      ? '<span class="val-store-wallet">'
        + '<span class="val-store-item-price" title="Valorant Points">'+(w.vp||0).toLocaleString()+'</span>'
        + '<span class="val-store-item-price rad" title="Radianite Points">'+(w.rad||0).toLocaleString()+'</span>'
        + '<span class="val-store-item-price kc" title="Kingdom Credits">'+(w.kc||0).toLocaleString()+'</span>'
        + '</span>'
      : '';
    return '<div class="val-store-account-hdr">'+avatarHtml
      + '<span class="val-store-account-name">'+escapeHtml(label)+'</span>'
      + levelHtml + walletHtml + checkedHtml + '</div>';
  }
  // Sub-header inside one account's section, separating the daily skins grid from the accessory
  // grid below it — smaller/lighter than the account header above so the account stays the
  // dominant heading. `primary` marks the section that leads its account (Daily Offers), which
  // holds the column's hierarchy up: featured bundle, then daily offers, then the night market
  // when it's open, then accessories, each visibly a rung below the last.
  function valStoreSectionHdr(name, note, primary){
    return '<div class="val-store-section-hdr'+(primary?' val-store-section-hdr-primary':'')+'"><span class="val-store-section-name">'+escapeHtml(name)+'</span>'
      + (note ? '<span class="val-store-section-note">'+escapeHtml(note)+'</span>' : '')
      + '</div>';
  }

  /* ---- featured bundles: Riot runs the same featured bundle(s) for everybody, so they're
     rendered once at the top of the store column rather than repeated inside every tracked
     account's section — seeing the same banner three times only made the accounts harder to scan.
     The freshest check wins (rather than, say, the first account): all accounts report the same
     bundles, so the only thing that differs between their copies is how stale the countdown is.
     Returns '' when no account has recorded one — either nothing is featured, or every store here
     predates bundle support. `label` is carried on each tile so the preview click handler can find
     the store again, and the bundle's own uuid identifies *which* bundle within it, since two
     banners keyed by array position would open each other's contents if Riot reordered the list
     between checks. ---- */
  function valFeaturedBundleLabel(stores, labels){
    let best = '', bestAt = 0;
    labels.forEach(label=>{
      const ds = stores[label] || {};
      if(valStoreBundles(ds).length && (ds.checkedAt||0) > bestAt){ best = label; bestAt = ds.checkedAt||0; }
    });
    return best;
  }
  /* What a bundle actually costs. Riot quotes two totals for one and the store check records
     both: `price` is what the contents add up to bought separately, `discountPrice` is what the
     bundle charges. They differ because a bundle's promo items — the free melee, buddy or card a
     launch bundle is sold on — are priced into the second figure only, so leading with the first
     (which is all this used to show) advertised a number nobody is ever asked to pay. The paid
     figure leads everywhere a bundle is priced; the separate-purchase total follows it struck
     through, because "you save X" is the whole pitch of a bundle and dropping it would trade one
     missing number for another. A store checked before the discounted total was recorded has no
     `discountPrice` at all, so it falls back to the base total and reads exactly as it did — the
     next store check fills it in, and there's nothing to derive it from in the meantime. */
  function valBundlePricing(b){
    const base = parseInt(b && b.price, 10) || 0;
    const paid = parseInt(b && b.discountPrice, 10) || 0;
    const off = (paid && base && base > paid) ? Math.round((1 - paid / base) * 100) : 0;
    return { now: paid || base, was: off ? base : 0, off };
  }

  /* ---- what of a bundle you already own ---------------------------------------------------
     A bundle you half own is worth a different amount to you than its price says, and the contents
     list is the only place that could ever tell you — so the items you already have are marked in
     it and subtracted in a breakdown underneath.

     Matched by *name*, not uuid, and that isn't laziness: a bundle item is a skin **level** uuid
     (valorant-api's weapons/skinlevels), while checkAccountOwnedSkins() records the parent **skin**
     uuid — two identifiers with no conversion between them short of pulling the whole skin catalog
     into the browser. Both names come from the same valorant-api record, so an exact
     case-insensitive match is cheap and precise. Deliberately exact, unlike the wishlist's
     substring match: "is some Vandal skin in my store" is a useful alert and a useless answer to
     "have I already bought this exact one".

     Only weapon skins are in ownedSkins at all, so a bundle's sprays, buddies, cards and titles
     never match and count as not-owned — which is the truth as far as this data can tell it. ---- */
  function valOwnedSkinNameSet(label){
    const os = (state.valorant.ownedSkins||{})[label];
    // no data is not the same claim as "owns nothing", so an unchecked or errored account returns
    // null and the whole breakdown is left out rather than reported as zero
    if(!label || !os || os.error || !os.checkedAt) return null;
    return new Set((os.skins||[]).map(s=>(s.name||'').trim().toLowerCase()).filter(Boolean));
  }
  // The account whose collection a bundle banner is measured against. The banner is rendered once
  // above every account, so there isn't always one obvious answer: the picked account when one is
  // picked, the only account holding owned-skins data when there's exactly one, and otherwise
  // nothing — printing a figure labelled "owned" while quietly meaning some other account's
  // collection is worse than leaving it out.
  function valBundleOwnerLabel(){
    const sel = valSelectedLabel();
    if(sel) return valOwnedSkinNameSet(sel) ? sel : '';
    // valAccountLabels() rather than the stores on screen: an account can have owned-skins data
    // and no store check yet, and it's still the only collection there is to measure against
    const withData = valAccountLabels().filter(l => valOwnedSkinNameSet(l));
    return withData.length === 1 ? withData[0] : '';
  }
  /* The account a featured bundle is priced against — its wallet, its wishlist. NOT the same
     thing as the account the bundle record was read from: the card is rendered once from whichever
     check is freshest (valFeaturedBundleLabel()), because that's the only store holding the
     bundle's contents, but the money and the wishlist belong to whoever you're actually looking at.
     Conflating the two is what put another account's VP on the card, twice — so both the card and
     the preview modal behind it resolve it here rather than each deciding for itself.

     Falls back to the bundle's own account only for "All accounts", where no single account is
     being viewed and there is nothing better to prefer. */
  function valBundleViewLabel(bundleLabel){
    return valSelectedLabel() || bundleLabel || '';
  }
  /* The breakdown itself. `ownedCost` is what the items you already have are costing you *at
     bundle rates* — the per-item discounted price, which is the figure that adds up to what Riot
     charges. Subtracting it is sound because an item you own still appearing in the storefront's
     own item list is one Riot is still selling you inside this bundle: had it been dropped from
     the bundle for you, it wouldn't be in the list to match in the first place. The subtraction is
     only reported when it lands somewhere coherent (above zero, below the price) — a store checked
     before per-item discounted prices were recorded has only base prices, whose sum can exceed the
     bundle total, and printing a confident nonsense number is worse than printing the count alone. */
  function valBundleOwnership(b, label){
    const owned = valOwnedSkinNameSet(label);
    if(!owned || !owned.size) return null;
    const items = (b.items||[]).filter(it => owned.has((it.name||'').trim().toLowerCase()));
    if(!items.length) return null;
    const ownedCost = items.reduce((n,it)=> n + valBundleItemPrice(it).price, 0);
    const now = valBundlePricing(b).now;
    return {
      label, items, count: items.length, total: (b.items||[]).length, ownedCost,
      net: (ownedCost > 0 && now > ownedCost) ? now - ownedCost : 0,
      names: new Set(items.map(it=>(it.name||'').trim().toLowerCase())),
    };
  }
  // The receipt under the contents list: what Riot charges, what of it you already have, and what
  // the rest works out at. Reuses the top-up calculator's row styling that follows it, since both
  // answer "so what does this actually cost me" and reading them as one column is the point.
  function valBundleBreakdownHtml(own, pr){
    if(!own) return '';
    const rows = [['Bundle price', pr.now ? pr.now.toLocaleString()+' VP' : 'not recorded', '']];
    if(own.net){
      rows.push(['Already owned ('+own.count+' of '+own.total+')', '−'+own.ownedCost.toLocaleString()+' VP', 'is-owned']);
      rows.push(['New to you', own.net.toLocaleString()+' VP', 'is-short']);
    } else {
      // the per-item prices this record carries don't reconcile against its total (a store checked
      // before per-item discounted prices were recorded has base prices only, which can add up to
      // more than the bundle costs) — so the count is the whole honest answer here, and a signed
      // figure that doesn't subtract from the line above it is left out rather than printed
      rows.push(['Already owned', own.count+' of '+own.total+' items', 'is-owned']);
    }
    return '<div class="val-bundle-breakdown">'
      + '<div class="val-preview-items-hdr">What it’s worth to you</div>'
      + rows.map(r=>'<div class="val-vp-calc-row '+r[2]+'"><span>'+escapeHtml(r[0])+'</span><span>'+escapeHtml(r[1])+'</span></div>').join('')
      + '<div class="val-vp-calc-note">Measured against '+escapeHtml(own.label)+'’s owned skins.'
      + (own.net ? ' Riot still charges the full bundle price — this is what the part you don’t already have comes to.' : '')
      + '</div></div>';
  }

  /* ---- the featured card's live countdown ------------------------------------------------
     Riot's own card counts down in DD:HH:MM:SS and so does this one. The deadline is written into
     the markup as an absolute timestamp (checkedAt + remainingSeconds) and a single interval
     rewrites the digits — the clock must never re-render the card, because a store card rebuilt
     every second would throw away the hover state, the focus ring and any open sub-tab underneath
     it, and renderValorantStore() also re-runs valLearnStorePrices(), which can call save().
     One interval for however many clocks are on screen; it stops itself once the markup holding
     them is gone, and skips any clock that is merely hidden rather than removed. ---- */
  let valBundleClockTimer = null;
  function valBundleClockText(deadline){
    const left = Math.floor((deadline - Date.now())/1000);
    if(left <= 0) return 'rotated — re-check';
    const d = Math.floor(left/86400), h = Math.floor((left%86400)/3600),
          m = Math.floor((left%3600)/60), s = left%60;
    const p = n => String(n).padStart(2,'0');
    // days only once there are any: an 8-character clock reading 00:04:11:57 buries the number
    // that matters behind a zero, and the in-game card drops the field the same way
    return (d ? p(d)+':' : '') + p(h)+':'+p(m)+':'+p(s);
  }
  function tickValBundleClocks(){
    const nodes = document.querySelectorAll('[data-bundle-deadline]');
    if(!nodes.length){
      if(valBundleClockTimer){ clearInterval(valBundleClockTimer); valBundleClockTimer = null; }
      return;
    }
    if(document.hidden) return; // nobody is reading it; don't spend a wake-up a second on a hidden tab
    nodes.forEach(n=>{
      // the Owned Skins pane hides the store card rather than emptying it, so a clock can outlive
      // its own visibility — repainting one inside a display:none subtree is invisible work
      if(n.offsetParent === null) return;
      n.textContent = valBundleClockText(parseInt(n.dataset.bundleDeadline,10)||0);
    });
  }
  function startValBundleClocks(){
    tickValBundleClocks();
    if(!valBundleClockTimer && document.querySelector('[data-bundle-deadline]')){
      valBundleClockTimer = setInterval(tickValBundleClocks, 1000);
    }
  }

  /* Which bundle the one featured card is showing. Keyed by the bundle's uuid rather than its
     index, the same rule the banner's click target follows: a store re-check can reorder or
     replace the list, and an index would then quietly show a different bundle than the tab that
     is lit. Not persisted — it's a view of one card, not a setting, and the pair resets to the
     first bundle on reload the way the in-game card does. */
  let valBundleTabUuid = '';
  function valActiveBundleIndex(bundles){
    const i = bundles.findIndex(b => b.uuid && b.uuid === valBundleTabUuid);
    return i >= 0 ? i : 0;
  }

  /* The card cycles through the running bundles on its own, the way the in-game shop does — with
     two bundles the second one is otherwise only ever seen by someone who noticed the tab strip.
     Four things keep it from being annoying:
       - picking a tab by hand STOPS the rotation for the rest of the page load (valBundleAutoStop).
         Auto-advancing out from under someone who just chose a bundle is the whole failure mode
         here, and there's no way to read "I want this one" other than the click itself.
       - it only re-renders the featured card, not the store column: renderValorantStore() rebuilds
         every account's grid and re-runs valLearnStorePrices(), which can call save() — doing that
         every ten seconds forever would put a write loop behind a decorative animation.
       - it stands still while the tab is hidden or the store pane isn't showing, so a laptop left
         on the Valorant tab overnight isn't repainting into nothing.
       - one interval for the page, cleared and restarted by the same render that draws the card. */
  const VAL_BUNDLE_ROTATE_MS = 10000;
  let valBundleRotateTimer = null;
  let valBundleAutoStop = false;
  function stopValBundleRotate(){
    if(valBundleRotateTimer){ clearInterval(valBundleRotateTimer); valBundleRotateTimer = null; }
  }
  function rotateValBundle(){
    if(document.hidden) return;
    const strip = el('valStoreCard') && el('valStoreCard').querySelector('.val-bundle-tabs');
    if(!strip || strip.offsetParent === null) return; // card gone or pane hidden — nothing to cycle
    const stores = state.valorant.dailyStores || {};
    const label = valFeaturedBundleLabel(stores, Object.keys(stores));
    const bundles = label ? valStoreBundles(stores[label]) : [];
    if(bundles.length < 2) return;
    const next = bundles[(valActiveBundleIndex(bundles) + 1) % bundles.length];
    valBundleTabUuid = next.uuid || '';
    renderValFeaturedBundle();
  }
  function startValBundleRotate(){
    stopValBundleRotate();
    if(valBundleAutoStop) return;
    if(!el('valStoreCard') || !el('valStoreCard').querySelector('.val-bundle-tabs')) return;
    valBundleRotateTimer = setInterval(rotateValBundle, VAL_BUNDLE_ROTATE_MS);
  }
  /* Redraws the featured card alone, in place. The store card's markup is one flat innerHTML
     string built by renderValorantStore(), so the card is swapped by replacing just its own
     element — which is what lets both the rotation and a tab click avoid rebuilding the accounts
     below it. Falls back to the full render if the card isn't on screen to swap. */
  function renderValFeaturedBundle(){
    const wrap = el('valStoreCard'); if(!wrap) return;
    const existing = wrap.querySelector('.val-bundle-card');
    const stores = state.valorant.dailyStores || {};
    const html = valFeaturedBundleHtml(stores, Object.keys(stores));
    if(!existing){ if(html) renderValorantStore(); return; }
    if(!html){ existing.remove(); return; }
    const holder = document.createElement('div');
    holder.innerHTML = html;
    const fresh = holder.firstElementChild;
    existing.replaceWith(fresh);
    applyValTileTitles(fresh);
    startValBundleClocks();
  }

  /* Whether the bundle's contents have individual prices at all. Riot's own `WholesaleOnly` flag:
     true means the only way to get the one skin you want is to buy everything around it, false
     means each item is separately purchasable at the price the contents list already shows. It's
     the question you ask right after "what's in it", and nothing else in the store answers it.

     Returns null — and so renders nothing — for a store checked before the flag was recorded.
     `undefined` is not `false`: claiming "items sold separately" about a bundle-only offer would
     send you looking for a price that doesn't exist, so an old record says nothing until its next
     check fills the flag in. */
  function valBundleWholesaleText(b){
    if(typeof (b && b.wholesaleOnly) !== 'boolean') return null;
    return b.wholesaleOnly
      ? { bundleOnly: true, chip: 'Bundle only',
          hint: 'sold as a whole bundle — its items have no individual price' }
      : { bundleOnly: false, chip: 'Items sold separately',
          hint: 'each item can also be bought on its own' };
  }

  /* The right-hand plate: what this bundle would actually cost you, given what the account is
     holding. Three states, and which one shows is the whole point of the plate:
       - no wallet recorded (a store checked before the wallet lookup existed, or an account whose
         check errored) -> just the price, exactly as before. Silence beats a shortfall computed
         against a balance nobody read.
       - covered -> the price plus what's left over, so "yes" carries its own arithmetic.
       - short    -> the shortfall leads in the plate and the price drops to a sub-line, because
         once you can't afford it the number you need is the gap, not the sticker.
     `label` is the account the card is priced against — the selected one, resolved by the caller
     the same way the preview modal does it, so the plate and the calculator behind the click can
     never disagree about whose wallet this is. */
  function valBundleAffordHtml(b, pr, label){
    const ds = (state.valorant.dailyStores||{})[label] || {};
    const have = ds.wallet ? (parseInt(ds.wallet.vp,10)||0) : null;
    const cost = pr.now || 0;
    if(!cost) return '';
    if(have === null){
      return '<span class="val-bundle-buy">'
        + '<span class="val-bundle-buy-price"><span class="val-store-item-price">'+cost.toLocaleString()+'</span></span>'
        + '</span>';
    }
    const short = Math.max(0, cost - have);
    return '<span class="val-bundle-buy'+(short?' is-short':' is-ok')+'">'
      + '<span class="val-bundle-buy-price">'
        + (short
            ? '<span class="val-bundle-buy-lead">Need</span><span class="val-store-item-price">'+short.toLocaleString()+'</span>'
            : '<span class="val-store-item-price">'+cost.toLocaleString()+'</span>')
      + '</span>'
      + '<span class="val-bundle-buy-note">'
        + (short
            ? escapeHtml(cost.toLocaleString()+' VP · you have '+have.toLocaleString())
            : escapeHtml('Affordable · '+(have-cost).toLocaleString()+' VP left'))
      + '</span>'
      + '</span>';
  }

  /* One bundle's face, filling the whole card. Modelled on the in-game featured card, which is
     the layout this is copying: FEATURED and the countdown on one line, the name big under it,
     then the offer type and price, then Riot's own blurb, with the price repeated on a plate at
     the right where the buy button sits in the client. Everything is inside the one <button>, so
     the whole face opens the contents — the tab strip is a sibling below it, never nested, since
     a button inside a button is invalid and the tabs would swallow the card's own clicks. */
  // Wishlist hits inside one bundle, for the account the card is priced against. Shared by the
  // pane (which shows the count and names them in the tooltip) and by the card wrapper (which
  // takes the red border), so the chip and the border can never disagree about whether there's
  // a hit.
  function valBundleWishHits(b, label){
    return (b.items||[]).filter(it => valWishlistMatchesForItem(it.name, label).length);
  }
  function valBundlePaneHtml(b, idx, count, ds, bundleLabel, ownerLabel){
    // bundleLabel is where the bundle RECORD came from (the freshest check) and is what the click
    // handler needs to find it again; viewLabel is whose money and wishlist this card is about.
    // See valBundleViewLabel() — they are only the same account in the "All accounts" view.
    const label = valBundleViewLabel(bundleLabel);
    const pr = valBundlePricing(b);
    const deadline = (ds.checkedAt && b.remainingSeconds)
      ? ds.checkedAt + b.remainingSeconds*1000 : 0;
    // a bundle is a bag of items, so a wishlist hit inside one is invisible from the card unless
    // it's called out — the names go in the tooltip, since the card has room for a count only
    const wishHits = valBundleWishHits(b, label);
    const wishHtml = wishHits.length
      ? '<span class="val-bundle-wish"><span aria-hidden="true">★</span> '
        + wishHits.length + ' wishlisted</span>'
      : '';
    // the same call-out for the opposite signal: part of this bundle is stuff you already have,
    // which is equally invisible from one piece of promo art
    const own = ownerLabel ? valBundleOwnership(b, ownerLabel) : null;
    const ownHtml = own
      ? '<span class="val-bundle-owned" title="Already in '+escapeHtml(own.label).replace(/"/g,'&quot;')+'’s collection">'
        + '<span aria-hidden="true">✓</span> ' + own.count + ' owned</span>'
      : '';
    // whether the contents have individual prices at all, which is the difference between "I only
    // want the Vandal" being an option and not
    const ws = valBundleWholesaleText(b);
    const wsHtml = ws
      ? '<span class="val-bundle-sale'+(ws.bundleOnly?' is-bundle-only':'')+'" title="'+escapeHtml(ws.hint).replace(/"/g,'&quot;')+'">'
        + escapeHtml(ws.chip)+'</span>'
      : '';
    const title = b.name + ' — Featured Bundle' + (count > 1 ? ' ' + (idx+1) + ' of ' + count : '')
      + (pr.now ? ' — ' + pr.now.toLocaleString() + ' VP'
          + (pr.was ? ' (' + pr.was.toLocaleString() + ' bought separately, −' + pr.off + '%)' : '') : '')
      + (wishHits.length ? ' — on your wishlist: ' + wishHits.map(it=>it.name).join(', ') : '')
      + (own ? ' — you already own ' + own.count + ' of its ' + own.total + ' items on ' + own.label
               + (own.net ? ', leaving ' + own.net.toLocaleString() + ' VP of new content' : '') : '')
      + (ws ? ' — ' + ws.hint : '')
      + ' — click for contents';
    return '<button type="button" class="val-bundle'+(wishHits.length?' wishlist-match':'')+'"'
      + ' data-preview-kind="bundle" data-preview-label="'+escapeHtml(bundleLabel)+'"'
      + ' data-preview-uuid="'+escapeHtml(b.uuid||'')+'" data-preview-idx="'+idx+'"'
      + ' data-tile-title="'+escapeHtml(title)+'">'
      + (b.imageUrl ? '<span class="val-bundle-art"><img src="'+escapeHtml(b.imageUrl)+'" alt=""></span>' : '')
      + '<span class="val-bundle-body">'
      + '<span class="val-bundle-topline">'
        + '<span class="val-bundle-kicker">Featured</span>'
        + (deadline
            ? '<span class="val-bundle-sep" aria-hidden="true">|</span>'
              // the digits are painted by tickValBundleClocks(); the server-rendered text is only
              // what shows for the instant before the first tick
              + '<span class="val-bundle-clock" data-bundle-deadline="'+deadline+'">'
              + escapeHtml(valBundleClockText(deadline))+'</span>'
            : '')
      + '</span>'
      + '<span class="val-bundle-name">'+escapeHtml(b.name)+'</span>'
      + '<span class="val-bundle-sub">'
        + (b.subText ? '<span class="val-bundle-type">'+escapeHtml(b.subText)+'</span>' : '')
        + (pr.now ? '<span class="val-store-item-price" title="Valorant Points">'+pr.now.toLocaleString()+'</span>' : '')
        + (pr.was ? '<span class="val-bundle-was" title="'
            // the base total is what the contents add up to at their individual prices — which on a
            // bundle-only offer is a comparison, not a purchase you could actually make
            + (ws && ws.bundleOnly ? 'What the contents add up to at their individual prices'
                                   : 'Total if the contents were bought separately')
            + '">'+pr.was.toLocaleString()+'</span>' : '')
        + (pr.off ? '<span class="val-bundle-off">−'+pr.off+'%</span>' : '')
      + '</span>'
      + (b.description ? '<span class="val-bundle-desc">'+escapeHtml(b.description)+'</span>' : '')
      + ((wishHtml || ownHtml || wsHtml)
          ? '<span class="val-bundle-meta">'+wishHtml+ownHtml+wsHtml+'</span>' : '')
      + '</span>'
      // The right-hand plate the in-game card puts its buy button on. Nothing here can buy
      // anything, so instead of repeating the price it answers the question the price actually
      // raises — can I afford it, and if not by how much — read from the same wallet the top-up
      // calculator uses. Inert markup inside the one button, never a control of its own.
      + valBundleAffordHtml(b, pr, label)
      + '</button>';
  }

  /* The featured card: ONE card however many bundles Riot is running, with a tab strip along the
     bottom exactly as the client has it. Two stacked banners was the wrong shape — the store
     column is a list of accounts and a second full-width banner read as a second account rather
     than as the other half of one offer.

     Built from the freshest check (all accounts see the same bundles, so the only thing that
     differs between their copies is how stale the countdown is), and returns '' when no account
     has recorded one — either nothing is featured, or every store here predates bundle support. */
  function valFeaturedBundleHtml(stores, labels){
    const label = valFeaturedBundleLabel(stores, labels);
    if(!label) return '';
    const ds = stores[label];
    const bundles = valStoreBundles(ds);
    if(!bundles.length) return '';
    const ownerLabel = valBundleOwnerLabel();
    const active = valActiveBundleIndex(bundles);
    const b = bundles[active];
    // State classes on the wrapper rather than a :has() in the stylesheet. Nothing else in
    // styles.css uses :has(), and where it fails (older mobile WebViews) the failure here is the
    // tab strip landing on top of the copy — so the layout depends on a selector the markup can
    // simply state instead.
    // `is-rotating` drives the active tab's underline filling over the rotation interval, the way
    // the real shop's does — so the bar reads as "how long until this flips" rather than as
    // decoration. It goes on only when the carousel is actually going to run, which is why picking
    // a tab by hand (valBundleAutoStop) leaves a solid bar rather than one still counting down to
    // a rotation that will never come.
    const rotating = bundles.length > 1 && !valBundleAutoStop;
    const cls = 'val-bundle-card'
      + (bundles.length > 1 ? ' has-tabs' : '')
      + (rotating ? ' is-rotating' : '')
      + (valBundleWishHits(b, valBundleViewLabel(label)).length ? ' has-wish' : '');
    // one source of truth for the interval: the CSS fill reads it from here rather than repeating
    // the number, so changing VAL_BUNDLE_ROTATE_MS can't leave the bar out of step with the timer
    return '<div class="'+cls+'" style="--val-rotate:'+VAL_BUNDLE_ROTATE_MS+'ms">'
      + valBundlePaneHtml(b, active, bundles.length, ds, label, ownerLabel)
      + (bundles.length > 1
          // role=group + aria-pressed rather than a tablist, the same call the account switcher
          // chips make one card below: role=tab promises arrow-key navigation between the tabs,
          // and these are plain buttons that tab through like everything else on the card
          ? '<div class="val-bundle-tabs" role="group" aria-label="Featured bundles">'
            + bundles.map((x, i)=>
                '<button type="button" class="val-bundle-tab'+(i === active ? ' is-active' : '')+'"'
                + ' aria-pressed="'+(i === active)+'"'
                + ' data-bundle-tab="'+escapeHtml(x.uuid || String(i))+'">'
                + '<span class="val-bundle-tab-name">'+escapeHtml(x.name)+'</span>'
                + '<span class="val-bundle-tab-bar" aria-hidden="true"></span>'
                + '</button>').join('')
            + '</div>'
          : '')
      + '</div>';
  }

  /* ---- item preview modal: clicking any store / accessory / owned-skin tile opens that item's
     art at full size. The grid tiles cap art at 80px, which is enough to recognize a skin but not
     to actually look at one. Player cards get all three of valorant-api.com's crops side by side
     rather than one blown-up image — the tile only shows the wide banner, but the vertical art is
     what renders on your in-game profile, and neither crop can be derived from the other. ---- */
  function valPreviewVariantHtml(caption, url, cls){
    if(!url) return '';
    return '<figure class="val-preview-variant '+cls+'">'
      + '<div class="val-preview-variant-img"><img src="'+escapeHtml(url)+'" alt="'+escapeHtml(caption)+'"></div>'
      + '<figcaption>'+escapeHtml(caption)+'</figcaption>'
      + '</figure>';
  }

  /* ---- VP purchase calculator ------------------------------------------------------------
     Clicking a VP-priced item answers "so what do I actually buy?": the balance the last store
     check read, the shortfall, and which top-up packages cover it.

     "Optimal" needs a definition, and which one applies depends on what's been filled in:
       - prices known → cheapest total spend. This is why it searches *past* the shortfall rather
         than stopping at the first combination that covers it: VP gets cheaper per point in bulk,
         so one 2,050 pack routinely costs less than 1,000 + 475 + 475 even though it buys more.
       - no prices → least VP bought (so the least stranded in the wallet afterwards), then the
         fewest packages. Without prices there's nothing else to be optimal about, and it's the
         right answer anyway whenever the tiers aren't discounted.
     Tiers with no price are excluded outright once *any* price exists: a blank there means "not
     sold in my region", and suggesting a package you can't buy is worse than suggesting none.

     Third-party sellers (a discounted top-up shop) are just more (VP, price) rows in the same
     pool — nothing about the search changes, they simply undercut the official tier at the same
     VP amount. They're kept in their own list because they're *optional*: one checkbox drops them
     out of consideration, and when they're in, the calculator also reports what the official-only
     answer would have cost, so "cheapest" is never a number you have to take on trust. ---- */
  function valVpPackages(){
    return ((state.valorant.vp && state.valorant.vp.packages) || [])
      .map(p=>({ vp: parseInt(p.vp,10)||0, price: Number(p.price)||0, src:'' }))
      .filter(p=>p.vp > 0)
      .sort((a,b)=>a.vp-b.vp);
  }
  // A third-party offer with no price is meaningless — the price *is* the offer — so unlike the
  // official tiers, an unpriced row is dropped rather than treated as "sold, cost unknown".
  function valVpOffers(){
    return ((state.valorant.vp && state.valorant.vp.offers) || [])
      // `on === false` is a seller switched off in Settings — categorising them is only useful if
      // a whole category can be taken out of the running
      .filter(o=>o.on !== false)
      .map(o=>({ vp: parseInt(o.vp,10)||0, price: Number(o.price)||0, src: (o.name||'Third party').trim() || 'Third party', id:o.id }))
      .filter(o=>o.vp > 0 && o.price > 0);
  }
  // offers grouped by seller, which is what the Settings list edits: a discounted shop sells every
  // tier, so its rows belong together under one name that can be renamed or switched off once
  function valVpOfferGroups(){
    const groups = new Map();
    ((state.valorant.vp && state.valorant.vp.offers) || []).forEach(o=>{
      const name = (o.name||'Third party').trim() || 'Third party';
      if(!groups.has(name)) groups.set(name, { name, on: o.on !== false, rows: [] });
      const g = groups.get(name);
      g.rows.push(o);
      // a group reads as on unless every row in it is off — a half-off group would otherwise
      // render as a checked box that isn't wholly true
      if(o.on !== false) g.on = true;
    });
    return [...groups.values()].map(g=>({ ...g, rows: g.rows.slice().sort((a,b)=>(parseInt(a.vp,10)||0)-(parseInt(b.vp,10)||0)) }));
  }
  function valVpUseOffers(){
    return state.valorant.vp && state.valorant.vp.useOffers !== false;
  }

  // Unbounded coin-change over the tiers. `deficit` is at most one bundle (~11k VP) and there are
  // six tiers, so the table is a few tens of thousands of steps — small enough to just run on
  // every render rather than caching anything.
  function valVpPlan(deficit, includeOffers){
    deficit = Math.max(0, Math.ceil(deficit));
    const official = valVpPackages();
    const all = official.concat(includeOffers ? valVpOffers() : []);
    if(!deficit || !all.length) return null;
    const priced = all.filter(p=>p.price > 0);
    const usingCost = priced.length > 0;
    const pool = (usingCost ? priced : all).slice().sort((a,b)=>a.vp-b.vp);
    const max = pool[pool.length-1].vp;
    // never worth overshooting by more than one of the largest packs — anything beyond that is
    // strictly the same combination plus a wholly wasted package
    const cap = deficit + max;
    // Two objectives, compared lexicographically: money first, then number of purchases. The
    // second one matters more than it looks — with evenly-priced tiers, four 475 packs cost
    // exactly what one 2,050 pack does, and "buy four of them" is a worse answer to the same
    // question. In the unpriced case every cost is 0, so the comparison falls through to the
    // package count on its own, which is exactly what's wanted there.
    const EPS = 1e-9;
    const cost = new Array(cap+1).fill(Infinity);
    const cnt  = new Array(cap+1).fill(Infinity);
    const from = new Array(cap+1).fill(-1);         // which pack closed that total, for readback
    cost[0] = 0; cnt[0] = 0;
    for(let v=1; v<=cap; v++){
      for(let i=0;i<pool.length;i++){
        const p = pool[i];
        if(p.vp > v) continue;
        if(cost[v-p.vp] === Infinity) continue;
        const c = cost[v-p.vp] + (usingCost ? p.price : 0);
        const k = cnt[v-p.vp] + 1;
        if(c < cost[v]-EPS || (c < cost[v]+EPS && k < cnt[v])){ cost[v] = c; cnt[v] = k; from[v] = i; }
      }
    }
    let pick = -1;
    for(let v=deficit; v<=cap; v++){
      if(cost[v] === Infinity) continue;
      if(!usingCost){ pick = v; break; }   // no prices: least overshoot wins outright
      // cheapest anywhere at or above the shortfall, then fewest purchases, then — when even that
      // ties — the one that leaves more VP in the wallet, since it cost the same either way
      if(pick < 0
        || cost[v] < cost[pick]-EPS
        || (cost[v] < cost[pick]+EPS && (cnt[v] < cnt[pick] || (cnt[v] === cnt[pick] && v > pick)))){
        pick = v;
      }
    }
    if(pick < 0) return null;
    // counted by pool index, not by VP amount: a third-party 1,000 and the official 1,000 are the
    // same size and different offers, and merging them would misreport both the seller and the cost
    const counts = new Map();
    for(let v=pick; v>0; ){
      const i = from[v];
      counts.set(i, (counts.get(i)||0) + 1);
      v -= pool[i].vp;
    }
    const packs = [...counts.entries()]
      .map(([i,qty])=>({ vp: pool[i].vp, qty, price: pool[i].price, src: pool[i].src }))
      .sort((a,b)=>b.vp-a.vp);
    return {
      packs,
      totalVp: pick,
      totalCost: usingCost ? packs.reduce((s,p)=>s + p.price*p.qty, 0) : 0,
      priced: usingCost,
      count: packs.reduce((s,p)=>s + p.qty, 0),
    };
  }

  function valFmtMoney(n){
    const cur = ((state.valorant.vp && state.valorant.vp.currency) || '').trim();
    const num = Math.round(n*100)/100;
    const txt = num.toLocaleString(undefined, { minimumFractionDigits: num % 1 ? 2 : 0, maximumFractionDigits: 2 });
    return cur ? cur+' '+txt : txt;
  }
  function valVpRow(lbl, vp, cls){
    return '<div class="val-vp-calc-row'+(cls?' '+cls:'')+'"><span>'+escapeHtml(lbl)+'</span>'
      + '<span class="val-store-item-price">'+vp.toLocaleString()+'</span></div>';
  }

  // Rendered into the item preview for anything priced in VP, and into the wishlist modal for the
  // sum of a whole list. `label` is the account whose wallet and store the figure came from — the
  // balance is per account, so the calculator has to be too. `opts` only relabels things: the
  // arithmetic is identical whether the number is one skin or twelve.
  function valVpCalcHtml(vpCost, label, opts){
    vpCost = parseInt(vpCost,10)||0;
    if(!vpCost) return '';
    opts = opts || {};
    const ds = (state.valorant.dailyStores||{})[label] || {};
    // rawDeficit: the number *is* the shortfall (the calculator's "I need this much more" mode),
    // so there's no balance to subtract and none to report
    const wallet = opts.rawDeficit ? null : (ds.wallet || null);
    const have = wallet ? (parseInt(wallet.vp,10)||0) : 0;
    const deficit = opts.rawDeficit ? vpCost : Math.max(0, vpCost - have);

    let html = '<div class="val-vp-calc"><div class="val-vp-calc-hdr">'+escapeHtml(opts.title || 'Buying this')+'</div>'
      + (opts.note ? '<div class="val-vp-calc-note val-vp-calc-note-top">'+escapeHtml(opts.note)+'</div>' : '')
      + valVpRow(opts.priceLabel || 'Price', vpCost);
    if(wallet) html += valVpRow('Your balance', have);
    if(wallet && !deficit){
      return html
        + '<div class="val-vp-calc-ok"><span aria-hidden="true">✓</span> You can afford this — '
        + (have-vpCost).toLocaleString()+' VP left over.</div></div>';
    }
    // in rawDeficit mode the number was already the shortfall, so restating it as a second row
    // would just be the same figure twice
    if(!opts.rawDeficit) html += valVpRow(wallet ? 'Short by' : 'You need', deficit, 'is-short');
    if(!wallet && !opts.rawDeficit){
      html += '<div class="val-vp-calc-note">This account\'s balance is unknown — run a store check to read the wallet, and this becomes what you\'re actually short.</div>';
    }

    const useOffers = valVpUseOffers() && valVpOffers().length > 0;
    const plan = valVpPlan(deficit, useOffers);
    if(!plan){
      html += '<div class="val-vp-calc-note">No VP packages configured — add them in Settings → Valorant Points Prices.</div>';
      return html + '</div>';
    }
    const leftover = have + plan.totalVp - vpCost;
    html += '<div class="val-vp-plan">'
      + '<div class="val-vp-plan-hdr">'+(plan.priced ? 'Cheapest top-up' : 'Smallest top-up')+'</div>'
      + plan.packs.map(p=>'<div class="val-vp-plan-pack">'
          + '<span class="val-vp-plan-qty">'+p.qty+'×</span>'
          + '<span class="val-store-item-price">'+p.vp.toLocaleString()+'</span>'
          + (p.src ? '<span class="val-vp-plan-src" title="Third-party seller">'+escapeHtml(p.src)+'</span>' : '')
          + (p.price ? '<span class="val-vp-plan-cost">'+escapeHtml(valFmtMoney(p.price*p.qty))+'</span>' : '')
          + '</div>').join('')
      // the total's money sits in the same right-hand column as the per-pack costs above it, so the
      // figure you actually pay reads down one edge instead of being buried mid-sentence
      + '<div class="val-vp-plan-total">'
        + '<span>'+plan.totalVp.toLocaleString()+' VP</span>'
        + (plan.priced ? '<b class="val-vp-plan-cost">'+escapeHtml(valFmtMoney(plan.totalCost))+'</b>' : '')
      + '</div>'
      + '<div class="val-vp-plan-left">'+leftover.toLocaleString()+' VP left after buying</div>';

    // When a third-party seller wins, say what it's beating. A "cheapest" that quietly assumes
    // you'll use a reseller is a different decision from the official one, and it's yours to make.
    if(useOffers && plan.priced && plan.packs.some(p=>p.src)){
      const official = valVpPlan(deficit, false);
      if(official && official.priced){
        const saved = official.totalCost - plan.totalCost;
        html += '<div class="val-vp-plan-alt">Official only: '+escapeHtml(valFmtMoney(official.totalCost))
          + ' (' + official.totalVp.toLocaleString() + ' VP)'
          + (saved > 0 ? ' — third party saves '+escapeHtml(valFmtMoney(saved)) : '')
          + '</div>';
      }
    }
    html += (plan.priced ? '' : '<div class="val-vp-calc-note">Add your local prices in Settings → Valorant Points Prices and this picks the cheapest combination instead of the smallest.</div>')
      + '</div>';
    return html + '</div>';
  }

  /* ---- VP package prices, in Settings. Rows are keyed by their VP amount rather than by array
     index, so a reordered or partially-filled list can't write a price onto the wrong tier. ---- */
  function renderValVpSettings(){
    const wrap = el('valVpPriceRows'); if(!wrap) return;
    el('valVpCurrency').value = (state.valorant.vp && state.valorant.vp.currency) || '';
    wrap.innerHTML = valVpPackages().map(p=>
      '<div class="val-vp-price-row">'
      + '<span class="val-store-item-price">'+p.vp.toLocaleString()+'</span>'
      + '<input type="number" min="0" step="0.01" inputmode="decimal" data-vp-price="'+p.vp+'"'
        + ' aria-label="Price of the '+p.vp+' VP package" placeholder="—"'
        + (p.price ? ' value="'+p.price+'"' : '') + '>'
      + '</div>').join('');
    renderValVpOffers();
  }
  /* Every field here is editable in place. Prices move — a shop's discount this month isn't next
     month's — and re-typing a row from scratch to change one number is the kind of friction that
     ends with a stale price quietly steering the calculator. Grouped by seller: renaming the group
     renames its rows (that *is* the categorising operation), and its checkbox takes the whole
     seller out of consideration without deleting anything you'd have to re-enter later. */
  /* Which sellers are expanded. Not persisted (same call as the owned-skins sort) and default
     *collapsed*: a shop with six tiers is six rows of inputs you only look at when a price
     changes, and several shops stacked open is the crowding this fixes. The header stays
     readable while folded — name, count, cheapest rate — so collapsed isn't blind. */
  const valVpOfferOpen = new Set();

  function renderValVpOffers(){
    const wrap = el('valVpOfferRows'); if(!wrap) return;
    const groups = valVpOfferGroups();
    el('valVpUseOffers').checked = valVpUseOffers();
    el('valVpUseOffers').disabled = !groups.length;
    el('valVpSellerList').innerHTML = groups.map(g=>'<option value="'+escapeHtml(g.name)+'"></option>').join('');
    if(!groups.length){
      wrap.innerHTML = '<div class="val-peak-note">No third-party offers saved. Add one above — say a top-up shop selling 1,000 VP cheaper than Riot does — and it gets weighed against the official tiers.</div>';
      return;
    }
    wrap.innerHTML = groups.map(g=>{
      const open = valVpOfferOpen.has(g.name);
      return '<div class="val-vp-offer-group'+(g.on?'':' is-off')+'">'
      + '<div class="val-vp-offer-group-hdr">'
        + '<button type="button" class="val-vp-offer-fold" data-vp-seller-fold="'+escapeHtml(g.name)+'"'
          + ' aria-expanded="'+(open?'true':'false')+'" aria-label="'+(open?'Collapse ':'Expand ')+escapeHtml(g.name)+'">'
          + '<span class="wlg-chevron">'+(open?'▼':'▶')+'</span></button>'
        + '<label class="val-vp-offer-toggle" title="Use this seller\'s offers in the calculator">'
          + '<input type="checkbox" data-vp-seller-on="'+escapeHtml(g.name)+'"'+(g.on?' checked':'')+'>'
        + '</label>'
        + '<input type="text" class="val-vp-offer-name" value="'+escapeHtml(g.name)+'" maxlength="30"'
          + ' data-vp-seller-name="'+escapeHtml(g.name)+'" aria-label="Seller name">'
        // collapsed, the summary is all you get, so it carries the cheapest rate rather than only
        // a count — enough to tell whether this seller is worth opening
        + '<button type="button" class="val-vp-offer-group-count" data-vp-seller-fold="'+escapeHtml(g.name)+'" tabindex="-1">'
          + g.rows.length+' offer'+(g.rows.length===1?'':'s')
          + (open ? '' : escapeHtml(valVpGroupSummary(g)))
        + '</button>'
      + '</div>'
      + '<div class="val-vp-offer-group-body"'+(open?'':' style="display:none;"')+'>'
      + g.rows.map(o=>
          '<div class="val-vp-offer-row">'
          + '<input type="number" class="val-vp-offer-vp" min="1" step="25" inputmode="numeric"'
            + ' value="'+(parseInt(o.vp,10)||0)+'" data-vp-offer-vp="'+escapeHtml(o.id)+'" aria-label="VP amount">'
          + '<span class="val-vp-offer-sep">for</span>'
          + '<input type="number" class="val-vp-offer-price" min="0" step="0.01" inputmode="decimal"'
            + ' value="'+(Number(o.price)||0)+'" data-vp-offer-price="'+escapeHtml(o.id)+'" aria-label="Price">'
          // per-VP is the number that actually decides whether an offer is good, and it's the one
          // nobody wants to work out in their head across six rows
          + '<span class="val-vp-offer-rate">'+escapeHtml(valVpRateText(o))+'</span>'
          + '<button type="button" class="val-icon-btn" data-vp-offer-del="'+escapeHtml(o.id)+'"'
            + ' data-tile-title="Remove this offer"><span aria-hidden="true">✕</span></button>'
          + '</div>').join('')
      + '</div></div>';
    }).join('');
    applyValTileTitles(wrap);
  }
  // best per-VP rate in a group, for the collapsed header
  function valVpGroupSummary(g){
    const rates = g.rows.map(o=>({ vp:parseInt(o.vp,10)||0, price:Number(o.price)||0 }))
      .filter(o=>o.vp && o.price)
      .map(o=>o.price/o.vp);
    if(!rates.length) return '';
    return ' · from '+valFmtMoney(Math.round(Math.min(...rates)*10000)/10000)+'/VP';
  }
  // "₱0.38/VP · 22% off" — the second half only when the same VP amount is sold officially, since
  // that's the only honest comparison
  function valVpRateText(o){
    const vp = parseInt(o.vp,10)||0, price = Number(o.price)||0;
    if(!vp || !price) return '';
    const per = valFmtMoney(Math.round((price/vp)*10000)/10000)+'/VP';
    const official = valVpPackages().find(p=>p.vp === vp && p.price > 0);
    if(!official) return per;
    const off = Math.round((1 - price/official.price) * 100);
    return per + (off > 0 ? ' · '+off+'% off' : (off < 0 ? ' · '+(-off)+'% dearer' : ''));
  }
  el('valVpOfferAddBtn').addEventListener('click', ()=>{
    const vp = parseInt(el('valVpOfferVp').value, 10) || 0;
    const price = Number(el('valVpOfferPrice').value) || 0;
    // both halves are the offer — a VP amount with no price can't be compared against anything,
    // and a price with no VP amount buys nothing
    if(vp <= 0 || price <= 0) return;
    state.valorant.vp.offers = state.valorant.vp.offers || [];
    const name = el('valVpOfferName').value.trim() || 'Third party';
    state.valorant.vp.offers.push({ id: uid(), name, vp, price });
    // open the group it landed in — adding a row to a collapsed group would otherwise look like
    // nothing happened
    valVpOfferOpen.add(name);
    el('valVpOfferName').value = ''; el('valVpOfferVp').value = ''; el('valVpOfferPrice').value = '';
    save(); renderValVpOffers();
  });
  el('valVpOfferRows').addEventListener('click', e=>{
    const fold = e.target.closest('[data-vp-seller-fold]');
    if(fold){
      const name = fold.dataset.vpSellerFold;
      if(valVpOfferOpen.has(name)) valVpOfferOpen.delete(name); else valVpOfferOpen.add(name);
      renderValVpOffers(); // view-only, nothing to save
      return;
    }
    const btn = e.target.closest('[data-vp-offer-del]'); if(!btn) return;
    state.valorant.vp.offers = (state.valorant.vp.offers||[]).filter(o=>o.id !== btn.dataset.vpOfferDel);
    save(); renderValVpOffers();
  });
  // `change`, not `input`: every one of these re-renders (a rename regroups the list, a price
  // changes the per-VP figure beside it), and re-rendering mid-keystroke would take the caret
  el('valVpOfferRows').addEventListener('change', e=>{
    const t = e.target;
    const offers = state.valorant.vp.offers || [];
    const byId = id => offers.find(o=>o.id === id);
    if(t.dataset.vpOfferVp){
      const o = byId(t.dataset.vpOfferVp); if(!o) return;
      o.vp = Math.max(0, parseInt(t.value,10)||0);
    } else if(t.dataset.vpOfferPrice){
      const o = byId(t.dataset.vpOfferPrice); if(!o) return;
      o.price = Math.max(0, Number(t.value)||0);
    } else if(t.dataset.vpSellerName){
      // renaming the group renames its rows — merging into an existing name is a legitimate way
      // to fold two lists together, so it isn't guarded against
      const from = t.dataset.vpSellerName;
      const to = t.value.trim() || 'Third party';
      offers.forEach(o=>{ if(((o.name||'Third party').trim() || 'Third party') === from) o.name = to; });
      // carry the fold state across the rename, or editing a name would collapse the group you're
      // in the middle of working on
      if(valVpOfferOpen.delete(from)) valVpOfferOpen.add(to);
    } else if(t.dataset.vpSellerOn){
      const seller = t.dataset.vpSellerOn;
      offers.forEach(o=>{ if(((o.name||'Third party').trim() || 'Third party') === seller) o.on = t.checked; });
    } else return;
    save(); renderValVpOffers();
  });
  el('valVpUseOffers').addEventListener('change', ()=>{
    state.valorant.vp.useOffers = el('valVpUseOffers').checked;
    save();
  });
  el('valVpPriceRows').addEventListener('input', e=>{
    const input = e.target.closest('[data-vp-price]'); if(!input) return;
    const vp = parseInt(input.dataset.vpPrice,10);
    const pkg = (state.valorant.vp.packages||[]).find(p=>(parseInt(p.vp,10)||0) === vp);
    if(!pkg) return;
    pkg.price = Math.max(0, Number(input.value) || 0);
    save(); // no re-render: rewriting the rows mid-keystroke would take the caret with it
  });
  el('valVpCurrency').addEventListener('input', ()=>{
    state.valorant.vp.currency = el('valVpCurrency').value.trim();
    save();
  });

  // One row of a bundle's contents list. A bundle's items are the only thing in the store you
  // can't see from its tile — the banner is one piece of promo art for a bag of five or six
  // things — so the preview is where "what am I actually buying" gets answered, wishlist hits
  // included.
  function valPreviewItemRowHtml(it, wished, owned){
    // The promo items are why a bundle's price isn't the sum of this list, so the list has to say
    // which ones they are — valBundleItemPrice() is the one place that decides which those are,
    // shared with the owned-skins breakdown so the two can't disagree about what an item costs.
    const pi = valBundleItemPrice(it);
    return '<div class="val-preview-item'+(wished?' wishlist-match':'')+(owned?' is-owned':'')+'">'
      + (it.imageUrl
          ? '<img class="val-preview-item-img" src="'+escapeHtml(it.imageUrl)+'" alt="">'
          : '<span class="val-preview-item-img"></span>')
      + '<span class="val-preview-item-name">'+escapeHtml(it.name||'Unknown item')
        + (wished ? ' <span class="val-preview-item-wish" title="On your wishlist">★</span>' : '')
      + '</span>'
      // "Owned" replaces the type chip rather than joining it: the row is one line, and which of
      // the two you need is answered by the fact that you already have this one
      + (owned
          ? '<span class="val-preview-item-owned" title="Already in this account’s collection">Owned</span>'
          : (it.type ? '<span class="val-preview-item-type">'+escapeHtml(it.type)+'</span>' : ''))
      + (pi.was ? '<span class="val-preview-item-was">'+pi.was.toLocaleString()+'</span>' : '')
      + (pi.free
          ? '<span class="val-preview-item-free" title="Included with the bundle at no extra cost">Free</span>'
          : (pi.price ? '<span class="val-store-item-price">'+pi.price.toLocaleString()+'</span>' : ''))
      + '</div>';
  }

  // `view` is a normalized { name, subtitle, color, imageUrl, text, art, items } — daily skins,
  // accessory offers, bundles and owned skins all carry different fields, so each click handler
  // below maps its own item into this shape rather than this function having to know which list it
  // came from. `items` is the bundle's contents list and is absent for everything else.
  let valPreviewReturnFocus = null; // element to hand focus back to when the preview closes
  function openValItemPreview(view){
    const body = el('valItemPreviewBody');
    const art = view.art || null;
    let artHtml;
    if(art && (art.wide || art.large || art.small)){
      artHtml = '<div class="val-preview-variants">'
        + valPreviewVariantHtml('Horizontal', art.wide, 'wide')
        + valPreviewVariantHtml('Vertical', art.large, 'tall')
        + valPreviewVariantHtml('Square', art.small, 'square')
        + '</div>';
    } else if(view.imageUrl){
      artHtml = '<div class="val-preview-hero"><img src="'+escapeHtml(view.imageUrl)+'" alt="'+escapeHtml(view.name)+'"></div>';
    } else {
      // player titles have no art of any kind — the tag text itself is the whole item
      artHtml = '<div class="val-preview-hero val-preview-hero-text">'+escapeHtml(view.text || view.name)+'</div>';
    }
    body.innerHTML = '<div class="val-preview-head">'
      + '<div class="val-preview-titles">'
      + '<div class="val-preview-name">'+escapeHtml(view.name)+'</div>'
      + (view.subtitle ? '<div class="val-preview-sub">'+escapeHtml(view.subtitle)+'</div>' : '')
      + '</div>'
      + '<button class="val-preview-close" type="button" title="Close">✕</button>'
      + '</div>'
      + artHtml
      + ((view.items && view.items.length)
          ? '<div class="val-preview-items">'
            + '<div class="val-preview-items-hdr">In this bundle</div>'
            // whether these rows are things you could buy one at a time, or only the whole bag —
            // the list is exactly where that question gets asked
            + (view.itemsNote ? '<div class="val-preview-items-note">'+escapeHtml(view.itemsNote)+'</div>' : '')
            + view.items.map(it => valPreviewItemRowHtml(it, it._wished, it._owned)).join('')
            + '</div>'
          : '')
      // the owned-skins receipt, between the contents and the top-up calculator: it reads what the
      // list above it just showed, and hands the calculator the price you'd still be charged
      + (view.breakdown || '')
      // anything priced in VP gets the top-up calculator; Kingdom Credit offers and the equipped
      // card pass no vpCost and so get nothing
      + valVpCalcHtml(view.vpCost, view.accountLabel);
    body.style.setProperty('--rarity-color', view.color || '#8B92A8');
    body.querySelector('.val-preview-close').addEventListener('click', closeValItemPreview);
    el('valItemPreviewOverlay').style.display = 'flex';
    // remember where focus came from so closing puts it back on the tile — otherwise a keyboard
    // user lands at the top of the document and has to tab all the way back into the grid
    valPreviewReturnFocus = document.activeElement;
    body.querySelector('.val-preview-close').focus();
  }
  function closeValItemPreview(){
    el('valItemPreviewOverlay').style.display = 'none';
    if(valPreviewReturnFocus && document.contains(valPreviewReturnFocus)) valPreviewReturnFocus.focus();
    valPreviewReturnFocus = null;
  }
  el('valItemPreviewOverlay').addEventListener('click', e=>{
    if(e.target === el('valItemPreviewOverlay')) closeValItemPreview();
  });
  document.addEventListener('keydown', e=>{
    if(e.key === 'Escape' && el('valItemPreviewOverlay').style.display === 'flex') closeValItemPreview();
  });

  // Tiles are rebuilt wholesale by innerHTML on every render, so the click handlers are delegated
  // to the (never-replaced) container elements and look their item back up by uuid — binding per
  // tile wouldn't survive a re-render.
  el('valStoreCard').addEventListener('click', e=>{
    // The featured card's tab strip. It sits *outside* the card's own <button> (nesting one button
    // in another is invalid, and the tabs would swallow the clicks that open the contents), so it
    // never matches the [data-preview-kind] lookup below and has to be handled first.
    const tab = e.target.closest('[data-bundle-tab]');
    if(tab){
      valBundleTabUuid = tab.dataset.bundleTab;
      // choosing a bundle by hand ends the 10s carousel for this page load — see
      // startValBundleRotate(); rotating away from the one you just picked is the one thing this
      // animation must never do
      valBundleAutoStop = true;
      stopValBundleRotate();
      renderValFeaturedBundle();
      // focus follows the tab you just pressed — the strip is rebuilt by that redraw, so the
      // element under the pointer is a different node and a keyboard user would otherwise be
      // dropped back to the top of the document
      const again = el('valStoreCard').querySelector('[data-bundle-tab="'+CSS.escape(valBundleTabUuid)+'"]');
      if(again) again.focus();
      return;
    }
    const tile = e.target.closest('[data-preview-kind]');
    if(!tile) return;
    const ds = (state.valorant.dailyStores||{})[tile.dataset.previewLabel] || {};
    const uuid = tile.dataset.previewUuid;
    if(tile.dataset.previewKind === 'skin'){
      const it = (ds.items||[]).find(x=>x.uuid===uuid);
      if(!it) return;
      const rarity = valSkinRarityInfo(it.price);
      openValItemPreview({
        name: it.name,
        subtitle: rarity.name+' Edition · '+(parseInt(it.price,10)||0).toLocaleString()+' VP',
        color: rarity.color,
        imageUrl: it.imageUrl,
        vpCost: it.price,
        accountLabel: tile.dataset.previewLabel,
      });
    } else if(tile.dataset.previewKind === 'bundle'){
      // by uuid first, by position only as the fallback for records written before bundles carried
      // one — with two banners on screen, position alone opens the other one's contents whenever
      // Riot reorders the list between checks
      const bundles = valStoreBundles(ds);
      const b = (uuid && bundles.find(x=>x.uuid === uuid)) || bundles[parseInt(tile.dataset.previewIdx,10) || 0];
      if(!b) return;
      // the paid total, not the base one — this feeds the top-up calculator below the art, which
      // was planning a purchase against a price the bundle doesn't charge. It stays the *full*
      // bundle price even when part of the bundle is already owned: the breakdown says what the
      // new content works out at, but the till still asks for this number.
      const pr = valBundlePricing(b);
      // whose wallet and wishlist this is about — the account being viewed, not the one the
      // bundle record was read from. `ds` above stays keyed by the latter, which is the only
      // store holding the contents. See valBundleViewLabel().
      const label = valBundleViewLabel(tile.dataset.previewLabel);
      const own = valBundleOwnership(b, valBundleOwnerLabel());
      const bws = valBundleWholesaleText(b);
      openValItemPreview({
        name: b.name,
        subtitle: ['Featured Bundle',
          pr.now ? pr.now.toLocaleString()+' VP'+(pr.was ? ' (was '+pr.was.toLocaleString()+', −'+pr.off+'%)' : '') : '',
          valStoreTimeLeft(ds.checkedAt, b.remainingSeconds),
          bws ? bws.chip : ''].filter(Boolean).join(' · '),
        color: '#F0D449',
        imageUrl: b.imageUrl,
        // the wishlist and owned flags are resolved here rather than inside the preview, which has
        // no idea which account's list or collection applies
        items: (b.items||[]).map(it => ({
          ...it,
          _wished: valWishlistMatchesForItem(it.name, label).length > 0,
          _owned: !!(own && own.names.has((it.name||'').trim().toLowerCase())),
        })),
        breakdown: valBundleBreakdownHtml(own, pr),
        itemsNote: bws
          ? (bws.bundleOnly
              ? 'Sold as a whole bundle — these have no individual price, so the only way to get one is to buy all of them.'
              : 'Each of these can also be bought on its own at the price shown.')
          : '',
        vpCost: pr.now,
        accountLabel: label,
      });
    } else if(tile.dataset.previewKind === 'night'){
      const it = ((ds.nightMarket && ds.nightMarket.offers)||[]).find(x=>x.uuid===uuid);
      if(!it) return;
      const was = parseInt(it.price,10)||0, now = parseInt(it.discountPrice,10)||0;
      openValItemPreview({
        name: it.name,
        subtitle: ['Night Market', it.discountPercent ? '-'+it.discountPercent+'%' : '',
                   now ? now.toLocaleString()+' VP' : '', was ? 'was '+was.toLocaleString() : '']
                  .filter(Boolean).join(' · '),
        color: VAL_NIGHT_COLOR,
        imageUrl: it.imageUrl,
        // what you'd actually pay, not the pre-discount price
        vpCost: now || was,
        accountLabel: tile.dataset.previewLabel,
      });
    } else if(tile.dataset.previewKind === 'identity'){
      // the equipped player card — same three crops as a player card bought from the accessory
      // shop, so it reuses the same `art` shape and gets the same side-by-side layout
      const id = ds.identity;
      if(!id) return;
      openValItemPreview({
        name: id.cardName,
        subtitle: ['Equipped Player Card', id.level ? 'Level '+id.level : ''].filter(Boolean).join(' · '),
        color: VAL_ACCESSORY_TYPE_COLORS['Player Card'],
        imageUrl: id.cardSmall,
        art: { wide: id.cardWide, large: id.cardLarge, small: id.cardSmall },
      });
    } else {
      const ac = (ds.accessories||[]).find(x=>x.uuid===uuid);
      if(!ac) return;
      openValItemPreview({
        name: ac.name,
        subtitle: (ac.type||'Accessory')+' · '+(parseInt(ac.price,10)||0).toLocaleString()+' KC',
        color: valAccessoryTypeColor(ac.type),
        imageUrl: ac.imageUrl,
        text: ac.text,
        art: ac.art,
      });
    }
  });
  el('valOwnedSkinsList').addEventListener('click', e=>{
    const tile = e.target.closest('[data-preview-kind]');
    if(!tile) return;
    const os = (state.valorant.ownedSkins||{})[tile.dataset.previewLabel] || {};
    const s = (os.skins||[]).find(x=>x.uuid===tile.dataset.previewUuid);
    if(!s) return;
    openValItemPreview({
      name: s.name,
      subtitle: [s.weaponType, tierDisplayName(s.tierName)].filter(Boolean).join(' · '),
      color: valSkinTierColor(s.tierName),
      imageUrl: s.imageUrl,
    });
  });

  /* ---- Store / Owned Skins switch above the store. The two shops (daily VP skins, weekly Kingdom
     Credit accessories) are one purchase decision and now stack in the same column under their own
     section headers; what's worth flipping between is that whole store and the collection you
     already own, which is the other thing keyed to the account switcher. Persisted, so the tab
     reopens on whichever pane you last looked at. Each pane's render function owns its own card's
     visibility — renderValorantStore() the store card, renderValOwnedSkins() the owned-skins card
     — so nothing here has to know which elements belong to which. ---- */
  // Owned mode is conditional on there being *some* local-helper data, because with none the
  // toggle is hidden — a persisted 'owned' would then strand a first-time user on an empty card
  // with no control to get back to the store's "run these scripts" setup message.
  function valStoreHasAnyData(){
    return !!(Object.keys(state.valorant.dailyStores||{}).length || Object.keys(state.valorant.ownedSkins||{}).length);
  }
  function valStoreOwnedMode(){ return state.valorant.storeMode === 'owned' && valStoreHasAnyData(); }
  function renderValStoreModeToggle(){
    const owned = valStoreOwnedMode();
    el('valStoreModeBtnStore').classList.toggle('active', !owned);
    el('valStoreModeBtnOwned').classList.toggle('active', owned);
  }
  el('valStoreModeToggle').addEventListener('click', e=>{
    const btn = e.target.closest('[data-storemode]');
    if(!btn) return;
    state.valorant.storeMode = btn.dataset.storemode;
    save(); renderValStoreModeToggle(); renderValorantStore(); renderValOwnedSkins();
  });

  function renderValorantStore(){
    const wrap = el('valStoreCard'); if(!wrap) return;
    const unavailable = usingClaudeStorage || !supabaseConfigured;
    el('valStoreUnavailable').style.display = unavailable ? 'block' : 'none';
    // the pane stays visible here even with no store to show: the wishlist column lives inside it
    // and is editable in this mode, which is how it behaved before the toggle picked panes
    if(unavailable){ wrap.innerHTML = ''; el('valStoreModeToggle').style.display = 'none'; el('valStorePane').style.display = ''; return; }
    renderValStoreModeToggle();
    // the store card carries the wishlist column beside it, so the whole card is the "Store" pane
    el('valStorePane').style.display = valStoreOwnedMode() ? 'none' : '';

    const stores = state.valorant.dailyStores || {};
    const allLabels = Object.keys(stores);
    // The toggle also reaches Owned Skins, so owned data alone is enough to justify showing it —
    // gating purely on store data would strand the owned-skins pane behind a hidden control.
    el('valStoreModeToggle').style.display = valStoreHasAnyData() ? 'inline-flex' : 'none';
    if(valStoreOwnedMode()) return; // pane is hidden; nothing below would be seen
    if(!allLabels.length){
      wrap.innerHTML = '<div class="empty val-store-empty">No store data yet — run <code>scripts/valorant-login.mjs</code> then <code>scripts/valorant-check-store.mjs</code> locally (see README.md "Setup").</div>';
      return;
    }
    // the account switcher under the store doubles as a filter here — pick one account to show
    // just its store, or "All accounts" (empty selection) to show every tracked account stacked.
    const selected = state.valorant.selectedStoreLabel;
    const labels = (selected && allLabels.includes(selected)) ? [selected] : allLabels.slice();

    // in the "All accounts" view, surface whichever account currently has a wishlisted skin in
    // its store first, so a hit isn't buried below accounts you have no particular interest in —
    // stable sort keeps everything else in its existing order.
    if(labels.length > 1){
      const hasWishMatch = label =>
        valOfferedItems(stores[label]).some(it => valWishlistMatchesForItem(it.name, label).length > 0);
      labels.sort((a,b) => (hasWishMatch(b)?1:0) - (hasWishMatch(a)?1:0));
    }

    // Built from allLabels, not `labels`: it's the same bundle for every account, so filtering the
    // view down to one account shouldn't be able to hide it.
    const bundleHtml = valFeaturedBundleHtml(stores, allLabels);

    wrap.innerHTML = bundleHtml + labels.map(label=>{
      const ds = stores[label] || {};
      const hdrHtml = valStoreHeader(label, ds);
      if(ds.error){
        // an expired session is the one store error you can actually fix from here, so the button
        // is offered for that case only — a Riot outage shouldn't invite a pointless re-login.
        // isSessionError() in scripts/valorant-lib.mjs is a copy of this test, and decides when the
        // daily store check opens Riot's sign-in page and pushes to your phone — change one,
        // change both.
        // escapeHtml() round-trips through textContent and so leaves double quotes alone; an
        // account label going into an attribute needs them handled here.
        const canRelogin = /expired|invalid|incomplete/i.test(ds.error);
        const reloginBtn = canRelogin
          ? '<button class="btn btn-ghost btn-sm val-relogin-btn" data-val-relogin="'+escapeHtml(label).replace(/"/g,'&quot;')+'">🔑 Re-login</button>'
          : '';
        return '<div class="val-store-account val-store-account-error">'+hdrHtml+'<div class="val-err"><span aria-hidden="true">⚠</span> '+escapeHtml(ds.error)+reloginBtn+'</div></div>';
      }
      if(!ds.checkedAt){
        return '<div class="val-store-account val-store-account-empty">'+hdrHtml+'<div class="val-peak-note">No store data yet — run scripts/valorant-check-store.mjs locally (see README.md "Setup").</div></div>';
      }
      // Every shop this account has open, stacked, each under its own header carrying its own
      // countdown — they refresh on completely different clocks (daily VP, weekly Kingdom Credits,
      // and a night market that runs for a couple of weeks an act), which is exactly what a reader
      // needs side by side to decide what to spend on. Daily Offers always leads. The night market
      // used to, on the grounds that it's the one that won't be there next month, but it's also
      // the one that doesn't change for two weeks: six full-size tiles on top every day meant the
      // four that DID change sat below a wall of skins already seen, as a part-filled row under a
      // full one. So it follows the daily grid as a smaller single-row strip (.val-night-grid).
      let html = '';

      const items = ds.items || [];
      html += valStoreSectionHdr('Daily Offers', valStoreTimeLeft(ds.checkedAt, ds.itemsRemainingSeconds), true);
      html += '<div class="val-store-grid">';
      items.forEach(it=>{
        const isWish = valWishlistMatchesForItem(it.name, label).length > 0;
        const rarity = valSkinRarityInfo(it.price);
        html += '<button type="button" class="val-store-item'+(isWish?' wishlist-match':'')+'" style="--rarity-color:'+rarity.color+';"'
          + ' data-preview-kind="skin" data-preview-label="'+escapeHtml(label)+'" data-preview-uuid="'+escapeHtml(it.uuid||'')+'"'
          + ' data-tile-title="'+escapeHtml(it.name+' — '+rarity.name+' Edition — click to enlarge')+'">'
          + (isWish ? '<span class="val-store-item-wish-badge" title="On your wishlist"><span aria-hidden="true">★</span></span>' : '')
          + '<span class="val-store-item-img">'+(it.imageUrl ? '<img loading="lazy" decoding="async" src="'+escapeHtml(it.imageUrl)+'" alt="">' : '')+'</span>'
          + '<span class="val-store-item-footer">'
          + '<span class="val-store-item-name">'+escapeHtml(it.name)+'</span>'
          + '<span class="val-store-item-price" title="Valorant Points">'+(parseInt(it.price,10)||0).toLocaleString()+'</span>'
          + '</span></button>';
      });
      html += '</div>';

      const nm = ds.nightMarket;
      if(nm && (nm.offers||[]).length){
        html += valStoreSectionHdr('Night Market', valStoreTimeLeft(ds.checkedAt, nm.remainingSeconds));
        html += '<div class="val-store-grid val-night-grid">';
        nm.offers.forEach(o=>{
          const isWish = valWishlistMatchesForItem(o.name, label).length > 0;
          const was = parseInt(o.price,10)||0, now = parseInt(o.discountPrice,10)||0;
          const off = parseInt(o.discountPercent,10)||0;
          html += '<button type="button" class="val-store-item val-night-item'+(isWish?' wishlist-match':'')+'" style="--rarity-color:'+VAL_NIGHT_COLOR+';"'
            + ' data-preview-kind="night" data-preview-label="'+escapeHtml(label)+'" data-preview-uuid="'+escapeHtml(o.uuid||'')+'"'
            + ' data-tile-title="'+escapeHtml(o.name+' — Night Market'+(off?' −'+off+'%':'')+(was?' — was '+was.toLocaleString()+' VP':'')+' — click to enlarge')+'">'
            + (off ? '<span class="val-night-discount">−'+off+'%</span>' : '')
            + (isWish ? '<span class="val-store-item-wish-badge" title="On your wishlist"><span aria-hidden="true">★</span></span>' : '')
            + '<span class="val-store-item-img">'+(o.imageUrl ? '<img loading="lazy" decoding="async" src="'+escapeHtml(o.imageUrl)+'" alt="">' : '')+'</span>'
            + '<span class="val-store-item-footer">'
            + '<span class="val-store-item-name">'+escapeHtml(o.name)+'</span>'
            + '<span class="val-store-item-price" title="Valorant Points">'+(now||was).toLocaleString()+'</span>'
            + '</span></button>';
        });
        html += '</div>';
      }

      // accessory shop (Kingdom Credits — sprays/buddies/cards/titles, weekly rotation). Absent
      // from stores checked before this was added, so an older dailyStores entry shows the
      // re-check note under the header until its next check fills this in.
      const accessories = ds.accessories || [];
      html += valStoreSectionHdr('Accessories', valStoreTimeLeft(ds.checkedAt, ds.accessoriesRemainingSeconds));
      if(!accessories.length){
        html += '<div class="val-peak-note">No accessory offers in this store check — re-run scripts/valorant-check-store.mjs locally (checks from before accessory support don\'t include them).</div>';
      } else {
        html += '<div class="val-store-grid val-accessory-grid">';
        accessories.forEach(ac=>{
          const color = valAccessoryTypeColor(ac.type);
          const isWish = valWishlistMatchesForItem(ac.name, label).length > 0;
          const title = ac.name + (ac.type ? ' — ' + ac.type : '') + (isWish ? ' — on your wishlist' : '') + ' — click to enlarge';
          html += '<button type="button" class="val-store-item val-accessory-item'+(isWish?' wishlist-match':'')+'" style="--rarity-color:'+color+';"'
            + ' data-preview-kind="accessory" data-preview-label="'+escapeHtml(label)+'" data-preview-uuid="'+escapeHtml(ac.uuid||'')+'"'
            + ' data-tile-title="'+escapeHtml(title)+'">'
            + (isWish ? '<span class="val-store-item-wish-badge" title="On your wishlist"><span aria-hidden="true">★</span></span>' : '')
            + '<span class="val-accessory-type" style="background:'+color+';">'+escapeHtml(ac.type||'Accessory')+'</span>'
            + '<span class="val-store-item-img">'
            + (ac.imageUrl
                ? '<img loading="lazy" decoding="async" src="'+escapeHtml(ac.imageUrl)+'" alt="'+escapeHtml(ac.name)+'">'
                // player titles have no art at all — show the actual in-game tag text instead
                : '<span class="val-accessory-text">'+escapeHtml(ac.text || ac.name)+'</span>')
            + '</span>'
            + '<span class="val-store-item-footer">'
            + '<span class="val-store-item-name">'+escapeHtml(ac.name)+'</span>'
            + '<span class="val-store-item-price kc" title="Kingdom Credits">'+(parseInt(ac.price,10)||0).toLocaleString()+'</span>'
            // </span>, not </div>: a stray </div> here closed the grid container itself (a <button>
            // isn't a scoping element for a div end tag), so every tile after the first was parsed
            // as a sibling of the grid instead of a cell in it — which is why the accessory shop
            // rendered as a column of full-width cards no matter what the grid rules said
            + '</span></button>';
        });
        html += '</div>';
      }
      return '<div class="val-store-account">'+hdrHtml+html+'</div>';
    }).join('');
    applyValTileTitles(wrap);
    // the featured card's DD:HH:MM:SS counts down on its own from here — see the comment on
    // valBundleClockTimer for why this can't be a re-render
    startValBundleClocks();
    // and the card cycles between the running bundles every 10s, unless a tab has been picked
    startValBundleRotate();
  }

  // Tooltip text is carried as data-tile-title and applied as a property here rather than being
  // interpolated into a title="…" attribute above: escapeHtml() intentionally leaves double quotes
  // alone, so a skin name containing one would otherwise escape its own attribute.
  function applyValTileTitles(root){
    root.querySelectorAll('[data-tile-title]').forEach(tileEl=>{
      tileEl.title = tileEl.dataset.tileTitle;
      // only buttons get an accessible name from this — aria-label on a plain <span> is ignored
      if(tileEl.tagName === 'BUTTON') tileEl.setAttribute('aria-label', tileEl.dataset.tileTitle);
    });
  }

  // Same tier -> color mapping the store already uses for its price-band rarity flash
  // (valSkinRarityInfo above), just keyed by the real tier name coming back from
  // checkAccountOwnedSkins() instead of guessed from a price (owned skins aren't for sale, so
  // there's no price to guess from). Matched by substring, case-insensitive, highest tier first —
  // same "don't trust the exact shape" posture as resolveTierRank() in valorant-lib.mjs, in case
  // Riot's actual tier name has extra decoration text (e.g. "Deluxe Edition") around the word.
  const VAL_TIER_COLOR_ORDER = ['Select','Deluxe','Premium','Exclusive','Ultra'];
  const VAL_TIER_COLORS = { Ultra:'#F0D449', Exclusive:'#F0954B', Premium:'#E058CF', Deluxe:'#2FBE7A', Select:'#4B9EF0' };
  function valSkinTierColor(tierName){
    const s = (tierName||'').toLowerCase();
    for(let i=VAL_TIER_COLOR_ORDER.length-1;i>=0;i--){
      if(s.includes(VAL_TIER_COLOR_ORDER[i].toLowerCase())) return VAL_TIER_COLORS[VAL_TIER_COLOR_ORDER[i]];
    }
    return '#9CA6AF';
  }
  // Riot's actual tier name comes back as e.g. "Ultra Edition", not just "Ultra" — fine for the
  // substring match above, but "Ultra Edition" as a badge/label reads noisy and crowds out the
  // skin name in the card footer. Strips it for anywhere the tier name is shown to the user.
  function tierDisplayName(tierName){
    return (tierName||'').replace(/\s*edition\s*$/i, '').trim() || 'Unknown';
  }

  // Default weapon-type grouping/sort order, per user preference — not the in-game buy-menu
  // order. Anything valorant-api.com returns that isn't in this list (shouldn't happen, but the
  // category string is reverse engineered like everything else Riot-side here) sorts after all
  // of these, alphabetically.
  const VAL_WEAPON_TYPE_ORDER = ['Melee','Rifle','Sniper','SMG','Sidearm','Shotgun','Heavy'];
  function weaponTypeRank(weaponType){
    const i = VAL_WEAPON_TYPE_ORDER.indexOf(weaponType);
    return i === -1 ? VAL_WEAPON_TYPE_ORDER.length : i;
  }
  // Ascending price/rarity order, used only to order the tier filter chips — sort itself uses
  // each skin's own tierRank from checkAccountOwnedSkins().
  const VAL_TIER_ORDER = ['Standard','Select','Deluxe','Premium','Exclusive','Ultra'];
  function tierOrderRank(tierName){
    const i = VAL_TIER_ORDER.indexOf(tierName);
    return i === -1 ? VAL_TIER_ORDER.length : i;
  }

  /* ---- owned skins: written by the "🎨 Check Owned Skins" local-helper action (see
     checkAccountOwnedSkins() in scripts/valorant-lib.mjs) into state.valorant.ownedSkins, keyed
     by account label same as dailyStores — every weapon skin the account owns, with its content
     tier and weapon type. Rendered as its own account-style section (same header/grid look as
     the store above), collapsible, filterable by tier/weapon type, and follows the same
     account-switcher selection; shows nothing useful for "All accounts" since there's no single
     list to render, same as the wishlist. ---- */
  let valOwnedSkinsSort = 'tier-desc'; // not persisted — resets to a sensible default each page load
  let valOwnedSkinsTierExclude = new Set(); // tier names currently hidden — not persisted
  let valOwnedSkinsTypeExclude = new Set(); // weapon types currently hidden — not persisted

  el('valOwnedSkinsSortSelect').addEventListener('change', ()=>{
    valOwnedSkinsSort = el('valOwnedSkinsSortSelect').value;
    renderValOwnedSkins();
  });
  // Delegated (chips are regenerated on every render, so binding to each one directly wouldn't
  // survive a re-render) — toggles that one value's membership in the relevant exclude set.
  el('valOwnedSkinsTierFilters').addEventListener('click', e=>{
    const btn = e.target.closest('[data-tier]'); if(!btn) return;
    const t = btn.dataset.tier;
    if(valOwnedSkinsTierExclude.has(t)) valOwnedSkinsTierExclude.delete(t); else valOwnedSkinsTierExclude.add(t);
    renderValOwnedSkins();
  });
  el('valOwnedSkinsTypeFilters').addEventListener('click', e=>{
    const btn = e.target.closest('[data-weapon-type]'); if(!btn) return;
    const t = btn.dataset.weaponType;
    if(valOwnedSkinsTypeExclude.has(t)) valOwnedSkinsTypeExclude.delete(t); else valOwnedSkinsTypeExclude.add(t);
    renderValOwnedSkins();
  });

  // Builds one filter-chip row: a small uppercase label plus one toggle chip per distinct value
  // present in `values` (in `order` order) — a chip reads as "on" (shown) unless its value is in
  // `excludeSet`. Hides the whole row (returns '') if there's nothing to usefully filter by.
  function ownedSkinsFilterRowHtml(label, values, order, excludeSet, dataAttr){
    const present = [...new Set(values)].sort((a,b)=> order(a) - order(b));
    if(present.length < 2) return '';
    return '<span class="val-owned-skins-filter-label">'+escapeHtml(label)+'</span>'
      + present.map(v=> '<button type="button" class="chart-zoom-btn'+(excludeSet.has(v)?'':' active')+'" data-'+dataAttr+'="'+escapeHtml(v)+'">'+escapeHtml(v)+'</button>').join('');
  }

  function renderValOwnedSkins(){
    const card = el('valOwnedSkinsCard'); if(!card) return;
    const unavailable = usingClaudeStorage || !supabaseConfigured;
    // the second pane of the Store / Owned Skins toggle — hidden whenever the store is showing
    if(unavailable || !valStoreOwnedMode()){ card.style.display = 'none'; return; }
    card.style.display = 'block';

    const label = state.valorant.selectedStoreLabel;
    const noAccEl = el('valOwnedSkinsNoAccount');
    const errEl = el('valOwnedSkinsErr');
    const infoEl = el('valOwnedSkinsInfo');
    const toolbarEl = el('valOwnedSkinsToolbar');
    const tierFiltersEl = el('valOwnedSkinsTierFilters');
    const typeFiltersEl = el('valOwnedSkinsTypeFilters');
    const filteredEmptyEl = el('valOwnedSkinsFilteredEmpty');
    const listEl = el('valOwnedSkinsList');
    el('valOwnedSkinsSortSelect').value = valOwnedSkinsSort;

    function showOnly(which){
      noAccEl.style.display = which==='noacc' ? 'block' : 'none';
      errEl.style.display = which==='err' ? 'block' : 'none';
      infoEl.style.display = which==='info' ? 'block' : 'none';
      toolbarEl.style.display = which==='list' ? 'flex' : 'none';
      if(which !== 'list'){ tierFiltersEl.style.display = 'none'; typeFiltersEl.style.display = 'none'; filteredEmptyEl.style.display = 'none'; }
      listEl.style.display = which==='list' ? '' : 'none';
    }

    if(!label){
      showOnly('noacc');
      el('valOwnedSkinsChecked').style.display = 'none';
      el('valOwnedSkinsCount').textContent = '';
      return;
    }

    const os = (state.valorant.ownedSkins||{})[label];
    const checkedEl = el('valOwnedSkinsChecked');
    if(!os || (!os.checkedAt && !os.error)){
      showOnly('info');
      // the daily valorant-check-store.mjs run refreshes this too, after each successful store check
      infoEl.textContent = 'No owned-skins data yet — the daily store check fills this in, or click "🎨 Check Owned Skins" in Settings → Valorant Local Helper to fetch it now.';
      checkedEl.style.display = 'none';
      el('valOwnedSkinsCount').textContent = '';
      return;
    }
    if(os.error){
      showOnly('err');
      errEl.innerHTML = '<span aria-hidden="true">⚠</span> '+escapeHtml(os.error);
      checkedEl.style.display = 'none';
      el('valOwnedSkinsCount').textContent = '';
      return;
    }

    checkedEl.style.display = os.checkedAt ? 'inline' : 'none';
    if(os.checkedAt) checkedEl.innerHTML = 'Checked '+escapeHtml(valTimeAgo(os.checkedAt));
    if(os.checkedAt) checkedEl.title = escapeHtml(fmtDate(os.checkedAt));

    const allSkins = os.skins || [];
    if(!allSkins.length){
      showOnly('info');
      infoEl.textContent = 'No skins found for this account.';
      el('valOwnedSkinsCount').textContent = '';
      return;
    }

    showOnly('list');
    tierFiltersEl.innerHTML = ownedSkinsFilterRowHtml('Tier', allSkins.map(s=>tierDisplayName(s.tierName)), tierOrderRank, valOwnedSkinsTierExclude, 'tier');
    tierFiltersEl.style.display = tierFiltersEl.innerHTML ? 'flex' : 'none';
    typeFiltersEl.innerHTML = ownedSkinsFilterRowHtml('Weapon', allSkins.map(s=>s.weaponType||'Other'), weaponTypeRank, valOwnedSkinsTypeExclude, 'weapon-type');
    typeFiltersEl.style.display = typeFiltersEl.innerHTML ? 'flex' : 'none';

    const skins = allSkins.filter(s=> !valOwnedSkinsTierExclude.has(tierDisplayName(s.tierName)) && !valOwnedSkinsTypeExclude.has(s.weaponType||'Other'));
    if(valOwnedSkinsSort === 'name') skins.sort((a,b)=> a.name.localeCompare(b.name));
    else if(valOwnedSkinsSort === 'weapon') skins.sort((a,b)=> weaponTypeRank(a.weaponType) - weaponTypeRank(b.weaponType) || (b.tierRank??-1) - (a.tierRank??-1) || a.name.localeCompare(b.name));
    else if(valOwnedSkinsSort === 'tier-asc') skins.sort((a,b)=> (a.tierRank??-1) - (b.tierRank??-1) || a.name.localeCompare(b.name));
    else skins.sort((a,b)=> (b.tierRank??-1) - (a.tierRank??-1) || a.name.localeCompare(b.name));

    el('valOwnedSkinsCount').textContent = String(skins.length)+(skins.length!==allSkins.length ? ' / '+allSkins.length : '');
    filteredEmptyEl.style.display = skins.length ? 'none' : 'block';
    listEl.style.display = skins.length ? '' : 'none';
    listEl.innerHTML = skins.map(s=>{
      const color = valSkinTierColor(s.tierName);
      const sub = [s.weaponType, tierDisplayName(s.tierName)].filter(Boolean).join(' — ');
      return '<button type="button" class="val-store-item" style="--rarity-color:'+color+';"'
        + ' data-preview-kind="owned" data-preview-label="'+escapeHtml(label)+'" data-preview-uuid="'+escapeHtml(s.uuid||'')+'"'
        + ' data-tile-title="'+escapeHtml(s.name+(sub?' — '+sub:'')+' — click to enlarge')+'">'
        + '<span class="val-store-item-img">'+(s.imageUrl ? '<img loading="lazy" decoding="async" src="'+escapeHtml(s.imageUrl)+'" alt="">' : '')+'</span>'
        + '<span class="val-store-item-footer">'
        + '<span class="val-store-item-name">'+escapeHtml(s.name)+'</span>'
        + '</span></button>';
    }).join('');
    applyValTileTitles(listEl);
  }

  /* ---- Local Helper: talks to scripts/valorant-local-server.mjs running on this machine, so
     the "Check Store Now" / "+ Add Account" buttons below can trigger the same store check /
     session-cookie save that valorant-check-store.mjs / valorant-login.mjs do from a terminal —
     see README.md for why logging in itself still has to happen in your own normal browser
     first (Riot's bot detection rejects automation-driven login attempts). Connection state
     (valLocalStatus) is intentionally not persisted: it only describes whatever's listening on
     *this* browser's localhost right now. ---- */
  const VAL_LOCAL_DEFAULT_URL = 'http://127.0.0.1:8787';
  let valLocalStatus = { connected:false, accounts:[], busy:false, busyMsg:'' };

  function valLocalUrl(){
    return (state.valorant.localServerUrl || VAL_LOCAL_DEFAULT_URL).replace(/\/+$/,'');
  }
  function showValLocalErr(msg, targetId){
    const e2 = el(targetId || 'valSettingsLocalErr');
    if(!e2) return;
    e2.textContent = msg;
    e2.style.display = 'block';
  }

  async function pollValLocalStatus(){
    try{
      const res = await fetch(valLocalUrl()+'/status');
      if(!res.ok) throw new Error('bad status');
      const json = await res.json();
      valLocalStatus.connected = true;
      valLocalStatus.accounts = Array.isArray(json.accounts) ? json.accounts : [];
      // A login window belongs to the machine, not to this page — reloading mid-sign-in, or
      // opening the tab in a second window, must find the one that's already open rather than
      // offer a button that would only be refused.
      adoptValLoginWindow(json.loginWindow);
      valLocalStatus.signInExtension = !!json.signInExtension;
      if(json.signInWaiting) adoptValSignIn();
      // a sign-in the daily check asked for finished while this page was open
      const checks = json.signInChecks || 0;
      const landed = valLocalStatus.signInChecks !== undefined && checks > valLocalStatus.signInChecks;
      valLocalStatus.signInChecks = checks;
      if(landed && !valSignIn.active) load();
    }catch(e){
      valLocalStatus.connected = false;
      valLocalStatus.accounts = [];
    }
    renderValLocalPanel();
    renderValHelperPower();
    // the helper appearing/disappearing is what starts or stops the live poll loop
    renderValLive();
    // ...and the TFT lobby card, which polls the same helper through POST /tft-live. Called from
    // here rather than left to renderTft() because nothing else re-renders that tab while you sit
    // on it, so starting the helper would otherwise leave the card saying "not running" until you
    // navigated away and back. Guarded because valorant.js parses before tft.js defines it.
    if(typeof renderTftLobby === 'function') renderTftLobby();
  }

  /* ---- Start / Stop the helper from the app ------------------------------------
     The two directions are not symmetrical and cannot be made so. Stop is an ordinary request:
     the helper is listening, so POST /shutdown reaches it. Start cannot be a request at all —
     by then nothing is listening — so it hands off to the `p25helper://` URL protocol, which
     Windows resolves to scripts/valorant-local-server.vbs. That handler has to be registered once
     (scripts/helper-protocol.mjs); it is deliberately registered WITHOUT %1, so nothing from the
     URL reaches the process and the hand-off is a doorbell rather than a parameterised call.

     Neither button can confirm anything by itself: the protocol hand-off gives the page no result
     (the browser may even have asked the user first), and a shutdown closes the socket that would
     have reported it. So both fall through to the same test — poll /status until it flips. That
     poll is also the only way to notice the handler isn't registered, which is why the setup note
     is shown by a timeout rather than by feature detection. */
  const VAL_HELPER_PROTOCOL = 'p25helper://start';
  /* Bounded by wall-clock, not by a probe count: a fetch to a port with nothing on it costs
     Chrome ~2s to give up on, so a fixed number of tries stretched this to ~24s of the button
     saying "Starting…". 15s is a browser prompt plus node's startup; overshooting it is not
     fatal, because a helper that appears afterwards is still picked up by the background
     status poll and clears the note (see renderValHelperPower). */
  const VAL_HELPER_WAIT_MS = 15000;
  let valHelperBusy = '';             // '' | 'starting' | 'stopping'
  let valHelperShowSetupHint = false; // set by a hand-off that produced no helper

  /* Poll /status faster than the 15s background loop until it reports `want`, so a click feels
     like it did something. Neither button can confirm its own result — the protocol hand-off
     returns nothing to the page, and a shutdown closes the socket that would have reported it —
     so this is the actual verdict for both. Resolves false on timeout; the caller decides what
     that means. */
  async function waitForHelper(want){
    const deadline = Date.now() + VAL_HELPER_WAIT_MS;
    while(Date.now() < deadline){
      await new Promise(r=> setTimeout(r, 700));
      await pollValLocalStatus();
      if(!!valLocalStatus.connected === want) return true;
    }
    return false;
  }

  /* The control renders into every `[data-helper-slot]` on the page rather than owning one fixed
     pair of buttons, because the helper being down is noticed in three different places: Settings,
     the ⓘ modal on the Shop Tracker, and the TFT live-lobby card. Sending someone to Settings to
     switch on the thing the panel in front of them is complaining about is the whole problem this
     solves.

     Slots are markup-only and carry their own variant:
       data-helper-mode="start-only"  renders nothing while the helper is up (the Games tab wants a
                                      way IN, not a Stop button sitting in a game panel's header)
     Buttons are identified by `data-helper-power`, never by id — three copies of one id is invalid
     markup and only the first would ever be wired up — so the clicks are delegated from document
     once, below, instead of listeners being re-attached on every repaint. */
  function valHelperPowerHtml(mode){
    const on = !!valLocalStatus.connected;
    const startOnly = mode === 'start-only';
    if(startOnly && on) return '';       // nothing to offer: it's already running

    const busy = valHelperBusy;
    let html = '';
    if(!on){
      html += '<button class="btn btn-primary btn-sm" type="button" data-helper-power="start"'
        + (busy === 'starting' ? ' disabled' : '') + '>▶ Start helper</button>';
    } else {
      // Stop needs the token, same as every other write route — without one the button could only
      // ever come back 401, so say why rather than failing on click
      const noToken = !state.valorant.localServerToken;
      html += '<button class="btn btn-ghost btn-sm" type="button" data-helper-power="stop"'
        + (busy === 'stopping' || noToken ? ' disabled' : '') + '>■ Stop helper</button>';
    }
    if(startOnly) return html + valHelperSetupNoteHtml();

    let note = '';
    if(busy === 'starting') note = 'Starting… (your browser may ask permission)';
    else if(busy === 'stopping') note = 'Stopping…';
    else if(on && !state.valorant.localServerToken) note = 'Save the token below to enable Stop.';
    if(note) html += '<span class="val-peak-note">' + escapeHtml(note) + '</span>';
    return html + valHelperSetupNoteHtml();
  }

  /* Shown only after a hand-off that produced no helper. The hint can't tell "the protocol isn't
     registered" apart from "you dismissed the browser's permission prompt", so it doesn't claim to
     know which. Held as a flag rather than as a style on one element, so every slot agrees. */
  function valHelperSetupNoteHtml(){
    if(!valHelperShowSetupHint) return '';
    return '<div class="val-peak-note val-helper-setup-note">Nothing started. If your browser didn\'t ask '
      + 'permission, the <code>p25helper://</code> handler isn\'t registered yet — run '
      + '<code>node scripts/helper-protocol.mjs register</code> once on this machine, then try again.</div>';
  }

  function renderValHelperPower(){
    /* The hand-off can outlast waitForHelper()'s window — a browser permission prompt sits there
       until it's answered — so a helper that turns up late retracts the hint itself, rather than
       leaving "nothing started" contradicting the green dot right above it. */
    if(valLocalStatus.connected) valHelperShowSetupHint = false;
    // no loopback server is reachable in this mode at all, so offering to switch one on is a lie
    const unavailable = usingClaudeStorage || !supabaseConfigured;
    document.querySelectorAll('[data-helper-slot]').forEach(slot=>{
      if(unavailable){ slot.style.display = 'none'; slot.innerHTML = ''; return; }
      const html = valHelperPowerHtml(slot.dataset.helperMode || '');
      // an empty slot must not leave its padding/gap behind in a flex row
      slot.style.display = html ? '' : 'none';
      slot.innerHTML = html;
    });
  }

  // Delegated once. Slots are rebuilt on every repaint, so per-button listeners would be re-added
  // (and leak) each time — and the buttons deliberately have no ids to hang them off anyway.
  document.addEventListener('click', e=>{
    const btn = e.target.closest('[data-helper-power]');
    if(!btn || btn.disabled) return;
    if(btn.dataset.helperPower === 'start') startValHelper();
    else stopValHelper();
  });

  /* ---------- read-only sessions and the local helper (js/pin.js) ----------
     The helper isn't storage, so these guards aren't about the shared row — they're about the
     fact that every one of these routes makes something happen on the OWNER'S MACHINE: launching
     or killing a process, renaming saved session files, opening a browser window, replaying a Riot
     session. The helper is loopback-only, but "loopback" is exactly where a guest sitting at that
     laptop is, and its token is in the shared row they can read. So the six action entry points
     below refuse for a read-only session; the read-only routes (/status, /live, /tft-live) are
     left alone, because looking is what a guest is allowed to do. */
  async function startValHelper(){
    if(!appCanWrite()) return; // launches a program on the owner's machine
    if(valHelperBusy) return;
    valHelperBusy = 'starting';
    valHelperShowSetupHint = false;
    renderValHelperPower();
    /* Hand off through a hidden iframe rather than location.href: an unregistered scheme assigned
       to location can leave the page sitting on a failed navigation in some browsers, and this is
       a single-page app that must not be navigated away from. An iframe that fails to load simply
       does nothing. */
    const f = document.createElement('iframe');
    f.style.display = 'none';
    f.src = VAL_HELPER_PROTOCOL;
    document.body.appendChild(f);
    setTimeout(()=>{ try{ f.remove(); }catch(e){} }, 4000);

    const ok = await waitForHelper(true);
    valHelperBusy = '';
    valHelperShowSetupHint = !ok;
    renderValLocalPanel();
    renderValHelperPower();
  }

  async function stopValHelper(){
    if(!appCanWrite()) return; // kills a process on the owner's machine
    if(valHelperBusy) return;
    valHelperBusy = 'stopping';
    renderValHelperPower();
    try{
      await fetch(valLocalUrl()+'/shutdown', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ token: state.valorant.localServerToken })
      });
    }catch(e){
      /* A dropped connection is the EXPECTED outcome here — the server is exiting as it replies,
         and some browsers surface that as a network error even though the request landed. So this
         is never treated as a failure; waitForHelper() below is the actual verdict. */
    }
    await waitForHelper(false);
    valHelperBusy = '';
    renderValLocalPanel();
    renderValHelperPower();
  }

  /* ---- Account switcher: chips, not a dropdown.
     The set is the union of accounts the helper has a session for and accounts that already have
     store or inventory data, so a device without the helper running still shows everything it can
     read. "All" only appears when there's more than one account to combine.
     valSelectedLabel() is the single reader of the current choice — the <select> used to be the
     source of truth for Settings' buttons too, and state was only a mirror of it. ---- */
  function valAccountLabels(){
    return Array.from(new Set([
      ...valLocalStatus.accounts,
      ...Object.keys(state.valorant.dailyStores||{}),
      ...Object.keys(state.valorant.ownedSkins||{}),
    ]));
  }
  // "" means All. A label that has since been deleted falls back to All rather than filtering the
  // store down to an account that no longer exists.
  function valSelectedLabel(){
    const labels = valAccountLabels();
    return labels.includes(state.valorant.selectedStoreLabel) ? state.valorant.selectedStoreLabel : '';
  }

  let valAcctRenaming = '';   // label being renamed, '' when not renaming — not persisted

  function fitValAcctChips(wrap){
    // Only the selected account stays expanded. Every other account is a compact circular
    // player-card button, which keeps the switcher predictable regardless of label length.
    const chips = Array.from(wrap.querySelectorAll('.val-acct-chip:not(.is-all)'));
    chips.forEach(chip=>chip.classList.remove('is-icon-only'));
    chips.forEach(chip=>{
      if(!chip.classList.contains('active')) chip.classList.add('is-icon-only');
    });
  }

  function captureValAcctChipRects(wrap){
    const rects = new Map();
    wrap.querySelectorAll('[data-acct]').forEach(chip=>{
      rects.set(chip.getAttribute('data-acct'), chip.getBoundingClientRect());
    });
    return rects;
  }

  function animateValAcctChipLayout(wrap, before){
    // FLIP animation: render the new selection immediately, then visually move each new chip
    // from its old bounds. It animates the expand/minimize change without delaying the UI state.
    requestAnimationFrame(()=>{
      wrap.querySelectorAll('[data-acct]').forEach(chip=>{
        const oldRect = before.get(chip.getAttribute('data-acct'));
        const newRect = chip.getBoundingClientRect();
        if(!oldRect || !newRect.width || !newRect.height) return;
        const dx = oldRect.left - newRect.left;
        const dy = oldRect.top - newRect.top;
        const sizeChanged = Math.abs(oldRect.width-newRect.width) > .5 || Math.abs(oldRect.height-newRect.height) > .5;
        if(Math.abs(dx) < .5 && Math.abs(dy) < .5 && !sizeChanged) return;
        const timing = { duration:340, easing:'cubic-bezier(.22,1.12,.36,1)' };
        chip.animate([
          { opacity:.82, transform:'translate('+dx+'px,'+dy+'px)' },
          { opacity:1, transform:'translate(0,0)' }
        ], timing);
        // Expansion is revealed from the avatar side instead of scaling the whole chip. That
        // leaves the circular player-card artwork at its natural size throughout.
        if(chip.classList.contains('active') && sizeChanged){
          chip.animate([
            { clipPath:'inset(0 calc(100% - 40px) 0 0 round 999px)' },
            { clipPath:'inset(0 0 0 0 round 999px)' }
          ], timing);
        }
      });
    });
  }

  function renderValAcctSwitcher(){
    const wrap = el('valAcctSwitcher'); if(!wrap) return;
    const renameWrap = el('valAcctRename');
    if(valAcctRenaming){
      wrap.style.display = 'none';
      if(renameWrap) renameWrap.style.display = 'flex';
      return;
    }
    wrap.style.display = 'flex';
    if(renameWrap) renameWrap.style.display = 'none';

    const labels = valAccountLabels();
    const selected = valSelectedLabel();
    const stores = state.valorant.dailyStores || {};
    const stale = valExpiredSessionLabels();
    // counted once for the row: one wishlist entry can match two store items, so count skins
    const wishHits = {};
    valCurrentWishlistMatches().forEach(m=>{
      (wishHits[m.label] || (wishHits[m.label] = new Set())).add(m.wishlistId);
    });

    let html = '';
    if(labels.length > 1){
      html += '<button type="button" role="tab" class="val-acct-chip is-all'+(selected===''?' active':'')+'"'
        + ' aria-selected="'+(selected===''?'true':'false')+'" data-acct="">All</button>';
    }
    html += labels.map(label=>{
      const ds = stores[label] || {};
      // the equipped player card, already fetched by the store check — an account is easier to
      // recognise by its card than by whatever it got called
      const img = ds.identity && (ds.identity.cardSmall || ds.identity.cardWide);
      const hits = wishHits[label] ? wishHits[label].size : 0;
      const isStale = stale.includes(label);
      const active = selected === label;
      // escapeHtml() leaves double quotes alone, so anything going into an attribute needs them
      const attr = escapeHtml(label).replace(/"/g,'&quot;');
      return '<button type="button" role="tab" class="val-acct-chip'+(active?' active':'')+'"'
        + ' aria-selected="'+(active?'true':'false')+'" aria-label="'+attr+'" data-acct="'+attr+'" title="'+attr+'">'
        + (img ? '<img class="val-acct-chip-img" src="'+escapeHtml(img).replace(/"/g,'&quot;')+'" alt="">' : '')
        + '<span class="val-acct-chip-name">'+escapeHtml(label)+'</span>'
        + (hits ? '<span class="val-acct-chip-mark is-wish" aria-hidden="true" title="Wishlisted skin in today\'s store">★</span>' : '')
        + (isStale ? '<span class="val-acct-chip-mark is-stale" aria-hidden="true" title="Session needs re-login">⚠</span>' : '')
        + '</button>';
    }).join('');
    if(selected){
      html += '<button type="button" class="val-acct-edit" id="valAcctEditBtn"'
        + ' title="Rename this account" aria-label="Rename this account"><span aria-hidden="true">✎</span></button>';
    }
    wrap.innerHTML = html;
    requestAnimationFrame(()=>fitValAcctChips(wrap));
  }

  function startValAcctRename(){
    const label = valSelectedLabel(); if(!label) return;
    valAcctRenaming = label;
    renderValAcctSwitcher();
    const input = el('valAcctRenameInput');
    input.value = label;
    input.focus();
    input.select();
  }
  function cancelValAcctRename(){
    valAcctRenaming = '';
    renderValAcctSwitcher();
  }

  // The label is the key in five places: the helper's session file, the widget's snapshot file,
  // and dailyStores / ownedSkins / wishlist in the shared row (plus live.label, which pins an
  // account for Live Match). The helper owns the two files; everything else moves here and rides
  // out on the next save().
  async function commitValAcctRename(){
    // a rename is a migration across five places (see CLAUDE.md), two of them files on the machine
    if(!appCanWrite()){ showValLocalErr('This session is read-only — accounts can’t be renamed.', 'valSettingsLocalErr'); return; }
    const from = valAcctRenaming;
    const to = el('valAcctRenameInput').value.trim();
    if(!from) return;
    if(!to){ showValLocalErr('Give the account a name.', 'valSettingsLocalErr'); return; }
    if(to === from){ cancelValAcctRename(); return; }
    if(valAccountLabels().includes(to)){ showValLocalErr('"'+to+'" is already a tracked account.', 'valSettingsLocalErr'); return; }
    if(!valLocalStatus.connected){
      showValLocalErr('Renaming needs the local helper running — it holds the saved session under that name.', 'valSettingsLocalErr');
      return;
    }

    const saveBtn = el('valAcctRenameSaveBtn');
    saveBtn.disabled = true; saveBtn.textContent = 'Renaming…';
    try{
      const res = await fetch(valLocalUrl()+'/rename-account', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ token: state.valorant.localServerToken, from, to })
      });
      const json = await res.json().catch(()=>null);
      if(!res.ok || !json || json.ok===false) throw new Error((json && json.error) || ('Rename failed (HTTP '+res.status+').'));

      // move every per-account bucket. Done after the helper agreed, so a failure there leaves the
      // page's data and the session file agreeing on the old name rather than disagreeing.
      ['dailyStores','ownedSkins','wishlist'].forEach(key=>{
        const bag = state.valorant[key];
        if(bag && Object.prototype.hasOwnProperty.call(bag, from)){
          bag[to] = bag[from];
          delete bag[from];
        }
      });
      if(state.valorant.selectedStoreLabel === from) state.valorant.selectedStoreLabel = to;
      if(state.valorant.live && state.valorant.live.label === from) state.valorant.live.label = to;
      save();

      valAcctRenaming = '';
      await pollValLocalStatus();
      renderValorantStore();
      renderValWishlist();
      renderValOwnedSkins();
    }catch(e){
      showValLocalErr((e && e.message) || 'Could not reach the local helper.', 'valSettingsLocalErr');
    }
    saveBtn.disabled = false; saveBtn.textContent = 'Save';
    renderValAcctSwitcher();
  }

  function renderValLocalPanel(){
    const chip = el('valLocalStatusBtn'); if(!chip) return;
    /* Repainted from here, not only from pollValLocalStatus(): the token lives in `state`, which
       is still loading when this first runs, so a Stop button gated on it would sit wrongly
       disabled until the 15s status poll came round. Hooking it to the panel's own render means
       every path that repaints the helper card — load, tab entry, a poll — also fixes the buttons.
       Safe to call before the unavailable check below: it makes its own. */
    renderValHelperPower();
    const credsWrap = el('valLocalCredsPanel');
    const unavailable = usingClaudeStorage || !supabaseConfigured;
    chip.style.display = unavailable ? 'none' : 'inline-flex';
    if(credsWrap) credsWrap.style.display = unavailable ? 'none' : 'block';
    if(unavailable) return;

    let statusHtml;
    if(valLocalStatus.connected){
      const n = valLocalStatus.accounts.length;
      statusHtml = '<span class="val-local-dot on"></span> Local helper connected'
        + (n ? ' · '+n+' account'+(n===1?'':'s')+' saved' : ' · no accounts logged in yet — add one in Settings');
    } else {
      statusHtml = '<span class="val-local-dot off"></span> Local helper not running — run <code>node scripts/valorant-local-server.mjs</code> on this machine (see README.md)';
    }
    // shown in two places — inside the Shop Tracker's ⓘ modal (the tab itself only needs the dot,
    // since the account switcher there just filters already-fetched data and works with or without
    // the helper) and next to the actual Check Store Now / Delete / Add Account controls in
    // Settings, since those genuinely need the local helper running
    el('valLocalStatusTxt').innerHTML = statusHtml;
    const settingsStatusEl = el('valSettingsLocalStatusTxt');
    if(settingsStatusEl) settingsStatusEl.innerHTML = statusHtml;
    const addAcctStatusEl = el('valAddAccountHelperTxt');
    if(addAcctStatusEl) addAcctStatusEl.innerHTML = statusHtml;

    // the chip is the whole status on this tab: dot for the state, and an accessible name that
    // says it rather than leaving a screen reader with "Helper ⓘ"
    const n = valLocalStatus.accounts.length;
    el('valLocalDot').className = 'val-local-dot ' + (valLocalStatus.connected ? 'on' : 'off');
    chip.classList.toggle('is-on', !!valLocalStatus.connected);
    const chipTxt = valLocalStatus.connected
      ? 'Local helper connected' + (n ? ' · '+n+' account'+(n===1?'':'s')+' saved' : '')
      : 'Local helper not running';
    chip.title = chipTxt + ' — click for details';
    chip.setAttribute('aria-label', chipTxt + ' — details');

    // union of accounts the local server has a saved session for, and accounts that already
    // have store data — so a device without the local server running (or an account it doesn't
    // know about yet) can still pick from and view whatever's already been checked
    renderValAcctSwitcher();

    const disabled = !valLocalStatus.connected || valLocalStatus.busy;
    el('valLocalCheckBtn').disabled = disabled || !valLocalStatus.accounts.length;
    el('valLocalCheckBtn').textContent = (valLocalStatus.busy && valLocalStatus.busyMsg==='check') ? 'Checking…' : 'Check Store Now';
    el('valLocalCheckInventoryBtn').disabled = disabled || !valLocalStatus.accounts.length;
    el('valLocalCheckInventoryBtn').textContent = (valLocalStatus.busy && valLocalStatus.busyMsg==='check-inventory') ? 'Checking…' : '🎨 Check Owned Skins';
    el('valLocalAddAccountBtn').disabled = disabled;
    el('valLocalAddAccountBtn').textContent = (valLocalStatus.busy && valLocalStatus.busyMsg==='login') ? 'Saving…' : '+ Add Account';
    // deleting removes the saved *session* (if any) and always clears any leftover
    // dailyStores/ownedSkins data for the label — so it's available for "stale" labels too
    // (a dailyStores-only entry left over after a session was already removed), just not for
    // "All accounts"
    el('valLocalDeleteBtn').disabled = disabled || !valSelectedLabel();
    el('valLocalDeleteBtn').textContent = (valLocalStatus.busy && valLocalStatus.busyMsg==='delete') ? 'Deleting…' : '🗑 Delete';
    renderValLoginWinUi();
    renderValSignInUi();
  }

  /* ---- standalone VP calculator: the same planner, pointed at a number you type instead of a
     skin you clicked — for the case where the thing you're saving for isn't in a store you can
     click (a battlepass, a bundle you've seen elsewhere, next month's plan). Mode matters: "it
     costs this much" subtracts the picked account's balance, "I need this much more" takes the
     number as the shortfall already. ---- */
  let valVpCalcMode = 'price';           // not persisted — resets to the commoner question
  let valVpCalcReturnFocus = null;
  function renderValVpCalcModal(){
    el('valVpCalcModeBtnPrice').classList.toggle('active', valVpCalcMode === 'price');
    el('valVpCalcModeBtnNeed').classList.toggle('active', valVpCalcMode === 'need');
    const amount = Math.max(0, parseInt(el('valVpCalcInput').value,10)||0);
    const out = el('valVpCalcOut');
    if(!amount){ out.innerHTML = ''; return; }
    const label = state.valorant.selectedStoreLabel;
    out.innerHTML = valVpCalcHtml(amount, label, {
      title: valVpCalcMode === 'need' ? 'Topping up' : 'Buying it',
      priceLabel: valVpCalcMode === 'need' ? 'You need' : 'Price',
      rawDeficit: valVpCalcMode === 'need',
      // the balance is per account, so say whose is being used — the switcher behind this modal
      // is easy to forget about
      note: (valVpCalcMode === 'price' && label) ? 'Against '+label+'’s balance' : '',
    });
  }
  function openValVpCalc(){
    el('valVpCalcOverlay').style.display = 'flex';
    valVpCalcReturnFocus = document.activeElement;
    renderValVpCalcModal();
    el('valVpCalcInput').focus();
    el('valVpCalcInput').select();
  }
  function closeValVpCalc(){
    el('valVpCalcOverlay').style.display = 'none';
    if(valVpCalcReturnFocus && document.contains(valVpCalcReturnFocus)) valVpCalcReturnFocus.focus();
    valVpCalcReturnFocus = null;
  }
  el('valVpCalcBtn').addEventListener('click', openValVpCalc);
  el('valVpCalcCloseBtn').addEventListener('click', closeValVpCalc);
  // on `input`, not `change`: the whole point is watching the plan change as the number does, and
  // nothing here is persisted, so there's no save to debounce
  el('valVpCalcInput').addEventListener('input', renderValVpCalcModal);
  el('valVpCalcModeToggle').addEventListener('click', e=>{
    const btn = e.target.closest('[data-vpmode]'); if(!btn) return;
    valVpCalcMode = btn.dataset.vpmode;
    renderValVpCalcModal();
  });
  el('valVpCalcOverlay').addEventListener('click', e=>{
    if(e.target === el('valVpCalcOverlay')) closeValVpCalc();
  });
  document.addEventListener('keydown', e=>{
    if(e.key === 'Escape' && el('valVpCalcOverlay').style.display === 'flex') closeValVpCalc();
  });

  /* ---- local helper ⓘ: same open/close grammar as the wishlist and preview modals. Nothing in
     here is actionable — it's the explanation the old standing card carried, kept one click away
     instead of permanently on screen. ---- */
  let valLocalInfoReturnFocus = null;
  function openValLocalInfo(){
    renderValLocalPanel(); // the helper may have gone up or down since the last poll painted
    el('valLocalInfoOverlay').style.display = 'flex';
    valLocalInfoReturnFocus = document.activeElement;
    el('valLocalInfoCloseBtn').focus();
  }
  function closeValLocalInfo(){
    el('valLocalInfoOverlay').style.display = 'none';
    if(valLocalInfoReturnFocus && document.contains(valLocalInfoReturnFocus)) valLocalInfoReturnFocus.focus();
    valLocalInfoReturnFocus = null;
  }
  el('valLocalStatusBtn').addEventListener('click', openValLocalInfo);
  el('valLocalInfoCloseBtn').addEventListener('click', closeValLocalInfo);
  el('valLocalInfoOverlay').addEventListener('click', e=>{
    if(e.target === el('valLocalInfoOverlay')) closeValLocalInfo();
  });
  document.addEventListener('keydown', e=>{
    if(e.key === 'Escape' && el('valLocalInfoOverlay').style.display === 'flex') closeValLocalInfo();
  });

  el('valLocalSaveTokenBtn').addEventListener('click', ()=>{
    state.valorant.localServerToken = el('valLocalToken').value.trim();
    save();
    pollValLocalStatus();
  });

  // delegated: the chips are rebuilt by every renderValAcctSwitcher()
  el('valAcctSwitcher').addEventListener('click', e=>{
    const edit = e.target.closest && e.target.closest('#valAcctEditBtn');
    if(edit){ startValAcctRename(); return; }
    const chip = e.target.closest && e.target.closest('[data-acct]');
    if(!chip) return;
    const switcher = el('valAcctSwitcher');
    const before = captureValAcctChipRects(switcher);
    state.valorant.selectedStoreLabel = chip.getAttribute('data-acct');
    save();
    renderValAcctSwitcher();
    animateValAcctChipLayout(switcher, before);
    renderValorantStore();
    renderValWishlist(); // wishlist is per-account, so it needs to follow the same switcher
    renderValOwnedSkins(); // ditto — owned skins are per account too
  });
  el('valAcctRenameSaveBtn').addEventListener('click', commitValAcctRename);
  el('valAcctRenameCancelBtn').addEventListener('click', cancelValAcctRename);
  el('valAcctRenameInput').addEventListener('keydown', e=>{
    if(e.key === 'Enter') commitValAcctRename();
    else if(e.key === 'Escape'){ e.stopPropagation(); cancelValAcctRename(); }
  });

  // Shared by the Check Store Now button and by a successful re-login (which chains straight into
  // a check — the whole reason you re-logged in is that the last one couldn't run). Pass no label
  // to check every saved account.
  async function runValStoreCheck(label, errTarget){
    // the widest of the six: /check, /check-inventory, /delete-account and /login all run from here
    if(!appCanWrite()){ showValLocalErr('This session is read-only — the store can’t be checked from here.', errTarget || 'valSettingsLocalErr'); return; }
    valLocalStatus.busy = true; valLocalStatus.busyMsg = 'check'; renderValLocalPanel();
    try{
      const res = await fetch(valLocalUrl()+'/check', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ token: state.valorant.localServerToken, label: label || undefined })
      });
      const json = await res.json().catch(()=>null);
      if(!res.ok || !json || json.ok===false){
        const detail = json && json.results && Object.values(json.results).map(r=>r.error).filter(Boolean)[0];
        throw new Error((json && json.error) || detail || ('Check failed (HTTP '+res.status+').'));
      }
      await load(); // pulls the dailyStores the local server just wrote to Supabase and re-renders
    }catch(e){
      showValLocalErr((e && e.message) || 'Could not reach the local helper.', errTarget);
    }
    valLocalStatus.busy = false; valLocalStatus.busyMsg = ''; renderValLocalPanel();
  }

  el('valLocalCheckBtn').addEventListener('click', async ()=>{
    el('valSettingsLocalErr').style.display = 'none';
    await runValStoreCheck(valSelectedLabel());
  });

  el('valLocalCheckInventoryBtn').addEventListener('click', async ()=>{
    el('valSettingsLocalErr').style.display = 'none';
    const label = valSelectedLabel();
    valLocalStatus.busy = true; valLocalStatus.busyMsg = 'check-inventory'; renderValLocalPanel();
    try{
      const res = await fetch(valLocalUrl()+'/check-inventory', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ token: state.valorant.localServerToken, label: label || undefined })
      });
      const json = await res.json().catch(()=>null);
      if(!res.ok || !json || json.ok===false){
        const detail = json && json.results && Object.values(json.results).map(r=>r.error).filter(Boolean)[0];
        throw new Error((json && json.error) || detail || ('Check failed (HTTP '+res.status+').'));
      }
      await load(); // pulls the ownedSkins the local server just wrote to Supabase and re-renders
    }catch(e){
      showValLocalErr((e && e.message) || 'Could not reach the local helper.');
    }
    valLocalStatus.busy = false; valLocalStatus.busyMsg = ''; renderValLocalPanel();
  });

  el('valLocalDeleteBtn').addEventListener('click', async ()=>{
    el('valSettingsLocalErr').style.display = 'none';
    const label = valSelectedLabel();
    if(!label) return; // button is disabled in this case, but guard anyway
    const hasSession = valLocalStatus.accounts.includes(label);
    const confirmMsg = hasSession
      ? 'Delete the saved session for "'+label+'"? You\'ll need to log in again and paste a fresh cookie to re-add it. This can\'t be undone.'
      : 'Remove "'+label+'" from the account list? It has no active local session — this just clears its leftover store/inventory data. This can\'t be undone.';
    if(!window.confirm(confirmMsg)) return;
    valLocalStatus.busy = true; valLocalStatus.busyMsg = 'delete'; renderValLocalPanel();
    try{
      const res = await fetch(valLocalUrl()+'/delete-account', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ token: state.valorant.localServerToken, label })
      });
      const json = await res.json().catch(()=>null);
      if(!res.ok || !json || json.ok===false) throw new Error((json && json.error) || ('Delete failed (HTTP '+res.status+').'));
      if(state.valorant.selectedStoreLabel === label){ state.valorant.selectedStoreLabel = ''; save(); }
      await load(); // drops the deleted account's dailyStores entry and re-renders
    }catch(e){
      showValLocalErr((e && e.message) || 'Could not reach the local helper.');
    }
    valLocalStatus.busy = false; valLocalStatus.busyMsg = '';
    await pollValLocalStatus();
  });

  el('valLocalAddAccountBtn').addEventListener('click', async ()=>{
    el('valSettingsLocalErr').style.display = 'none';
    const label = el('valLocalNewLabel').value.trim();
    const ssid = el('valLocalNewSsid').value.trim();
    const clid = el('valLocalNewClid').value.trim();
    if(!label){ showValLocalErr('Enter a label for this account, e.g. "main".', 'valSettingsLocalErr'); return; }
    if(!ssid){ showValLocalErr('Paste the ssid cookie value (see the note below) — log into playvalorant.com in your own browser first, then copy it from DevTools.', 'valSettingsLocalErr'); return; }
    // not optional: Riot refuses an ssid-only reauth in a way that reads as "session expired",
    // so accepting one here would just save a session that silently never works
    if(!clid){ showValLocalErr('Paste the clid cookie value too — it sits next to ssid under auth.riotgames.com, and Riot rejects the session without it.', 'valSettingsLocalErr'); return; }
    valLocalStatus.busy = true; valLocalStatus.busyMsg = 'login'; renderValLocalPanel();
    try{
      const res = await fetch(valLocalUrl()+'/login', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({ token: state.valorant.localServerToken, label, ssid, clid })
      });
      const json = await res.json().catch(()=>null);
      if(!res.ok || !json || json.ok===false) throw new Error((json && json.error) || ('Login failed (HTTP '+res.status+').'));
      el('valLocalNewLabel').value = '';
      el('valLocalNewSsid').value = '';
      el('valLocalNewClid').value = '';
    }catch(e){
      showValLocalErr((e && e.message) || 'Could not reach the local helper.', 'valSettingsLocalErr');
    }
    valLocalStatus.busy = false; valLocalStatus.busyMsg = '';
    await pollValLocalStatus();
  });

  /* ---- "Log in with browser": the fix for an expired session, without the DevTools trip.
     The page itself can never read this cookie — it belongs to auth.riotgames.com and is
     HttpOnly, so no amount of JavaScript here gets near it. What this does is ask the local
     helper to open a small, empty browser window on Riot's own login page; you sign in there by
     hand (nothing is typed for you, and nothing pretends to Riot that the window is anything
     other than what it is — see the header of scripts/valorant-login-window.mjs), and the helper
     lifts the resulting ssid straight out of that window and saves it under the label. The
     manual paste below stays: if Riot ever refuses this window, that's the way through, not a
     more convincing disguise.

     Signing in takes minutes, not milliseconds, so the helper runs it as a job and this polls —
     one login window at a time, machine-wide, which is why this state is a single object rather
     than one per button. ---- */
  let valLoginWin = { active:false, status:'', label:'', msg:'', timer:null };

  function renderValLoginWinUi(){
    const busy = valLoginWin.active;
    const btn = el('valLocalLoginWindowBtn');
    if(btn){
      btn.disabled = !valLocalStatus.connected || valLocalStatus.busy || busy;
      btn.textContent = busy ? 'Waiting for sign-in…' : '🌐 Log in with browser';
    }
    const cancelBtn = el('valLocalLoginWindowCancelBtn');
    if(cancelBtn) cancelBtn.style.display = busy ? 'inline-flex' : 'none';
    // the Add-account modal carries its own pair of these; one job, two places showing it
    const mBtn = el('valAddAccountWindowBtn');
    if(mBtn){
      mBtn.disabled = !valLocalStatus.connected || valLocalStatus.busy || busy;
      mBtn.textContent = busy ? 'Waiting for sign-in…' : '🌐 Log in with a separate window';
    }
    const mCancel = el('valAddAccountWindowCancelBtn');
    if(mCancel) mCancel.style.display = busy ? 'inline-flex' : 'none';
    [el('valLoginWindowStatus'), el('valAddAccountWindowStatus')].forEach(st=>{
      if(!st) return;
      st.textContent = valLoginWin.msg || '';
      st.style.display = valLoginWin.msg ? 'block' : 'none';
    });
    // the same job seen from the other end: the Re-login buttons sitting in the store's
    // expired-session banners. They're rebuilt by every store render, so they're addressed by
    // query rather than held onto.
    // only the account a window is actually open for — the button opens a paste dialog now, so
    // blocking every other account's while one sign-in is in flight would just be in the way
    document.querySelectorAll('[data-val-relogin]').forEach(b=>{
      const mine = (busy && b.getAttribute('data-val-relogin') === valLoginWin.label)
        || (valSignIn.active && valSignIn.labels.includes(b.getAttribute('data-val-relogin')));
      b.disabled = mine;
      b.textContent = mine ? 'Waiting for sign-in…' : '🔑 Re-login';
    });
  }

  async function valLoginWindowPost(pathname, extra){
    const res = await fetch(valLocalUrl()+pathname, {
      method:'POST',
      headers:{'Content-Type':'application/json'},
      body: JSON.stringify(Object.assign({ token: state.valorant.localServerToken }, extra||{}))
    });
    const json = await res.json().catch(()=>null);
    if(!res.ok || !json || json.ok===false) throw new Error((json && json.error) || ('Request failed (HTTP '+res.status+').'));
    return json;
  }

  function pollValLoginWindow(errTarget, autoCheck){
    valLoginWin.timer = setTimeout(async ()=>{
      let json;
      try{ json = await valLoginWindowPost('/login-window-status'); }
      catch(e){
        valLoginWin.active = false; valLoginWin.msg = ''; renderValLoginWinUi();
        showValLocalErr((e && e.message) || 'Lost contact with the local helper.', errTarget);
        return;
      }
      valLoginWin.status = json.status;
      if(json.status === 'opening' || json.status === 'waiting'){
        valLoginWin.msg = json.status === 'opening'
          ? 'Opening a login window on the machine running the local helper…'
          : 'Waiting for you to sign in — a small browser window is open on the machine running the local helper. Once you\'re through, the session saves itself.';
        renderValLoginWinUi();
        pollValLoginWindow(errTarget, autoCheck);
        return;
      }
      const label = valLoginWin.label;
      valLoginWin.active = false;
      if(json.status === 'done'){
        valLoginWin.msg = 'Saved a fresh session for "'+label+'".';
        if(el('valLocalNewLabel')) el('valLocalNewLabel').value = '';
        if(el('valLocalNewSsid')) el('valLocalNewSsid').value = '';
        if(el('valLocalNewClid')) el('valLocalNewClid').value = '';
        if(el('valAddAccountSsid')) el('valAddAccountSsid').value = '';
        if(el('valAddAccountClid')) el('valAddAccountClid').value = '';
        if(el('valAddAccountOverlay') && el('valAddAccountOverlay').style.display === 'flex') closeValAddAccount();
        renderValLoginWinUi();
        await pollValLocalStatus();
        // an expired session is the reason this button exists, and that account's store is stale
        // by definition — so finish the job rather than leaving the old error on screen
        if(autoCheck) await runValStoreCheck(label, errTarget);
        renderValLoginWinUi(); // the store re-render above rebuilt the Re-login buttons
      } else {
        valLoginWin.msg = '';
        renderValLoginWinUi();
        showValLocalErr(json.error || 'The login window closed before the sign-in finished.', errTarget);
      }
    }, 1500);
  }

  async function startValLoginWindow(label, opts){
    const errTarget = (opts && opts.errTarget) || 'valSettingsLocalErr';
    // opens a real browser window on the owner's machine and captures a Riot session out of it
    if(!appCanWrite()){ showValLocalErr('This session is read-only — a login window can’t be opened.', errTarget); return; }
    const errEl = el(errTarget); if(errEl) errEl.style.display = 'none';
    if(valLoginWin.active) return;
    if(!label){ showValLocalErr('Enter a label for this account first, e.g. "main".', errTarget); return; }
    if(!valLocalStatus.connected){ showValLocalErr('The local helper isn\'t running — start it with `node scripts/valorant-local-server.mjs` on this machine.', errTarget); return; }
    valLoginWin = { active:true, status:'opening', label:label, msg:'Opening a login window on the machine running the local helper…', timer:null };
    renderValLoginWinUi();
    try{
      await valLoginWindowPost('/login-window', { label });
    }catch(e){
      valLoginWin.active = false; valLoginWin.msg = ''; renderValLoginWinUi();
      showValLocalErr((e && e.message) || 'Could not reach the local helper.', errTarget);
      return;
    }
    pollValLoginWindow(errTarget, !!(opts && opts.autoCheck));
  }

  function adoptValLoginWindow(lw){
    if(valLoginWin.active) return;
    if(!lw || (lw.status !== 'opening' && lw.status !== 'waiting')) return;
    // the status poll below needs the token; without one, adopting would only produce a repeating
    // "Invalid token" on a page that never asked for any of this
    if(!state.valorant.localServerToken) return;
    valLoginWin = { active:true, status:lw.status, label:lw.label || '', msg:'Waiting for a sign-in already in progress on this machine…', timer:null };
    renderValLoginWinUi();
    pollValLoginWindow('valSettingsLocalErr', false);
  }

  if(el('valLocalLoginWindowBtn')){
    el('valLocalLoginWindowBtn').addEventListener('click', ()=>{
      startValLoginWindow(el('valLocalNewLabel').value.trim(), { errTarget:'valSettingsLocalErr' });
    });
  }
  if(el('valLocalLoginWindowCancelBtn')){
    el('valLocalLoginWindowCancelBtn').addEventListener('click', async ()=>{
      // closes the window on the helper's side; the poll above then sees 'cancelled' and clears up
      try{ await valLoginWindowPost('/login-window-cancel'); }catch(e){ /* the poll reports it */ }
    });
  }

  // Delegated, because these buttons live inside markup renderValorantStore() rebuilds wholesale.
  // With the sign-in extension installed one click does the lot: the helper is started if it is off,
  // Riot's page opens in your normal browser and the dialog follows along. Without it the dialog waits, showing how to set it up. It
  // never opens the separate login window by itself, because Riot refuses sign-ins there.
  document.addEventListener('click', async e=>{
    const btn = e.target && e.target.closest && e.target.closest('[data-val-relogin]');
    if(!btn) return;
    const label = btn.getAttribute('data-val-relogin');
    openValAddAccount({ label });
    if(!valLocalStatus.connected && valCanStartHelper() && appCanWrite()){
      valSignIn.msg = 'Starting the local helper… (your browser may ask permission)';
      renderValSignInUi();
      const why = await ensureValHelper();
      if(!valSignIn.active) valSignIn.msg = '';
      renderValSignInUi();
      // closed, or reopened for another account, while it was starting
      if(el('valAddAccountOverlay').style.display !== 'flex' || el('valAddAccountLabel').value !== label) return;
      if(why){ showValAddAccountErr(why); return; }
    }
    if(valLocalStatus.connected && valLocalStatus.signInExtension) startValSignIn();
  });

  /* ---- "Sign in with my browser": your everyday browser, on Riot's own page, with the extension in
     scripts/valorant-session-extension handing the finished session to the helper. One run covers
     every account that needs it, in any order, because a session says whose it is. The helper owns
     the run (scripts/valorant-browser-signin.mjs) and checks each store itself, so this only
     follows along and reloads when a store has landed. ---- */
  const VAL_SIGNIN_HINT_MS = 12000; // Riot's page has loaded by then, and the extension answers it
  let valSignIn = { active:false, labels:[], msg:'', finished:false, setup:false };

  function renderValSignInUi(){
    const btn = el('valBrowserSignInBtn'); if(!btn) return;
    btn.disabled = !valLocalStatus.connected || valSignIn.active;
    btn.textContent = valSignIn.active ? 'Waiting for sign-in…' : '🔑 Sign in with my browser';
    btn.style.display = valSignIn.finished ? 'none' : '';
    el('valBrowserSignInCancelBtn').style.display = valSignIn.active ? 'inline-flex' : 'none';
    el('valBrowserSignInPhoneBtn').style.display = valSignIn.finished ? 'inline-flex' : 'none';
    el('valBrowserSignInStatus').textContent = valSignIn.msg;
    el('valBrowserSignInStatus').style.display = valSignIn.msg ? 'block' : 'none';
    el('valBrowserSignInSetup').style.display =
      valSignIn.setup || (valLocalStatus.connected && !valLocalStatus.signInExtension) ? 'block' : 'none';
    const nothingToSend = valLocalStatus.connected && !valLocalStatus.accounts.length;
    el('valLocalPhoneBtn').disabled = nothingToSend;
    el('valPhoneLinkBtn').disabled = nothingToSend;
    // the code is shown on the computer holding the sessions, so on a phone there is nothing to press
    el('valPhoneLinkBtn').style.display = valLocalStatus.connected || valCanStartHelper() ? '' : 'none';
  }

  async function startValSignIn(){
    if(!appCanWrite()){ showValAddAccountErr('This session is read-only — accounts can’t be signed in.'); return; }
    if(valSignIn.active) return;
    const label = el('valAddAccountLabel').value.trim();
    if(!label){ showValAddAccountErr('Give this account a name first, e.g. "main".'); return; }
    showValAddAccountErr('');
    valSignIn = { active:true, labels:[label], msg:'Opening Riot’s sign-in page in your browser…', finished:false, setup:false };
    renderValLocalPanel();
    try{
      await valLoginWindowPost('/browser-signin', { labels:[label], isNew: !el('valAddAccountLabel').readOnly });
    }catch(e){
      valSignIn.active = false; valSignIn.msg = '';
      showValAddAccountErr((e && e.message) || 'Could not reach the local helper.');
      renderValLocalPanel();
      return;
    }
    followValSignIn();
  }

  // a run started by the daily check, or before this page was reloaded
  function adoptValSignIn(){
    if(valSignIn.active || !state.valorant.localServerToken || !appCanWrite()) return;
    valSignIn = { active:true, labels:[], msg:'', finished:false, setup:false };
    followValSignIn();
  }

  async function followValSignIn(){
    const started = Date.now();
    for(;;){
      let s;
      try{ s = await valLoginWindowPost('/browser-signin-status'); }
      catch(e){ s = { status:'error', error:(e && e.message) || 'Lost contact with the local helper.' }; }
      const done = s.done || [];
      if(s.status === 'waiting'){
        const left = s.labels || [];
        valSignIn.labels = left;
        valSignIn.msg = !left.length ? 'Signed in. Checking the store…'
          : s.note || ('Sign in to Riot as '+left.map(l=>'"'+l+'"').join(' or ')
            +' in the tab that just opened. It saves by itself. Ticking “Stay signed in” there is worth it.');
        valSignIn.setup = !s.extension && Date.now() - started > VAL_SIGNIN_HINT_MS;
        if(valSignIn.setup) valSignIn.msg = 'Riot’s page is open, but the extension hasn’t answered. Set it up below, then reload Riot’s page.';
        renderValLocalPanel();
        await new Promise(r=>setTimeout(r, 1500));
        continue;
      }
      // while still active, so the poll doesn't take these stores for news and load() a second time
      await pollValLocalStatus();
      valSignIn.active = false; valSignIn.labels = []; valSignIn.setup = false; valSignIn.msg = '';
      if(s.status === 'done'){
        valSignIn.finished = true;
        const failed = done.filter(d=>d.storeError);
        valSignIn.msg = 'Saved: '+done.map(d=>d.label+(d.riotId ? ' ('+d.riotId+')' : '')).join(', ')+'.'
          + (failed.length ? ' The store check failed for '+failed.map(d=>d.label).join(', ')+'.' : '');
      } else if(s.status === 'error'){
        showValAddAccountErr(s.error || 'The sign-in did not finish.');
      }
      // stores were written by the helper, including for accounts done before a cancel
      if(done.length) await load();
      renderValLocalPanel();
      return;
    }
  }

  // the p25helper:// handler only exists on Windows; on a phone there is no helper to start
  function valCanStartHelper(){ return /Windows/.test(navigator.userAgent); }

  // Starts the helper if it is off. Returns '' once it is up, otherwise why it isn't.
  async function ensureValHelper(){
    if(!valLocalStatus.connected && valCanStartHelper()) await startValHelper();
    if(valLocalStatus.connected) return '';
    return valCanStartHelper()
      ? 'The local helper didn’t start. If your browser didn’t ask permission, run `node scripts/helper-protocol.mjs register` once on this computer.'
      : 'This needs the local helper, which runs on your computer.';
  }

  // the same page `node scripts/valorant-phone-link.mjs` opens
  async function sendValSessionsToPhone(errTarget, statusTarget){
    const st = statusTarget && el(statusTarget);
    const say = msg=>{ if(st){ st.textContent = msg; st.style.display = msg ? 'block' : 'none'; } };
    el(errTarget).style.display = 'none';
    // puts live Riot sessions on the owner's screen
    if(!appCanWrite()){ showValLocalErr('This session is read-only — sessions can’t be sent.', errTarget); return; }
    if(!valLocalStatus.connected) say('Starting the local helper… (your browser may ask permission)');
    const why = await ensureValHelper();
    if(why){ say(''); showValLocalErr(why, errTarget); return; }
    try{
      await valLoginWindowPost('/phone-link');
      say('The code is open in a new tab. Scan it with your iPhone’s Camera.');
      if(st) setTimeout(()=>say(''), 15000);
    }catch(e){ say(''); showValLocalErr((e && e.message) || 'Could not reach the local helper.', errTarget); }
  }

  if(el('valBrowserSignInBtn')){
    el('valBrowserSignInBtn').addEventListener('click', startValSignIn);
    el('valBrowserSignInCancelBtn').addEventListener('click', async ()=>{
      try{ await valLoginWindowPost('/browser-signin-cancel'); }catch(e){ /* the poll reports it */ }
    });
    el('valBrowserSignInPhoneBtn').addEventListener('click', ()=>sendValSessionsToPhone('valAddAccountErr'));
    el('valLocalPhoneBtn').addEventListener('click', ()=>sendValSessionsToPhone('valSettingsLocalErr'));
    el('valPhoneLinkBtn').addEventListener('click', ()=>sendValSessionsToPhone('valPhoneLinkErr', 'valPhoneLinkStatus'));
  }

  /* ---- Add account, from the Shop Tracker itself rather than from Settings. Two ways in, both
     ending at the same POST /login: the browser window (which captures the whole cookie jar), or
     a pasted ssid.

     clid is deliberately a second, optional field rather than a required one. Riot validates it —
     only the account's own cluster code is accepted — but a session that lives on the *default*
     cluster reauths with no clid at all, which is why some accounts need it and some don't. So
     the ssid is tried on its own first and Riot gets to say whether that's enough; the field is
     there, labelled, for when the answer is no. Guessing cluster codes here would be traffic
     spent on something the user can read off the same DevTools screen. ---- */
  let valAddAccountReturnFocus = null;

  function showValAddAccountErr(msg){
    const e2 = el('valAddAccountErr');
    if(!e2) return;
    e2.textContent = msg;
    e2.style.display = msg ? 'block' : 'none';
  }

  // opts.label switches the dialog into "refresh this account's session" mode: same fields, same
  // POST /login, but the name is fixed — saving under the existing label replaces its cookies and
  // leaves its wishlist, store history and owned-skin list attached.
  function openValAddAccount(opts){
    const ov = el('valAddAccountOverlay'); if(!ov) return;
    const relogin = (opts && opts.label) || '';
    showValAddAccountErr('');
    el('valAddAccountSsid').value = '';
    el('valAddAccountClid').value = '';
    el('valAddAccountLabel').value = relogin;
    el('valAddAccountLabel').readOnly = !!relogin;
    el('valAddAccountModalTitle').textContent = relogin ? 'Re-login' : 'Add account';
    el('valAddAccountReloginNote').style.display = relogin ? 'block' : 'none';
    el('valAddAccountIntro').style.display = relogin ? 'none' : 'block';
    if(!valSignIn.active) valSignIn = { active:false, labels:[], msg:'', finished:false, setup:false };
    el('valAddAccountSaveBtn').textContent = relogin ? 'Save session' : 'Add account';
    ov.style.display = 'flex';
    valAddAccountReturnFocus = document.activeElement;
    renderValLocalPanel();   // syncs the helper line and the window buttons inside the modal
    // same rule as the wishlist modal: never steal focus into a field on touch, where it throws
    // the keyboard up before you've read anything
    const autoFocus = !window.matchMedia || window.matchMedia('(hover:hover) and (pointer:fine)').matches;
    if(!autoFocus) el('valAddAccountCloseBtn').focus();
    else if(relogin) el('valBrowserSignInBtn').focus();   // the name is already known
    else el('valAddAccountLabel').focus();
  }
  function closeValAddAccount(){
    const ov = el('valAddAccountOverlay'); if(!ov) return;
    ov.style.display = 'none';
    if(valAddAccountReturnFocus && document.contains(valAddAccountReturnFocus)) valAddAccountReturnFocus.focus();
    valAddAccountReturnFocus = null;
  }

  if(el('valAddAccountModalBtn')){
    el('valAddAccountModalBtn').addEventListener('click', ()=>openValAddAccount());
    el('valAddAccountCloseBtn').addEventListener('click', closeValAddAccount);
    el('valAddAccountOverlay').addEventListener('click', e=>{
      if(e.target === el('valAddAccountOverlay')) closeValAddAccount();
    });
    document.addEventListener('keydown', e=>{
      if(e.key !== 'Escape') return;
      if(el('valAddAccountOverlay').style.display !== 'flex') return;
      // a sign-in window is a job on another machine; Escape shouldn't silently orphan it
      if(valLoginWin.active) return;
      closeValAddAccount();
    });

    el('valAddAccountWindowBtn').addEventListener('click', ()=>{
      startValLoginWindow(el('valAddAccountLabel').value.trim(), { errTarget:'valAddAccountErr', autoCheck:true });
    });
    el('valAddAccountWindowCancelBtn').addEventListener('click', async ()=>{
      try{ await valLoginWindowPost('/login-window-cancel'); }catch(e){ /* the poll reports it */ }
    });

    el('valAddAccountSaveBtn').addEventListener('click', async ()=>{
      showValAddAccountErr('');
      // saves a Riot session cookie into the helper's session file
      if(!appCanWrite()){ showValAddAccountErr('This session is read-only — accounts can’t be added.'); return; }
      const label = el('valAddAccountLabel').value.trim();
      const ssid = el('valAddAccountSsid').value.trim();
      const clid = el('valAddAccountClid').value.trim();
      if(!label){ showValAddAccountErr('Give this account a name, e.g. "main".'); return; }
      if(!ssid){ showValAddAccountErr('Paste the ssid cookie value, or use "Sign in with my browser" above.'); return; }
      if(!valLocalStatus.connected){ showValAddAccountErr('The local helper isn\'t running — start it with `node scripts/valorant-local-server.mjs` on this machine.'); return; }

      const btn = el('valAddAccountSaveBtn');
      const wasLabel = btn.textContent;
      btn.disabled = true; btn.textContent = 'Checking…';
      try{
        const res = await fetch(valLocalUrl()+'/login', {
          method:'POST',
          headers:{'Content-Type':'application/json'},
          body: JSON.stringify({ token: state.valorant.localServerToken, label, ssid, clid: clid || undefined })
        });
        const json = await res.json().catch(()=>null);
        if(!res.ok || !json || json.ok===false) throw new Error((json && json.error) || ('Could not save the account (HTTP '+res.status+').'));
        el('valAddAccountSsid').value = '';
        el('valAddAccountClid').value = '';
        closeValAddAccount();
        await pollValLocalStatus();
        // a just-added account has no store yet, and fetching it is the whole reason it was added
        await runValStoreCheck(label, 'valSettingsLocalErr');
      }catch(e){
        showValAddAccountErr((e && e.message) || 'Could not reach the local helper.');
      }
      btn.disabled = false; btn.textContent = wasLabel;
    });

    ['valAddAccountLabel','valAddAccountSsid','valAddAccountClid'].forEach(id=>{
      el(id).addEventListener('keydown', e=>{ if(e.key==='Enter') el('valAddAccountSaveBtn').click(); });
    });
  }

  if(!(usingClaudeStorage || !supabaseConfigured)){
    pollValLocalStatus();
    setInterval(pollValLocalStatus, 15000);
  }

  /* ================= LIVE MATCH =================
     The lobby you're in right now: who's on your team, who you're against, their ranks, who
     queued together, and — in competitive — whether they're on an agent they actually play.

     Read from scripts/valorant-local-server.mjs's POST /live on this machine. NOTHING here is
     persisted: state.valorant.live holds preferences only, and the lobby itself lives in that
     server's memory (see README.md, "Live Match"). Don't add a save() of the roster — it would
     re-upload the whole shared blob every few seconds to store data that's wrong by then.

     All display strings and art come from the valorant-api.com caches above, keyed by the bare
     uuids the server sends. That's deliberate: escapeHtml() doesn't escape double quotes, and
     these Riot IDs are attacker-controlled text typed by strangers, so no server-supplied string
     is ever interpolated into an attribute — tooltips go through data-tile-title and
     applyValTileTitles(), and rows are addressed by an index we generate. ---- */

  let valLiveState = {
    status: 'idle',   // idle | offline | searching | in-match | error | stopped
    data: null, err: '', code: '',
    timer: null, epoch: 0, backoff: 0, inFlight: false,
  };
  const VAL_LIVE_BACKOFF = [8000, 15000, 30000, 60000];

  const VAL_COMFORT_META = {
    main:        { glyph:'★', label:'Main',        cls:'main' },
    comfort:     { glyph:'●', label:'Comfort',     cls:'comfort' },
    situational: { glyph:'○', label:'Situational', cls:'situational' },
    'off-agent': { glyph:'▲', label:'Off-agent',   cls:'off-agent' },
    unknown:     { glyph:'?', label:'Unknown',     cls:'unknown' },
  };

  function valLiveUnavailable(){ return usingClaudeStorage || !supabaseConfigured; }

  /* ---- bring the panel into view when a lobby appears --------------------------
     The Live Match card sits below the sub-tab strip on a long page, so on most screens a match
     starting happens off-screen. This centres it — but only when there is something new to look
     at, which is the whole trick: the panel repolls every 3-15 seconds, and re-centring on each
     of those would drag the page out from under you while you were reading the enemy team.
     Keyed by phase *and* match id, so it fires once per lobby and once more when the barrier
     drops — a match keeps one id from agent select to the final round, so the id alone wouldn't
     notice the enemy half of the roster arriving, which is the second moment worth looking at.
     Reset on the way into the sub-tab as well, since clicking Live *is* a request to look at it. */
  let valLiveCentredFor = '';
  function centreValLiveCard(){
    const snap = valLiveState.data;
    const live = snap && (snap.phase === 'pregame' || snap.phase === 'coregame');
    const id = live ? (snap.phase + ':' + (snap.matchId || '')) : '';
    if(!id || id === valLiveCentredFor) return;
    // offsetParent is null while any ancestor is display:none, which covers both "another tab is
    // open" and "another Valorant sub-tab is open" in one check
    const panel = el('valSubtabLive');
    if(document.hidden || !panel || panel.offsetParent === null) return;
    valLiveCentredFor = id;
    // after the paint that added the roster, so the card is measured at its final height
    requestAnimationFrame(()=> scrollCardIntoCenter(el('valLiveCard')));
  }

  // Which saved session to watch. '' means auto — the server works out which account is actually
  // in a game (see getLiveMatchAuto() in valorant-live.mjs) rather than asking you to remember
  // which one you logged into, which is the whole point of the panel. Deliberately does NOT
  // follow the Shop Tracker's account switcher: that one picks which store you're *browsing*,
  // which has nothing to do with which account is playing right now.
  function valLiveLabel(){
    const accounts = valLocalStatus.accounts || [];
    const pref = state.valorant.live.label;
    return (pref && accounts.includes(pref)) ? pref : '';
  }

  function valTierInfo(tier){
    return (valTierIconCache && tier != null) ? (valTierIconCache[tier] || null) : null;
  }
  function valTierLabel(tier){
    if(tier == null) return 'Unknown';
    if(!tier) return 'Unranked';
    const info = valTierInfo(tier);
    return (info && info.name) ? info.name : ('Tier ' + tier);
  }

  /* ---- polling ----------------------------------------------------------------
     setTimeout rather than setInterval because the right cadence depends on what's on screen:
     hunting for a match is cheap and slow, agent select changes every few seconds, and a settled
     live roster needs almost nothing (the server memoizes it against the match id, so a poll
     costs one small presence request to Riot). */
  function valLiveInterval(){
    if(valLiveState.err) return VAL_LIVE_BACKOFF[Math.min(valLiveState.backoff, VAL_LIVE_BACKOFF.length-1)];
    const d = valLiveState.data;
    if(!d || d.phase === 'none') return 8000;
    if(d.phase === 'pregame') return 4000;
    // a finished match is just being kept on screen — the only reason to keep asking is to
    // notice the next game, except while Riot still hasn't published the scoreboard
    if(d.phase === 'ended') return (d.final && d.final.state === 'pending') ? 5000 : 10000;
    const s = d.stages || {};
    const loading = s.ranks === 'loading' || s.stats === 'loading' || s.parties === 'loading';
    return loading ? 3000 : 15000;
  }

  function stopValLivePolling(){
    if(valLiveState.timer){ clearTimeout(valLiveState.timer); valLiveState.timer = null; }
    valLiveState.epoch++;   // any reply still in flight is from a previous state; discard it
  }

  // The single choke point. Everything that could change whether polling should be running calls
  // this rather than starting/stopping timers itself.
  function syncValLivePolling(){
    const shouldRun = !valLiveUnavailable()
      && state.valorant.live.enabled
      // the Games tab can be showing TFT instead — the Live panel is just as hidden then as it is
      // when you leave the tab entirely, and this is the clause that covers switching between games
      && state.games.active === 'valorant'
      && state.valorant.activeSubtab === 'live'
      && !document.hidden
      && valLocalStatus.connected
      && !!state.valorant.localServerToken
      && valLiveState.status !== 'stopped';
    if(shouldRun){
      if(!valLiveState.timer && !valLiveState.inFlight) valLiveTick();
    } else if(valLiveState.timer){
      stopValLivePolling();
    }
  }

  async function valLiveTick(){
    if(valLiveState.inFlight) return;
    const epoch = valLiveState.epoch;
    valLiveState.inFlight = true;
    if(valLiveState.timer){ clearTimeout(valLiveState.timer); valLiveState.timer = null; }
    try{
      const res = await fetch(valLocalUrl()+'/live', {
        method:'POST',
        headers:{'Content-Type':'application/json'},
        body: JSON.stringify({
          token: state.valorant.localServerToken,
          label: valLiveLabel() || undefined,
          region: state.valorant.live.regionOverride || undefined,
          depth: state.valorant.live.historyDepth,
          enemyStats: state.valorant.live.showEnemyStats,
        })
      });
      const json = await res.json().catch(()=>null);
      if(epoch !== valLiveState.epoch) return;   // state changed under us; this reply is stale

      if(res.status === 401){
        valLiveState.status = 'stopped';
        valLiveState.err = 'The local helper rejected the token. Paste the one it printed into Settings → Valorant Local Helper.';
        valLiveState.code = 'bad_token';
      } else if(!json){
        throw new Error('The local helper sent something unreadable.');
      } else if(json.ok === false){
        valLiveState.code = json.code || '';
        valLiveState.err = json.error || 'The local helper could not read the lobby.';
        // a dead session or a missing account won't fix itself — retrying every few seconds
        // would just be pointless Riot traffic
        valLiveState.status = (json.code === 'session_expired' || json.code === 'no_session') ? 'stopped' : 'error';
        if(valLiveState.status === 'error') valLiveState.backoff++;
      } else {
        valLiveState.data = json;
        valLiveState.err = ''; valLiveState.code = ''; valLiveState.backoff = 0;
        valLiveState.status = json.phase === 'none' ? 'searching' : 'in-match';
        if(json.map && json.map.id) ensureValMapDb();
      }
    }catch(e){
      if(epoch !== valLiveState.epoch) return;
      valLiveState.status = 'error';
      valLiveState.err = (e && e.message) || 'Could not reach the local helper.';
      valLiveState.backoff++;
    }finally{
      valLiveState.inFlight = false;
    }
    if(epoch !== valLiveState.epoch) return;
    // schedule BEFORE repainting: renderValLive() ends in syncValLivePolling(), which starts a
    // tick whenever it sees no timer and nothing in flight — repainting first would therefore
    // fire the next request immediately and spin. Painting second also lets that same sync call
    // cancel the timer if the panel stopped being visible while this request was out.
    if(valLiveState.status !== 'stopped') valLiveState.timer = setTimeout(valLiveTick, valLiveInterval());
    renderValLive();
  }

  // Polling is pointless while the browser tab is in the background, and a loop hitting Riot from
  // a page nobody is looking at is exactly what this feature shouldn't do.
  document.addEventListener('visibilitychange', ()=>{
    if(document.hidden) stopValLivePolling(); else syncValLivePolling();
    // The featured card's underline is a CSS animation and keeps running in a hidden tab, while
    // rotateValBundle() deliberately doesn't — so coming back could show a bar that had already
    // filled against a rotation still seconds away. Restarting both together puts them back in
    // phase; startValBundleRotate() is a no-op when there's nothing to rotate.
    if(!document.hidden){ startValBundleRotate(); renderValFeaturedBundle(); }
  });

  /* ---- render ---------------------------------------------------------------- */

  function valOrdinal(n){
    const s = ['th','st','nd','rd'], v = n % 100;
    return n + (s[(v-20)%10] || s[v] || s[0]);
  }

  function valLiveEloOf(p){
    const tier = p.tier || p.peakTier || 0;
    return tier * 1000 + Math.min(Math.max(p.rr || 0, 0), 999);
  }

  // Skeleton rather than a spinner: the roster paints in well under a second and the slow parts
  // fill in beside it, so the panel is readable the whole time instead of blank then complete.
  function valLiveSkel(w){ return '<span class="val-live-skel" style="width:'+w+'px;" aria-hidden="true"></span>'; }

  function valLiveRankCellHtml(p, stagesRanks){
    if(p.tier == null){
      if(stagesRanks === 'loading') return '<span class="val-live-rank">'+valLiveSkel(74)+'</span>';
      return '<span class="val-live-rank val-live-dim">—</span>';
    }
    const name = valTierLabel(p.tier);
    const info = valTierInfo(p.tier);
    const icon = (info && info.small) ? '<img class="val-live-rank-icon" src="'+info.small+'" alt="">' : '';
    // 'badge' means this tier came off the roster Riot hands out with the match — the badge drawn
    // under the player's name in game. It's the right rank but carries no RR, so the RR slot says
    // where it came from rather than printing a "0 RR" that isn't true. See badgeOf() server-side.
    const fromBadge = p.rankSource === 'badge';
    const rrHtml = !p.tier ? ''
      : (fromBadge
          ? '<span class="val-live-rr val-live-dim">in-game badge</span>'
          : '<span class="val-live-rr">'+(p.rr||0)+' RR</span>');
    return '<span class="val-live-rank'+(fromBadge?' val-live-rank-badge':'')+'"'
      + (fromBadge ? ' data-tile-title="'+escapeHtml('Rank badge from the match itself — Riot hasn’t returned this player’s exact RR yet')+'"' : '')
      + '>'+icon
      + '<span class="val-live-rank-txt"><b>'+escapeHtml(name)+'</b>'
      + rrHtml
      + '</span></span>';
  }

  // Once a match is over the scoreboard replaces the comfort/elo column: what they *did* is
  // strictly more interesting than what they were likely to do, and it's the same slot so
  // nothing shifts when the result lands.
  function valLiveScoreCellHtml(row, final){
    if(!row){
      if(final && final.state === 'pending') return '<span class="val-live-comfort-cell">'+valLiveSkel(70)+'</span>';
      return '<span class="val-live-comfort-cell val-live-dim">—</span>';
    }
    const kd = row.deaths ? (row.kills / row.deaths) : row.kills;
    return '<span class="val-live-comfort-cell">'
      + '<span class="val-live-kda"><b>'+row.kills+'</b>/<b>'+row.deaths+'</b>/<b>'+row.assists+'</b></span>'
      + '<span class="val-live-kd '+(kd>=1?'up':'down')+'">'+kd.toFixed(2)+' K/D</span>'
      + '</span>';
  }

  function valLiveComfortCellHtml(p, stagesStats){
    if(!p.agentStats){
      if(stagesStats === 'loading') return '<span class="val-live-comfort-cell">'+valLiveSkel(96)+'</span>';
      return '<span class="val-live-comfort-cell val-live-dim">—</span>';
    }
    const s = p.agentStats;
    const meta = VAL_COMFORT_META[(p.comfort && p.comfort.label) || 'unknown'] || VAL_COMFORT_META.unknown;
    // colour is never the only signal — every chip carries its own glyph too
    let html = '<span class="val-live-comfort '+meta.cls+'"><span aria-hidden="true">'+meta.glyph+'</span>'+meta.label+'</span>';
    if(s.error){
      html += '<span class="val-live-wr val-live-dim">—</span>';
    } else if(!s.gamesOnAgent){
      html += '<span class="val-live-wr val-live-dim">0 of '+s.totalGames+'</span>';
    } else {
      const losses = s.gamesOnAgent - s.winsOnAgent;
      // a 1-0 rendered as "100%" is a lie the eye believes, so the percentage only appears once
      // there are enough games behind it to mean something
      let txt = s.winsOnAgent+'-'+losses;
      if(s.gamesOnAgent >= 3) txt += ' · ' + Math.round(s.winsOnAgent / s.gamesOnAgent * 100) + '%';
      html += '<span class="val-live-wr">'+txt+'</span>';
      // "62% on Jett" only means something next to "48% overall"
      if(s.totalGames >= 6 && s.gamesOnAgent >= 3){
        const agentPct = Math.round(s.winsOnAgent / s.gamesOnAgent * 100);
        const overallPct = Math.round(s.overallWins / s.totalGames * 100);
        const delta = agentPct - overallPct;
        if(delta !== 0){
          html += '<span class="val-live-delta '+(delta>0?'up':'down')+'">'
            + '<span aria-hidden="true">'+(delta>0?'▲':'▼')+'</span>'+Math.abs(delta)+'%</span>';
        }
      }
    }
    return '<span class="val-live-comfort-cell">'+html+'</span>';
  }

  function valLivePlayerRowHtml(p, idx, snap){
    const agent = valAgentByUuid(p.agentUuid);
    const stages = snap.stages || {};
    const tierColor = valTierColor(valTierLabel(p.tier));

    const agentHtml = p.agentUuid && agent
      ? '<img class="val-live-agent" src="'+(agent.portrait || agent.icon)+'" alt="">'
      : '<span class="val-live-agent val-live-agent-empty" aria-hidden="true">'+(p.agentLocked ? '' : '…')+'</span>';

    // incognito is a deliberate choice by that player; the rank and agent are shown either way,
    // and revealing the name is opt-in under Settings
    const showName = !p.incognito || state.valorant.live.showIncognito;
    const who = showName && p.name
      ? '<b>'+escapeHtml(p.name)+'</b><span class="val-live-tag">#'+escapeHtml(p.tag||'')+'</span>'
      : (p.incognito ? '<b class="val-live-dim">Incognito</b>' : '<b class="val-live-dim">'+(agent ? escapeHtml(agent.name) : 'Unknown')+'</b>');

    const partyHtml = p.party
      ? '<span class="val-live-stack'+(p.party.inferred?' inferred':'')+'" data-tile-title="'
        + escapeHtml(p.party.inferred
            ? 'Likely a '+p.party.size+'-stack — these players keep showing up in each other’s recent matches'
            : 'Queued together — party of '+p.party.size)
        + '">'+(p.party.inferred?'~':'')+escapeHtml(p.party.group)+p.party.size+'</span>'
      : '';

    const levelHtml = p.level ? '<span class="val-live-level">Lv '+p.level+'</span>' : '';
    const peakHtml = p.peakTier
      ? '<span class="val-live-peak">Peak '+escapeHtml(valTierLabel(p.peakTier))+(p.peakLegacy?'<span class="val-live-dagger" aria-hidden="true">†</span>':'')+'</span>'
      : '<span class="val-live-peak val-live-dim">—</span>';

    const ended = snap.phase === 'ended';
    const final = ended ? snap.final : null;
    const scoreRow = (final && final.rows) ? final.rows.find(r=> r.puuid === p.puuid) : null;

    let lastCell;
    if(ended) lastCell = valLiveScoreCellHtml(scoreRow, final);
    else if(snap.mode.teamBased) lastCell = valLiveComfortCellHtml(p, stages.stats);
    else lastCell = '<span class="val-live-comfort-cell"><span class="val-live-elo">'+(p.tier ? (p.tier*100 + Math.min(p.rr||0, 99)).toLocaleString() : '—')+'</span></span>';

    // the crown marks the highest *rank* in a live lobby; once the game is over the thing worth
    // marking is who actually finished on top, which is not usually the same player
    const isTop = !snap.mode.teamBased && (ended
      ? !!(scoreRow && scoreRow.place === 1)
      : !!(snap.lobby.highest && snap.lobby.highest.puuid === p.puuid));
    const placeHtml = (ended && scoreRow && scoreRow.place)
      ? '<span class="val-live-place'+(scoreRow.place<=3?' podium':'')+'">'+valOrdinal(scoreRow.place)+'</span>' : '';
    const detail = valLiveDetailHtml(p);

    return '<div class="val-live-player'+(p.isSelf?' is-self':'')+(isTop?' val-live-top':'')+(detail?' expandable':'')+'"'
      + ' style="--tier:'+tierColor+';" data-live-idx="'+idx+'">'
      + (isTop ? '<span class="val-live-crown" data-tile-title="'+escapeHtml(ended?'Finished top of the lobby':'Highest rank in this lobby')+'" aria-hidden="true">♛</span>' : '')
      + placeHtml
      + agentHtml
      + '<span class="val-live-ident">'+who+partyHtml+levelHtml+'</span>'
      + valLiveRankCellHtml(p, stages.ranks)
      + lastCell
      + peakHtml
      + detail
      + '</div>';
  }

  // The row-expand. The single most actionable thing about an off-agent player is what they
  // normally play, so their top agents in the same window sit one click away — along with the
  // season record the rank alone doesn't tell you. Returns '' when there'd be nothing to show,
  // which is also what makes the row expandable or not.
  function valLiveDetailHtml(p){
    const bits = [];
    const s = p.agentStats;
    if(s && !s.error && s.topAgents && s.topAgents.length){
      bits.push('<div class="val-live-detail-agents">'
        + s.topAgents.map(a=>{
            const info = valAgentByUuid(a.agentUuid);
            const wr = a.games >= 3 ? Math.round(a.wins / a.games * 100) + '%' : (a.wins + '-' + (a.games - a.wins));
            return '<span class="val-live-detail-agent'+(a.agentUuid === p.agentUuid ? ' current' : '')+'"'
              + ' data-tile-title="'+escapeHtml((info ? info.name : 'Unknown agent') + ' — ' + a.wins + ' of ' + a.games + ' won')+'">'
              + (info ? '<img src="'+(info.portrait || info.icon)+'" alt="">' : '')
              + '<span class="val-live-detail-agent-txt"><b>'+escapeHtml(info ? info.name : '?')+'</b>'
              + '<span>'+a.games+'g · '+wr+'</span></span></span>';
          }).join('')
        + '</div>');
    }
    const meta = [];
    if(p.seasonGames) meta.push('This act: '+p.seasonWins+'W of '+p.seasonGames+' games');
    if(p.leaderboardRank) meta.push('Leaderboard #'+p.leaderboardRank);
    if(s && s.partial) meta.push('Partial sample — not every recent match could be read');
    if(p.rankError === 'forbidden') meta.push('Riot wouldn’t share this player’s rank');
    else if(p.rankError === 'ratelimited') meta.push('Riot rate-limited this rank lookup — retrying');
    else if(p.rankError === 'timeout') meta.push('Rank lookup timed out — retrying');
    if(p.party) meta.push(p.party.inferred
      ? 'Likely queued with '+(p.party.size-1)+' other'+(p.party.size===2?'':'s')+' (party '+p.party.group+')'
      : 'Queued as a party of '+p.party.size+' (party '+p.party.group+')');
    if(meta.length) bits.push('<div class="val-live-detail-meta">'+escapeHtml(meta.join(' · '))+'</div>');
    return bits.length ? '<div class="val-live-detail">'+bits.join('')+'</div>' : '';
  }

  // "Who queued with who" is the one thing on this panel that isn't self-explanatory: the answer
  // is the A2/B3 chip next to a name, and a chip nobody can decode may as well not be there. So
  // the roster is followed by a line that says what the chips mean — or, when there aren't any,
  // why not, since "no stacks" and "couldn't tell" look identical otherwise.
  function valLivePartyLegendHtml(snap){
    const stacks = snap.lobby && snap.lobby.stacks ? snap.lobby.stacks : [];
    const stages = snap.stages || {};
    const bits = [];

    if(stacks.length){
      const confirmed = stacks.filter(s=> !s.inferred).length;
      const likely = stacks.length - confirmed;
      if(confirmed) bits.push('<span class="val-live-stack">A2</span> queued together — confirmed by Riot');
      if(likely) bits.push('<span class="val-live-stack inferred">~A2</span> likely a stack — these players keep turning up in each other’s recent competitive matches');
      bits.push('the letter is the party, the number its size; solo players get no chip');
    } else if(stages.stats === 'loading' || stages.parties === 'loading'){
      bits.push('Working out who queued together…');
    } else if(snap.mode.id !== 'competitive'){
      // the signal is built out of competitive match histories, so outside competitive there is
      // nothing to build it from — say that rather than implying everyone solo-queued
      bits.push('Stacks are only detected in competitive — Riot only shares party ids for your own party.');
    } else {
      bits.push('No stacks detected. Riot only confirms your own party, so the rest is inferred from how often these players appear in each other’s recent competitive matches.');
    }
    return '<div class="val-live-legend">'+bits.join(' · ')+'</div>';
  }

  function valLiveTierTileHtml(title, floorTier, rr, sub){
    const info = valTierInfo(floorTier);
    const icon = (info && info.small) ? '<img class="val-live-stat-icon" src="'+info.small+'" alt="">' : '';
    const pct = Math.max(0, Math.min(100, rr));
    const color = valTierColor(valTierLabel(floorTier));
    return '<div class="val-live-stat" style="--tier:'+color+';">'
      + '<div class="val-live-stat-lbl">'+escapeHtml(title)+'</div>'
      + '<div class="val-live-stat-main">'+icon+'<b>'+escapeHtml(valTierLabel(floorTier))+'</b><span class="val-live-rr">'+rr+' RR</span></div>'
      + '<div class="val-live-stat-bar"><div class="val-live-stat-fill" style="width:'+pct+'%;"></div></div>'
      + '<div class="val-live-stat-sub">'+escapeHtml(sub)+'</div>'
      + '</div>';
  }

  function valLiveTeamHtml(snap, players, cls, title, teamAgg, finalTeam){
    const stacks = (snap.lobby.stacks||[]).filter(s=> players.some(p=> s.puuids.includes(p.puuid)));
    let sub = '';
    // rounds won leads the header once the game is over — the average rank mattered going in
    if(finalTeam) sub += finalTeam.roundsWon + (finalTeam.won ? ' · won' : '');
    if(teamAgg) sub += (sub?' · ':'') + valTierLabel(teamAgg.avgTierFloor) + ' avg';
    if(stacks.length){
      const bits = stacks.map(s=> (s.inferred?'likely ':'') + s.size + '-stack');
      const solo = players.length - stacks.reduce((n,s)=> n + s.size, 0);
      sub += (sub?' · ':'') + bits.join(' + ') + (solo>0 ? ' + '+solo+' solo' : '');
    }
    return '<div class="val-live-team '+cls+'">'
      + '<div class="val-live-team-hdr"><span>'+escapeHtml(title)+'</span>'
      + (sub ? '<span class="val-live-team-sub">'+escapeHtml(sub)+'</span>' : '')
      + '</div>'
      + players.map(p=> valLivePlayerRowHtml(p, snap.players.indexOf(p), snap)).join('')
      + '</div>';
  }

  // Every path that repaints the panel also re-decides whether the poll loop should be running —
  // the panel becoming visible (or the helper coming back) is exactly when it should start, and
  // there's no other place that reliably sees all of those transitions.
  function renderValLive(){
    renderValLiveBody();
    syncValLivePolling();
    centreValLiveCard();
  }

  function renderValLiveBody(){
    const wrap = el('valLiveBody'); if(!wrap) return;
    const unavailable = valLiveUnavailable();
    el('valLiveUnavailable').style.display = unavailable ? 'block' : 'none';
    el('valLiveCard').style.display = unavailable ? 'none' : 'block';
    if(unavailable) return;

    el('valLiveAutoToggle').checked = !!state.valorant.live.enabled;

    // account picker only earns its space once there's more than one session to choose between,
    // and even then Auto is the default — pinning one is for when you want to watch a specific
    // account rather than whichever you happen to be playing
    const accounts = valLocalStatus.accounts || [];
    const sel = el('valLiveAccountSelect');
    sel.style.display = accounts.length > 1 ? '' : 'none';
    if(accounts.length > 1){
      sel.innerHTML = '<option value="">Auto — whichever is playing</option>'
        + accounts.map(a=> '<option value="'+escapeHtml(a)+'">'+escapeHtml(a)+'</option>').join('');
      sel.value = valLiveLabel();
    }

    const snap = valLiveState.data;
    const statusEl = el('valLiveStatusTxt');
    const errEl = el('valLiveErr');
    errEl.style.display = valLiveState.err ? 'block' : 'none';
    if(valLiveState.err) errEl.textContent = valLiveState.err;

    if(!valLocalStatus.connected){
      statusEl.innerHTML = '<span class="val-local-dot off"></span> Local helper not running — run <code>node scripts/valorant-local-server.mjs</code> on this machine';
      wrap.innerHTML = '<div class="val-live-empty">The live match panel reads your lobby from the local helper on this machine. Start it, then come back — see README.md.</div>';
      return;
    }
    if(!state.valorant.localServerToken){
      statusEl.innerHTML = '<span class="val-local-dot off"></span> No local helper token saved';
      wrap.innerHTML = '<div class="val-live-empty">Paste the token the local helper printed into <b>Settings → Valorant Local Helper</b> to let this page read your lobby.</div>';
      return;
    }

    const dot = (snap && (snap.phase === 'pregame' || snap.phase === 'coregame')) ? 'on'
      : (valLiveState.status === 'error' || valLiveState.status === 'stopped' ? 'off' : 'on');
    let statusTxt;
    if(valLiveState.status === 'stopped') statusTxt = 'Live tracking paused';
    else if(!state.valorant.live.enabled) statusTxt = 'Auto-refresh off';
    else if(snap && snap.phase === 'pregame') statusTxt = 'Agent Select';
    else if(snap && snap.phase === 'coregame') statusTxt = 'In Game';
    else if(snap && snap.phase === 'ended') statusTxt = 'Last match' + (snap.endedAt ? ' · ended '+valTimeAgo(snap.endedAt) : '');
    else if(snap && snap.auto && snap.auto.accounts.length > 1) statusTxt = 'Watching '+snap.auto.accounts.length+' accounts for a match…';
    else statusTxt = 'Watching for a match…';
    // when auto-detect picked the account, say which one — otherwise a lobby full of strangers
    // gives you no way to tell whether it found the right login
    const shownLabel = snap && snap.phase !== 'none' && snap.label ? snap.label : '';
    statusEl.innerHTML = '<span class="val-local-dot '+dot+'"></span> '+escapeHtml(statusTxt)
      + (shownLabel ? ' <span class="val-live-dim">· '+escapeHtml(shownLabel)+'</span>' : '')
      + (snap && snap.session && snap.session.region ? ' <span class="val-live-dim">· '+escapeHtml(String(snap.session.region).toUpperCase())+'</span>' : '');

    if(!snap || snap.phase === 'none'){
      wrap.innerHTML = '<div class="val-live-empty">'
        + (valLiveState.status === 'stopped'
            ? 'Fix the problem above, then hit ⟳ to start watching again.'
            : 'Not in a match. Start one and this fills in on its own — agent select included.')
        + '</div>';
      applyValTileTitles(wrap);
      return;
    }

    ensureValMapDb();
    const mapInfo = (valMapCache && snap.map && snap.map.id) ? valMapCache[String(snap.map.id).toLowerCase()] : null;
    const mapName = (mapInfo && mapInfo.name) || (String(snap.map.id||'').split('/').pop() || 'Unknown map');

    const stages = snap.stages || {};
    const lobby = snap.lobby || {};
    const ended = snap.phase === 'ended';
    const final = ended && snap.final && snap.final.state === 'done' ? snap.final : null;
    let html = ended ? valBreakHtml(snap) : '';

    // ---- summary strip
    html += '<div class="val-live-summary">';
    // the result leads once there is one — it's the thing you came back to the screen for
    if(ended){
      let main, sub, cls = '';
      if(final && snap.mode.teamBased){
        const scores = Object.keys(final.teams).map(k=> final.teams[k].roundsWon || 0).sort((a,b)=> b-a);
        main = final.myTeamWon == null ? 'Match over' : (final.myTeamWon ? 'Victory' : 'Defeat');
        cls = final.myTeamWon == null ? '' : (final.myTeamWon ? ' win' : ' loss');
        sub = scores.length >= 2 ? scores[0]+'–'+scores[1] : 'Final score unavailable';
      } else if(final && final.place){
        main = valOrdinal(final.place)+' of '+final.rows.length;
        cls = final.place === 1 ? ' win' : '';
        sub = 'Final placing';
      } else if(snap.final && snap.final.state === 'pending'){
        main = 'Match over'; sub = 'Waiting for Riot to publish the scoreboard…';
      } else {
        main = 'Match over'; sub = (snap.final && snap.final.note) || 'Scoreboard unavailable';
      }
      html += '<div class="val-live-stat val-live-result'+cls+'">'
        + '<div class="val-live-stat-lbl">Result</div>'
        + '<div class="val-live-stat-main"><b>'+escapeHtml(main)+'</b></div>'
        + '<div class="val-live-stat-sub">'+escapeHtml(sub)+'</div>'
        + '</div>';
    }
    if(lobby.rankedCount){
      const sub = lobby.rankedCount + ' of ' + snap.players.length + ' ranked'
        + (lobby.peakDerivedCount ? ' · ' + lobby.peakDerivedCount + ' from peak' : '');
      html += valLiveTierTileHtml('Lobby average', lobby.avgTierFloor, lobby.avgTierRr, sub);
      if(lobby.highest){
        const hi = snap.players.find(p=> p.puuid === lobby.highest.puuid);
        const hiName = hi && (!hi.incognito || state.valorant.live.showIncognito) && hi.name ? hi.name : 'Incognito';
        html += '<div class="val-live-stat" style="--tier:'+valTierColor(valTierLabel(lobby.highest.tier))+';">'
          + '<div class="val-live-stat-lbl">Highest rank</div>'
          + '<div class="val-live-stat-main"><span class="val-live-crown" aria-hidden="true">♛</span><b>'+escapeHtml(valTierLabel(lobby.highest.tier))+'</b><span class="val-live-rr">'+lobby.highest.rr+' RR</span></div>'
          + '<div class="val-live-stat-sub">'+escapeHtml(hiName)+(lobby.highest.fromPeak?' (peak)':'')+'</div>'
          + '</div>';
      }
    } else if(stages.ranks === 'loading'){
      html += '<div class="val-live-stat">'+valLiveSkel(150)+'</div>';
    }
    const phaseTxt = snap.phase === 'pregame' ? 'Agent Select' : (ended ? 'Finished '+valTimeAgo(snap.endedAt) : 'In Game');
    html += '<div class="val-live-stat">'
      + '<div class="val-live-stat-lbl">Match</div>'
      + '<div class="val-live-stat-main"><b>'+escapeHtml(snap.mode.label)+'</b></div>'
      + '<div class="val-live-stat-sub">'+escapeHtml(mapName + ' · ' + phaseTxt)+'</div>'
      + '</div>';
    html += '</div>';

    if(ended){
      html += '<div class="val-live-progress">Showing the match you just played — this stays until your next game starts.</div>';
    }

    // a rank lookup Riot squeezed out is retried on later polls rather than left as a dash — say
    // so, otherwise a row showing the in-game badge looks like the panel gave up on it
    if(stages.ranksRetrying && stages.ranksPending){
      html += '<div class="val-live-progress">Riot didn’t answer '+stages.ranksPending
        + (stages.ranksPending === 1 ? ' rank lookup' : ' rank lookups')
        + ' — retrying. Ranks shown meanwhile come from the in-game badge (no RR).</div>';
    }

    if(stages.stats === 'loading' && stages.statsTotal){
      html += '<div class="val-live-progress">Reading recent matches — '+stages.statsDone+' of '+stages.statsTotal+' players done…</div>';
    } else if(stages.statsNote){
      html += '<div class="val-live-progress">'+escapeHtml(stages.statsNote)+'</div>';
    }

    // ---- roster. Sorting waits until the ranks land, otherwise rows jump under the pointer
    // halfway through a load.
    const sortable = stages.ranks !== 'loading' || !!final;
    // once there's a scoreboard it decides the order — that's what a standing is. Before that,
    // rank is the only thing worth ordering by.
    const finalBy = new Map((final ? final.rows : []).map(r=> [r.puuid, r]));
    const byRank = final
      ? (a,b)=>{
          const ra = finalBy.get(a.puuid), rb = finalBy.get(b.puuid);
          if(!snap.mode.teamBased) return (ra ? ra.place : 99) - (rb ? rb.place : 99);
          return (rb ? rb.score : -1) - (ra ? ra.score : -1);
        }
      : (a,b)=> valLiveEloOf(b) - valLiveEloOf(a);

    if(!snap.mode.teamBased){
      // deathmatch and friends: one leaderboard, highest rank first — the whole question here is
      // "who in this lobby is going to be a problem"
      const rows = sortable ? snap.players.slice().sort(byRank) : snap.players.slice();
      html += '<div class="val-live-teams">' + valLiveTeamHtml(snap, rows, 'flat', snap.mode.label + ' lobby', null) + '</div>';
    } else {
      const allies = snap.players.filter(p=> p.teamId === snap.me.teamId);
      const enemies = snap.players.filter(p=> p.teamId !== snap.me.teamId);
      if(sortable){ allies.sort(byRank); enemies.sort(byRank); }
      const ft = final ? final.teams : null;
      html += '<div class="val-live-teams">';
      html += valLiveTeamHtml(snap, allies, 'ally', 'Your team', lobby.teams && lobby.teams[snap.me.teamId], ft && ft[snap.me.teamId]);
      if(enemies.length){
        const enemyTeamId = enemies[0].teamId;
        html += valLiveTeamHtml(snap, enemies, 'enemy', 'Enemies', lobby.teams && lobby.teams[enemyTeamId], ft && ft[enemyTeamId]);
      } else if(snap.phase === 'pregame'){
        html += '<div class="val-live-team enemy"><div class="val-live-team-hdr"><span>Enemies</span></div>'
          + '<div class="val-live-empty">Riot doesn’t reveal the enemy team during agent select — they appear the moment the match starts.</div></div>';
      }
      html += '</div>';
    }

    html += valLivePartyLegendHtml(snap);

    wrap.innerHTML = html;
    applyValTileTitles(wrap);
  }

  /* ---- between matches ----
     The wait for the next queue is time already spent looking at this panel, so a match that has just
     ended offers one daily short enough to fit in it. One per match, none once the dailies are done,
     and none for a match that ended a while ago: opening the panel later isn't a queue. */
  const VAL_BREAK_MAX_MIN = 5, VAL_BREAK_WINDOW_MS = 15*60*1000;
  const valBreak = { match:'', item:'', state:'' }; // this visit only; state: '' | 'done' | 'skipped'
  function valBreakHtml(snap){
    if(!appCanWrite() || !snap.endedAt || Date.now() - snap.endedAt > VAL_BREAK_WINDOW_MS) return '';
    const key = String(snap.matchId || snap.endedAt);
    if(valBreak.match !== key) Object.assign(valBreak, { match: key, item:'', state:'' });
    if(valBreak.state === 'skipped') return '';
    if(valBreak.state === 'done') return '<div class="val-break" role="status"><span><b>Done.</b> Back to the next one.</span></div>';
    const find = id =>{ const c = state.checklists.find(x=> x.items.some(i=> i.id === id)); return c ? { c, it: c.items.find(i=> i.id === id) } : null; };
    let pick = find(valBreak.item);
    if(!pick || !playItemOpen(pick.c, pick.it)) // keep the same one between polls while it is still open
      pick = buildDailiesQueue().map(q=> find(q.itemId)).find(x=> (x.it.durationMin||5) <= VAL_BREAK_MAX_MIN && playItemOpen(x.c, x.it)) || null;
    if(!pick) return '';
    valBreak.item = pick.it.id;
    return '<div class="val-break"><span>Queue break: <b>' + escapeHtml(pick.it.text) + '</b>, ' + (pick.it.durationMin||5) + ' min</span>'
      + '<button type="button" class="btn btn-primary btn-sm" data-val-break="done">Done</button>'
      + '<button type="button" class="btn btn-ghost btn-sm" data-val-break="skipped">Not now</button></div>';
  }
  el('valSubtabLive').addEventListener('click', e=>{
    const b = e.target.closest('[data-val-break]');
    if(!b) return;
    const c = state.checklists.find(x=> x.items.some(i=> i.id === valBreak.item));
    if(b.dataset.valBreak === 'done' && c){
      if(!setItemDone(c, c.items.find(i=> i.id === valBreak.item), true)) return;
      if(c.items.every(i=> i.done)) celebrateChecklistComplete();
      renderChecklists(); renderHabits(); updateExpUI();
    }
    valBreak.state = b.dataset.valBreak;
    renderValLive();
  });

  /* ---- listeners: delegated to #valSubtabLive, which renderValLive() never replaces ---- */
  el('valSubtabLive').addEventListener('click', e=>{
    const row = e.target.closest('.val-live-player.expandable');
    if(row && el('valLiveBody').contains(row)) row.classList.toggle('expanded');
  });

  el('valLiveRefreshBtn').addEventListener('click', ()=>{
    valLiveState.status = 'idle'; valLiveState.err = ''; valLiveState.code = ''; valLiveState.backoff = 0;
    stopValLivePolling();
    renderValLive();
    syncValLivePolling();
  });

  el('valLiveAutoToggle').addEventListener('change', ()=>{
    state.valorant.live.enabled = el('valLiveAutoToggle').checked;
    save();
    if(state.valorant.live.enabled){ valLiveState.status = 'idle'; valLiveState.err = ''; valLiveState.backoff = 0; }
    stopValLivePolling();
    renderValLive();
    syncValLivePolling();
  });

  el('valLiveAccountSelect').addEventListener('change', ()=>{
    state.valorant.live.label = el('valLiveAccountSelect').value;
    save();
    valLiveState.data = null; valLiveState.status = 'idle'; valLiveState.err = ''; valLiveState.backoff = 0;
    stopValLivePolling();
    renderValLive();
    syncValLivePolling();
  });

  /* ---- Settings controls ---- */
  el('valLiveRegionSelect').addEventListener('change', ()=>{
    state.valorant.live.regionOverride = el('valLiveRegionSelect').value;
    save();
    valLiveState.data = null; valLiveState.status = 'idle'; valLiveState.err = ''; valLiveState.backoff = 0;
    stopValLivePolling(); syncValLivePolling();
  });
  el('valLiveDepthSelect').addEventListener('change', ()=>{
    state.valorant.live.historyDepth = parseInt(el('valLiveDepthSelect').value, 10) || 10;
    save();
  });
  el('valLiveEnemyStats').addEventListener('change', ()=>{
    state.valorant.live.showEnemyStats = el('valLiveEnemyStats').checked;
    save();
  });
  el('valLiveShowIncognito').addEventListener('change', ()=>{
    state.valorant.live.showIncognito = el('valLiveShowIncognito').checked;
    save();
    renderValLive();
  });

  /* ================= DEATHMATCH HISTORY (its own sub-tab) =================
     Your recent deathmatches, read back after the game from the HenrikDev API — the same key and
     the same browser-side calls the RR Tracker uses, so there is no local helper involved and it
     works from any device. Each game shows the lobby's average rank, its highest-ranked player, and
     how many players ranked above you that you finished ahead of. Read README's "Deathmatch
     history" before touching it. Five rules:
     - A deathmatch carries NO ranks: every player's tier comes back "Unrated" (measured against
       both HenrikDev and Riot's own match-details). So each player is one /v3/by-puuid/mmr call,
       and it all goes through valHenrikGet() in the last lane, so a click on the RR Tracker never
       waits behind a backfill. Ranks are memoized per puuid.
     - state.valorant.dm.games[accountId] holds a COMPACT summary per game (short keys, VAL_DM_CAP
       per account): it rides the shared blob re-uploaded on every save. Full leaderboards are a
       per-device localStorage cache (rebuildable — expanding a game refetches it if missing).
     - A complete summary (c:1) is never rewritten: "ranked above you" is measured against your
       rank when the game was read, and a later rank-up must not change what an old game meant.
     - Keyed by RR Tracker account id, so a rename there costs nothing; only accounts listed in
       state.valorant.dm.tracked are read (the RR Tracker also follows friends).
     - Syncing writes, so it is gated on appCanWrite(); a guest still sees the stored history. */
  const VAL_DM_CAP = 20;
  const VAL_DM_DEPTH = 10;                     // recent deathmatches looked at per account
  const VAL_DM_SYNC_GAP_MS = 3 * 60 * 1000;    // re-check this often while the tab sits open
  const VAL_DM_RANK_TTL_MS = 6 * 60 * 60 * 1000;
  const VAL_DM_BOARDS_KEY = 'p25-dm-boards';
  const VAL_DM_BOARDS_CAP = 60;
  const valDm = {
    busy:false, lastAt:0, err:'', accErr:{}, progress:'',
    filter:'all', open:'', timer:null, boardBusy:'',
    rankMemo: new Map(),   // puuid -> { at, t, rr, pk, e }
  };

  /* ---- state access ---- */
  function valDmState(){
    if(!state.valorant.dm || typeof state.valorant.dm !== 'object') state.valorant.dm = { tracked:[], games:{} };
    if(!Array.isArray(state.valorant.dm.tracked)) state.valorant.dm.tracked = [];
    if(!state.valorant.dm.games || typeof state.valorant.dm.games !== 'object') state.valorant.dm.games = {};
    return state.valorant.dm;
  }
  function valDmAccName(acc){ return acc ? acc.name + '#' + acc.tag : ''; }
  function valDmTrackedAccounts(){
    const ids = valDmState().tracked;
    return state.valorant.accounts.filter(a=> ids.includes(a.id));
  }
  function valDmHas(accId, matchId){
    const list = valDmState().games[accId];
    return Array.isArray(list) ? list.find(s=> s.id === matchId) : null;
  }
  // Newest first, across the picked account(s), each tagged with the account it belongs to.
  function valDmEntries(){
    const accs = valDmTrackedAccounts();
    const pick = accs.some(a=> a.id === valDm.filter) ? valDm.filter : 'all';
    const out = [];
    accs.forEach(acc=>{
      if(pick !== 'all' && pick !== acc.id) return;
      (valDmState().games[acc.id] || []).forEach(s=> out.push({ acc, s }));
    });
    return out.sort((a,b)=> (b.s.t||0) - (a.s.t||0));
  }
  function valDmMerge(accId, s){
    const games = valDmState().games;
    const list = Array.isArray(games[accId]) ? games[accId].slice() : [];
    const i = list.findIndex(x=> x.id === s.id);
    if(i >= 0 && (list[i].c || JSON.stringify(list[i]) === JSON.stringify(s))) return false;
    if(i >= 0) list[i] = s; else list.push(s);
    list.sort((a,b)=> (b.t||0) - (a.t||0));
    games[accId] = list.slice(0, VAL_DM_CAP);
    return true;
  }

  /* ---- full leaderboards: a per-device cache, never the shared row ---- */
  function valDmBoards(){
    try{ return JSON.parse(localStorage.getItem(VAL_DM_BOARDS_KEY) || '{}') || {}; }catch(e){ return {}; }
  }
  function valDmPutBoard(matchId, board){
    try{
      const all = valDmBoards();
      all[matchId] = board;
      const ids = Object.keys(all);
      if(ids.length > VAL_DM_BOARDS_CAP){
        ids.sort((a,b)=> (all[a].t||0) - (all[b].t||0));
        ids.slice(0, ids.length - VAL_DM_BOARDS_CAP).forEach(id=> delete all[id]);
      }
      localStorage.setItem(VAL_DM_BOARDS_KEY, JSON.stringify(all));
    }catch(e){ /* a full or blocked store only means the board is refetched when opened */ }
  }

  /* ---- reading one game ---- */
  // Placement is the in-game deathmatch order: kills, then score, then fewest deaths.
  function valDmRowsFromMatch(m){
    const rows = (m.players || []).map(p=> ({
      puuid: p.puuid, n: p.name || '', tag: p.tag || '',
      k: (p.stats && p.stats.kills) || 0, d: (p.stats && p.stats.deaths) || 0,
      a: (p.stats && p.stats.assists) || 0, s: (p.stats && p.stats.score) || 0,
      t: null, rr: 0, pk: 0, e: 'pending', pl: 0,
    }));
    rows.sort((a,b)=> b.k - a.k || b.s - a.s || a.d - b.d);
    rows.forEach((r,i)=> { r.pl = i + 1; });
    return rows;
  }

  async function valDmRank(region, platform, puuid){
    const hit = valDm.rankMemo.get(puuid);
    if(hit && Date.now() - hit.at < VAL_DM_RANK_TTL_MS) return hit;
    const res = await valHenrikGet('/v3/by-puuid/mmr/'+region+'/'+platform+'/'+encodeURIComponent(puuid), 2);
    let out;
    if(res.ok && res.json && res.json.data){
      const d = res.json.data;
      out = {
        t: (d.current && d.current.tier && d.current.tier.id) || 0,
        rr: (d.current && d.current.rr) || 0,
        pk: (d.peak && d.peak.tier && d.peak.tier.id) || 0, e: '',
      };
    } else if(res.status === 404){
      out = { t:0, rr:0, pk:0, e:'' };     // no ranked data at all: an answer, not a failure
    } else {
      return { t:null, rr:0, pk:0, e:'pending' };   // not cached: the next sync retries it
    }
    out.at = Date.now();
    valDm.rankMemo.set(puuid, out);
    return out;
  }

  async function valDmResolveRanks(acc, rows){
    for(const r of rows){
      if(r.e !== 'pending') continue;
      const k = await valDmRank(acc.region, acc.platform, r.puuid);
      r.t = k.t; r.rr = k.rr; r.pk = k.pk; r.e = k.e;
    }
  }

  // The rank someone is compared at: this act's, or their peak when they haven't placed this act
  // (half a deathmatch lobby typically hasn't). Neither is "unrated" and is left out of every
  // comparison rather than being counted as Iron — the same rule Live Match's computeLobby() uses.
  function valDmEff(r){
    if(r.t > 0) return { t:r.t, rr:r.rr || 0, pk:false };
    if(r.pk) return { t:r.pk, rr:0, pk:true };
    return null;
  }
  const valDmWho = r => (r && r.n ? r.n + '#' + r.tag : '');

  // The compact record kept in the shared row, from one account's seat. Short keys on purpose.
  // ab/bt are the headline: players ranked above you, and how many of those you finished ahead
  // of — against your rank ON THAT ACCOUNT, so a smurf game is judged against the smurf's rank.
  function valDmSummarize(m, rows, me, prev){
    const rated = rows.map(r=> ({ r, e: valDmEff(r) })).filter(x=> x.e);
    // the RR cap keeps one Radiant's combined score from dragging the average up by whole tiers
    const avg = rated.length ? Math.round(rated.reduce((t,x)=> t + x.e.t * 100 + Math.min(Math.max(x.e.rr,0),99), 0) / rated.length) : 0;
    const hiX = rated.slice().sort((a,b)=> b.e.t - a.e.t || (b.r.rr||0) - (a.r.rr||0))[0] || null;
    const mine = valDmEff(me);
    const others = rows.filter(r=> r !== me);
    const above = mine ? others.filter(r=>{ const e = valDmEff(r); return e && e.t > mine.t; }) : null;
    const beat = above ? above.filter(r=> r.pl > me.pl) : null;
    const best = others.filter(r=> r.pl > me.pl && valDmEff(r))
      .sort((a,b)=> valDmEff(b).t - valDmEff(a).t || (b.rr||0) - (a.rr||0))[0] || null;
    const meta = m.metadata || {};
    return {
      id: meta.match_id, t: Date.parse(meta.started_at) || 0,
      map: (meta.map && meta.map.name) || '',
      n: rows.length, pl: me.pl, k: me.k, d: me.d,
      mt: mine ? mine.t : 0, mpk: mine && mine.pk ? 1 : 0,
      avg, rk: rated.length,
      hi: hiX ? { n: valDmWho(hiX.r), t: hiX.e.t, rr: hiX.r.rr || 0, pk: hiX.e.pk ? 1 : 0, me: hiX.r === me ? 1 : 0 } : null,
      ab: above ? above.length : -1, bt: beat ? beat.length : -1,
      bb: best ? { n: valDmWho(best), t: valDmEff(best).t, pk: valDmEff(best).pk ? 1 : 0 } : null,
      ra: (prev && prev.ra) || Date.now(),
      c: rows.every(r=> r.e !== 'pending') ? 1 : 0,
    };
  }
  function valDmFindMe(acc, rows){
    const n = acc.name.toLowerCase(), t = acc.tag.toLowerCase();
    return rows.find(r=> r.n.toLowerCase() === n && r.tag.toLowerCase() === t) || null;
  }
  function valDmBoardFrom(rows, me, t){
    return { t, rows: rows.map(r=> ({ n:r.n, tag:r.tag, pl:r.pl, k:r.k, d:r.d, a:r.a, t:r.t, rr:r.rr, pk:r.pk, e:r.e, me: r === me ? 1 : 0 })) };
  }

  /* ---- sync ---- */
  function valDmPaneVisible(){
    const pane = el('valSubtabDm');
    return !document.hidden && !!pane && pane.offsetParent !== null;
  }
  function valDmCanSync(){
    return !!state.valorant.apiKey && appCanWrite() && valDmTrackedAccounts().length > 0;
  }
  // Cheap when it decides to do nothing: called from every render of the pane.
  function maybeSyncValDm(force){
    if(valDm.busy || !valDmCanSync() || !valDmPaneVisible()) return;
    if(!force && valDm.lastAt && Date.now() - valDm.lastAt < VAL_DM_SYNC_GAP_MS) return;
    syncValDm();
  }

  async function syncValDm(){
    if(valDm.timer){ clearTimeout(valDm.timer); valDm.timer = null; }
    valDm.busy = true; valDm.err = ''; valDm.accErr = {}; valDm.progress = 'Checking for new deathmatches…';
    renderValDm();
    try{
      // 1. each account's recent deathmatches — one call each, full scoreboards included
      const jobs = [];
      for(const acc of valDmTrackedAccounts()){
        const res = await valHenrikGet('/v4/matches/'+acc.region+'/'+acc.platform+'/'+encodeURIComponent(acc.name)+'/'+encodeURIComponent(acc.tag)+'?mode=deathmatch&size='+VAL_DM_DEPTH, 2);
        if(!res.ok || !res.json || !Array.isArray(res.json.data)){
          const msg = res.json && res.json.errors && res.json.errors[0] && res.json.errors[0].message;
          valDm.accErr[acc.id] = msg || ('HenrikDev didn’t return matches (HTTP '+res.status+').');
          continue;
        }
        res.json.data.forEach(m=>{
          const id = m && m.metadata && m.metadata.match_id;
          if(!id) return;
          const have = valDmHas(acc.id, id);
          if(have && have.c) return;
          jobs.push({ acc, m, have });
        });
      }
      // 2. newest first, so the rate limit is spent on what you just played. A game two tracked
      //    accounts were both in is ranked once — the memo makes the second seat free.
      jobs.sort((a,b)=> (Date.parse(b.m.metadata.started_at)||0) - (Date.parse(a.m.metadata.started_at)||0));
      for(let i = 0; i < jobs.length; i++){
        const { acc, m, have } = jobs[i];
        valDm.progress = 'Reading game '+(i+1)+' of '+jobs.length+' — '+((m.metadata.map && m.metadata.map.name) || 'deathmatch')+'…';
        renderValDm();
        const rows = valDmRowsFromMatch(m);
        const me = valDmFindMe(acc, rows);
        if(!me) continue;
        await valDmResolveRanks(acc, rows);
        const s = valDmSummarize(m, rows, me, have);
        valDmPutBoard(s.id, valDmBoardFrom(rows, me, s.t));
        // saved per game, so a long backfill that's interrupted keeps what it already read
        if(valDmMerge(acc.id, s)) save();
        renderValDm();
      }
    }catch(e){
      valDm.err = (e && e.message) || 'Could not read your deathmatches.';
    }finally{
      valDm.busy = false; valDm.progress = ''; valDm.lastAt = Date.now();
    }
    // keep looking while the tab sits open — "play a game, alt-tab back" should just work
    valDm.timer = setTimeout(()=>{ valDm.timer = null; maybeSyncValDm(true); }, VAL_DM_SYNC_GAP_MS);
    renderValDm();
  }

  // A game whose board isn't cached on this device (read on another device, or the cache was
  // cleared): one match call plus memoized rank lookups.
  async function loadValDmBoard(acc, matchId){
    if(valDm.boardBusy || !state.valorant.apiKey) return;
    valDm.boardBusy = matchId; renderValDm();
    try{
      const res = await valHenrikGet('/v4/match/'+acc.region+'/'+encodeURIComponent(matchId), 2);
      const m = res.ok && res.json && res.json.data;
      if(m){
        const rows = valDmRowsFromMatch(m);
        await valDmResolveRanks(acc, rows);
        valDmPutBoard(matchId, valDmBoardFrom(rows, valDmFindMe(acc, rows), Date.parse(m.metadata.started_at) || 0));
      }
    }finally{ valDm.boardBusy = ''; renderValDm(); }
  }

  /* ---- render ---- */
  function valDmMapName(map){
    const s = String(map || '');
    if(s.indexOf('/') < 0) return s || 'Unknown map';
    // games read before this moved to HenrikDev stored Riot's map path
    const m = valMapCache ? valMapCache[s.toLowerCase()] : null;
    return (m && m.name) || s.split('/').pop() || 'Unknown map';
  }
  function valDmTierHtml(tier, cls){
    const info = valTierInfo(tier);
    return (info && info.small ? '<img class="'+(cls||'val-dm-ico')+'" src="'+info.small+'" alt="">' : '');
  }
  function valDmPlayerName(n){ return n ? escapeHtml(n) : '<span class="val-live-dim">Unknown player</span>'; }

  function valDmVerdict(s){
    if(!s.c && s.ab <= 0) return { cls:'pending', text:'Ranks still loading…' };
    if(s.ab < 0) return { cls:'muted', text:'You’re unrated on this account' };
    if(s.ab === 0) return s.hi && s.hi.me
      ? { cls:'top', text:'You were the highest rank here' }
      : { cls:'muted', text:'Nobody ranked above you' };
    const cls = s.bt === s.ab ? 'all' : (s.bt > 0 ? 'some' : 'none');
    return { cls, text:'Beat '+s.bt+' of '+s.ab+' ranked above you', pct: Math.round(s.bt / s.ab * 100) };
  }

  function valDmTallyHtml(entries){
    const done = entries.filter(e=> e.s.c);
    if(!done.length) return '';
    const n = done.length;
    const avgPlace = done.reduce((t,e)=> t + (e.s.pl||0), 0) / n;
    const above = done.filter(e=> e.s.ab > 0);
    const ab = above.reduce((t,e)=> t + e.s.ab, 0), bt = above.reduce((t,e)=> t + e.s.bt, 0);
    const lobbies = done.filter(e=> e.s.avg > 0);
    const avgElo = lobbies.length ? Math.round(lobbies.reduce((t,e)=> t + e.s.avg, 0) / lobbies.length) : 0;
    let best = null;
    done.forEach(e=>{ if(e.s.bb && (!best || e.s.bb.t > best.s.bb.t)) best = e; });

    let html = '<div class="val-live-summary val-dm-tally">';
    html += '<div class="val-live-stat"><div class="val-live-stat-lbl">Games</div>'
      + '<div class="val-live-stat-main"><b class="val-dm-plain">'+n+'</b><span class="val-live-rr">avg '+valOrdinal(Math.round(avgPlace))+' place</span></div>'
      + '<div class="val-live-stat-sub">'+done.filter(e=> e.s.pl === 1).length+' won outright</div></div>';
    if(ab){
      const pct = Math.round(bt / ab * 100);
      html += '<div class="val-live-stat val-dm-pride-stat"><div class="val-live-stat-lbl">Higher ranks beaten</div>'
        + '<div class="val-live-stat-main"><b>'+pct+'%</b><span class="val-live-rr">'+bt+' of '+ab+'</span></div>'
        + '<div class="val-live-stat-bar"><div class="val-live-stat-fill" style="width:'+pct+'%;"></div></div>'
        + '<div class="val-live-stat-sub">players ranked above you that you finished ahead of</div></div>';
    }
    if(best){
      const b = best.s.bb;
      html += '<div class="val-live-stat" style="--tier:'+valTierColor(valTierLabel(b.t))+';"><div class="val-live-stat-lbl">Best scalp</div>'
        + '<div class="val-live-stat-main">'+valDmTierHtml(b.t, 'val-live-stat-icon')+'<b>'+escapeHtml(valTierLabel(b.t))+(b.pk?' <span class="val-live-dim">(peak)</span>':'')+'</b></div>'
        + '<div class="val-live-stat-sub">'+valDmPlayerName(b.n)+' · '+escapeHtml(valDmMapName(best.s.map))+'</div></div>';
    }
    if(avgElo) html += valLiveTierTileHtml('Average lobby', Math.floor(avgElo/100), avgElo % 100, 'across '+lobbies.length+' game'+(lobbies.length===1?'':'s'));
    return html + '</div>';
  }

  function valDmBoardHtml(e){
    const s = e.s;
    const board = valDmBoards()[s.id];
    if(!board){
      return '<div class="val-dm-board-note">'+(valDm.boardBusy === s.id ? 'Loading the full leaderboard…'
        : (state.valorant.apiKey ? 'Loading the full leaderboard…' : 'Add your HenrikDev API key (RR Tracker) to see the full leaderboard.'))+'</div>';
    }
    // `me` is per seat: on a game two tracked accounts shared, mark the one this row belongs to
    const n = e.acc.name.toLowerCase(), t = e.acc.tag.toLowerCase();
    return '<div class="val-dm-board">' + board.rows.map(r=>{
      const isMe = r.n.toLowerCase() === n && r.tag.toLowerCase() === t;
      const eff = r.t > 0 ? r.t : (r.pk || 0);
      const higher = s.ab >= 0 && eff > s.mt && !isMe;
      const beaten = higher && r.pl > s.pl;
      const rank = eff
        ? valDmTierHtml(eff)+'<span>'+escapeHtml(valTierLabel(eff))+(r.t > 0 ? '' : ' <span class="val-live-dim">peak</span>')+'</span>'
        : '<span class="val-live-dim">'+(r.e === 'pending' ? 'Not read yet' : 'Unrated')+'</span>';
      const mark = beaten ? '<span class="val-dm-mark beat" title="Ranked above you — you finished ahead">✓ beat</span>'
        : (higher ? '<span class="val-dm-mark" title="Ranked above you">▲</span>' : '');
      return '<div class="val-dm-brow'+(isMe?' is-self':'')+'" style="--tier:'+valTierColor(eff ? valTierLabel(eff) : '')+';">'
        + '<span class="val-dm-bpl">'+r.pl+'</span>'
        + '<span class="val-dm-bname">'+valDmPlayerName(r.n ? r.n+'#'+r.tag : '')+mark+'</span>'
        + '<span class="val-dm-brank">'+rank+'</span>'
        + '<span class="val-dm-bkda">'+r.k+' / '+r.d+' / '+r.a+'</span>'
        + '</div>';
    }).join('') + '</div>';
  }

  function valDmRowHtml(e, showAcc){
    const s = e.s, key = e.acc.id+'|'+s.id;
    const v = valDmVerdict(s);
    const avgTier = s.avg ? Math.floor(s.avg/100) : 0;
    const open = valDm.open === key;
    const kd = s.d ? (s.k / s.d).toFixed(2) : String(s.k);
    let html = '<div class="val-dm-game'+(open?' open':'')+(s.pl === 1?' first':'')+'">'
      + '<button type="button" class="val-dm-row" data-dmkey="'+encodeURIComponent(key)+'" aria-expanded="'+open+'">'
      + '<span class="val-dm-place"><b>'+valOrdinal(s.pl)+'</b><span>of '+s.n+'</span></span>'
      + '<span class="val-dm-where"><b>'+escapeHtml(valDmMapName(s.map))+'</b>'
      +   '<span>'+escapeHtml(valTimeAgo(s.t))+(showAcc ? ' · '+escapeHtml(e.acc.name) : '')+'</span></span>'
      + '<span class="val-dm-kd"><b>'+s.k+'/'+s.d+'</b><span>'+kd+' K/D</span></span>'
      + '<span class="val-dm-cell" style="--tier:'+valTierColor(valTierLabel(avgTier))+';"><span class="val-dm-lbl">Lobby avg</span>'
      +   (avgTier ? '<span class="val-dm-tier">'+valDmTierHtml(avgTier)+'<b>'+escapeHtml(valTierLabel(avgTier))+'</b></span>' : '<span class="val-live-dim">—</span>')+'</span>'
      + '<span class="val-dm-cell" style="--tier:'+(s.hi ? valTierColor(valTierLabel(s.hi.t)) : '#8B92A8')+';"><span class="val-dm-lbl">♛ Highest</span>'
      +   (s.hi ? '<span class="val-dm-tier">'+valDmTierHtml(s.hi.t)+'<b>'+escapeHtml(valTierLabel(s.hi.t))+'</b></span>'
            + '<span class="val-dm-who">'+(s.hi.me ? 'You' : valDmPlayerName(s.hi.n))+'</span>' : '<span class="val-live-dim">—</span>')+'</span>'
      + '<span class="val-dm-verdict '+v.cls+'">'+escapeHtml(v.text)
      +   (v.pct != null ? '<span class="val-dm-meter"><span style="width:'+v.pct+'%;"></span></span>' : '')+'</span>'
      + '</button>';
    if(open) html += valDmBoardHtml(e)
      + (s.ra && s.t && s.ra - s.t > 6*3600*1000 ? '<div class="val-dm-board-note">Ranks as of '+escapeHtml(new Date(s.ra).toLocaleDateString())+', when this game was first read.</div>' : '');
    return html + '</div>';
  }

  function renderValDmAccounts(){
    const wrap = el('valDmAccounts'); if(!wrap) return;
    const ids = valDmState().tracked;
    const accs = state.valorant.accounts;
    el('valDmAccountsSummary').textContent = accs.length
      ? ('Tracking ' + (ids.filter(id=> accs.some(a=> a.id === id)).length || 'no') + ' of ' + accs.length + ' RR Tracker account' + (accs.length===1?'':'s') + ' · change')
      : 'Add your accounts in RR Tracker first';
    wrap.innerHTML = accs.map(a=>
      '<button type="button" class="val-dm-acc'+(ids.includes(a.id)?' on':'')+'" data-dmacc="'+encodeURIComponent(a.id)+'" aria-pressed="'+ids.includes(a.id)+'">'
      + escapeHtml(valDmAccName(a)) + '</button>').join('');
  }

  function renderValDm(){
    const body = el('valDmBody'); if(!body) return;
    renderValDmAccounts();
    const accs = valDmTrackedAccounts();
    if(valDm.filter !== 'all' && !accs.some(a=> a.id === valDm.filter)) valDm.filter = 'all';

    let status = '';
    if(valDm.busy) status = valHenrikWaitText() || valDm.progress || 'Checking for new deathmatches…';
    else if(valDm.lastAt) status = 'Updated ' + valTimeAgo(valDm.lastAt) + ' · checks every few minutes while open';
    el('valDmStatus').textContent = status;
    el('valDmRefreshBtn').disabled = valDm.busy || !valDmCanSync();

    const errs = [];
    if(valDm.err) errs.push(valDm.err);
    Object.entries(valDm.accErr).forEach(([id, m])=>{
      const a = state.valorant.accounts.find(x=> x.id === id);
      errs.push((a ? valDmAccName(a) : 'Account') + ': ' + m);
    });
    const err = el('valDmErr');
    err.style.display = errs.length ? 'block' : 'none';
    err.textContent = errs.join(' · ');

    const ft = el('valDmFilter');
    ft.style.display = accs.length > 1 ? '' : 'none';
    if(accs.length > 1){
      ft.innerHTML = [{ id:'all', name:'All accounts' }].concat(accs).map(a=>
        '<button type="button" data-dmfilter="'+encodeURIComponent(a.id)+'" class="'+(valDm.filter === a.id ? 'active' : '')+'">'+escapeHtml(a.name)+'</button>').join('');
    }

    const entries = valDmEntries();
    if(!entries.length){
      let msg;
      if(!state.valorant.apiKey) msg = 'Deathmatch history reads your games from the HenrikDev API — add your key under <b>RR Tracker → API key</b> first.';
      else if(!accs.length) msg = 'Pick which of your RR Tracker accounts are yours (above) and their recent deathmatches will show up here.';
      else if(valDm.busy) msg = 'Reading your deathmatches…';
      else msg = 'No deathmatches yet. Play one and come back: who was in the lobby, its average rank, the highest-ranked player and how many players ranked above you that you beat.';
      body.innerHTML = '<div class="val-live-empty">'+msg+'</div>';
      return;
    }
    body.innerHTML = valDmTallyHtml(entries)
      + '<div class="val-dm-list">' + entries.map(e=> valDmRowHtml(e, valDm.filter === 'all' && accs.length > 1)).join('') + '</div>';
    if(entries.some(e=> String(e.s.map).indexOf('/') >= 0)) ensureValMapDb();
  }

  // The pane is static markup; only its contents are rebuilt, so clicks are delegated from it.
  el('valSubtabDm').addEventListener('click', e=>{
    const accBtn = e.target.closest('[data-dmacc]');
    if(accBtn){
      if(!appCanWrite()) return;
      const id = decodeURIComponent(accBtn.dataset.dmacc);
      const dm = valDmState();
      dm.tracked = dm.tracked.includes(id) ? dm.tracked.filter(x=> x !== id) : dm.tracked.concat(id);
      save();
      renderValDm();
      maybeSyncValDm(true);
      return;
    }
    const f = e.target.closest('[data-dmfilter]');
    if(f){ valDm.filter = decodeURIComponent(f.dataset.dmfilter); valDm.open = ''; renderValDm(); return; }
    const row = e.target.closest('[data-dmkey]');
    if(row){
      const key = decodeURIComponent(row.dataset.dmkey);
      valDm.open = valDm.open === key ? '' : key;
      renderValDm();
      if(valDm.open){
        const [accId, matchId] = key.split('|');
        const acc = state.valorant.accounts.find(a=> a.id === accId);
        if(acc && !valDmBoards()[matchId]) loadValDmBoard(acc, matchId);
      }
      return;
    }
    if(e.target.closest('#valDmRefreshBtn')) maybeSyncValDm(true);
  });
  document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) maybeSyncValDm(); });

  /* The add form is always on screen, so Escape can't close it any more — it clears the field and
     whatever validation error is showing instead, which is the only thing left to undo. */
  el('valNewRiotId').addEventListener('keydown', e=>{
    if(e.key !== 'Escape') return;
    el('valNewRiotId').value = '';
    el('valAddErr').style.display = 'none';
  });

  /* Only the sub-panel that is actually on screen is built. renderValSubtabs() display:none's the
     other two the moment it runs, so rendering them was work thrown away — and the Owned Skins
     grid alone is one node and one <img> per skin, hundreds of them for a stocked account, torn
     down and rebuilt by every one of this function's fifteen callers (and by renderAll() on load,
     for a tab that may never be opened). Each hidden panel is instead brought up to date by
     the #valSubtabToggle click handler at the moment it is revealed — the only moment it can be
     seen — which now calls back into here rather than into renderValSubtabs() alone.

     What must stay unconditional: everything that lives OUTSIDE the three panels (the Settings
     mirrors below, renderValLocalPanel()'s helper slots), and every side effect that other parts
     of the app read — the nav wishlist badge, and syncValLivePolling(), which is what stops the
     Live Match poll and therefore must run even when its own panel is the one being skipped. */
  function renderValorant(){
    renderValSubtabs();
    const active = VAL_SUBTABS.includes(state.valorant.activeSubtab) ? state.valorant.activeSubtab : 'shop';
    // the wishlist is a modal, not a panel — it only needs drawing while it is open, but its badge
    // is read by the nav and the account chips either way
    const wishOpen = (el('valWishlistOverlay')||{}).style && el('valWishlistOverlay').style.display !== 'none';
    if(wishOpen) renderValWishlist(); else updateValWishlistBadge();
    if(active === 'shop'){
      renderValorantStore();
      renderValOwnedSkins();
    }
    renderValLocalPanel();
    if(active === 'live') renderValLive(); else syncValLivePolling();
    if(active === 'vod') renderValVod();
    if(active === 'dm'){ renderValDm(); maybeSyncValDm(); }
    // Live Match settings live over in the Settings view, so they're synced here rather than in
    // renderValLive() (which only owns the panel on the Valorant tab)
    el('valLiveRegionSelect').value = state.valorant.live.regionOverride || '';
    el('valLiveDepthSelect').value = String(state.valorant.live.historyDepth || 10);
    el('valLiveEnemyStats').checked = !!state.valorant.live.showEnemyStats;
    el('valLiveShowIncognito').checked = !!state.valorant.live.showIncognito;
    const keyStateEl = el('valApiKeyState');
    if(keyStateEl){
      keyStateEl.textContent = state.valorant.apiKey ? 'Key saved' : 'No key set — rank lookups will fail';
      keyStateEl.className = 'val-key-state' + (state.valorant.apiKey ? ' ok' : ' warn');
    }

    if(active === 'rr') renderValRr(); else syncValRrLoop();
  }

  function renderValRr(){
    valRr.redraw = false;
    el('valApiBanner').style.display = state.valorant.apiKey ? 'none' : 'block';
    el('valRrAuto').checked = state.valorant.rrAuto !== false;
    const listEl = el('valAccountList');
    const accounts = state.valorant.accounts;
    // a redraw nobody asked for must not take the keyboard's place in the list away
    const held = listEl.contains(document.activeElement) ? document.activeElement : null;
    const heldAttr = held && ['data-select','data-refresh','data-del'].find(a=> held.hasAttribute(a));
    const heldAt = heldAttr ? '['+heldAttr+'="'+held.getAttribute(heldAttr)+'"]' : '';
    el('valAccountsEmpty').style.display = accounts.length ? 'none' : 'block';
    // Both toolbar controls act on the list, so neither means anything without accounts (and sort
    // needs more than one) — with both gone the strip itself would be an empty 12px gap.
    el('valSortGroup').style.display = accounts.length > 1 ? 'inline-flex' : 'none';
    el('valRefreshAllBtn').style.display = accounts.length ? '' : 'none';
    el('valToolbar').style.display = accounts.length ? 'flex' : 'none';
    el('valSortMode').value = state.valorant.sortMode;
    // rescue the chart panel before the wipe below — while a card is selected it lives inside the
    // grid, and innerHTML='' would destroy the element along with its zoom-button listeners
    el('valChartHome').appendChild(el('valChartCard'));
    listEl.innerHTML = '';

    const manualOrder = state.valorant.sortMode === 'manual';

    // group accounts into subgroups (by acc.group), preserving the active sort order within each
    // group and the order groups were first seen; ungrouped accounts render with no header at all
    const groupsMap = {}; const groupOrder = [];
    sortedValorantAccounts().forEach(acc=>{
      if(acc.group===undefined) acc.group = '';
      const gkey = acc.group || '';
      if(!(gkey in groupsMap)){ groupsMap[gkey] = []; groupOrder.push(gkey); }
      groupsMap[gkey].push(acc);
    });

    groupOrder.forEach(gkey=>{
      if(gkey){
        const collapsed = !!valGroupCollapsed[gkey];
        const lbl = document.createElement('button');
        lbl.type = 'button';
        lbl.className='finance-group-lbl checklist-group-header val-group-header';
        lbl.setAttribute('aria-expanded', String(!collapsed));
        lbl.innerHTML = '<span class="wlg-chevron" aria-hidden="true">'+(collapsed?'▶':'▼')+'</span> '+escapeHtml(gkey)
          + ' <span class="val-group-count">('+groupsMap[gkey].length+')</span>';
        lbl.addEventListener('click', ()=>{ valGroupCollapsed[gkey] = !valGroupCollapsed[gkey]; renderValorant(); });
        listEl.appendChild(lbl);
        if(collapsed) return; // skip rendering this subgroup's accounts while minimized
      }
      groupsMap[gkey].forEach(acc=>{
      const card = document.createElement('div');
      const selected = state.valorant.selectedAccountId===acc.id;
      const recentCls = valRecentActivityClass(acc);
      // "expanded" is the same card, grown to the full grid width and holding the RR chart in
      // place of its own summary — there is no second card for the graph
      card.className = 'val-account-card'
        + (selected ? ' selected expanded' : '')
        + (recentCls ? ' '+recentCls : '');
      card.dataset.accId = acc.id;
      const cur = acc.current;
      const riotId = acc.name+'#'+acc.tag;
      const err = valRr.err.get(acc.id) || '';
      const nowHtml = '<span class="val-now" hidden></span>';

      /* The collapsed card is one line of identity over one line of rank, ~57px tall, so a dozen
         accounts fit on a screen without scrolling. Everything that isn't "who is this and where
         are they now" — region, elo, peak, timestamps, the subgroup field — moves into the
         expanded state rather than costing height on every card. */
      let iconHtml = '<span class="val-rank-icon val-rank-icon-empty" aria-hidden="true"></span>';
      let statusHtml, metaHtml = '', barHtml = '', deltaHtml = '';
      if(err && !cur){
        statusHtml = '<div class="val-card-status"><span class="val-card-err" role="alert">'
          + '<span aria-hidden="true">⚠</span> '+escapeHtml(err)+'</span>'+nowHtml+'</div>';
      } else if(cur){
        // the tier color drives the whole card via one custom property — CSS derives a readable
        // text shade from it per theme (--tier-ink), so nothing paints a raw tier color onto text
        card.style.setProperty('--tier', valTierColor(cur.tierName));
        const rrPct = Math.max(0, Math.min(100, cur.rr));
        const changeCls = cur.lastChange > 0 ? 'up' : (cur.lastChange < 0 ? 'down' : 'flat');
        const changeTxt = cur.lastChange > 0 ? ('+'+cur.lastChange) : String(cur.lastChange||0);
        // never color alone: the arrow carries the same up/down meaning as the green/red
        const changeGlyph = cur.lastChange > 0 ? '▲' : (cur.lastChange < 0 ? '▼' : '–');
        const iconInfo = (valTierIconCache && cur.tierId!=null) ? valTierIconCache[cur.tierId] : null;
        // alt is empty on purpose — the tier name sits right beside the icon, so a label here
        // would just be read out twice
        if(iconInfo && iconInfo.large) iconHtml = '<img class="val-rank-icon" src="'+iconInfo.large+'" alt="">';
        const fresh = recentCls && valRr.fresh.has(acc.id);
        // when a new result has just arrived, start the fill bar at its pre-change width and
        // animate it up to the current width (plus a brief color pulse) instead of jumping straight there
        const prevPct = fresh ? Math.max(0, Math.min(100, cur.rr - (cur.lastChange||0))) : rrPct;
        const fillAnimCls = fresh ? (recentCls==='val-recent-up' ? ' val-rr-anim-up' : ' val-rr-anim-down') : '';

        // the delta rides the name line, not the rank line: sharing a ~150px row with it forced
        // the tier name to truncate to "Immort…", and the tier name is the thing being monitored
        deltaHtml = '<span class="val-delta '+changeCls+'" data-delta-label="Last match: '+changeTxt+' RR">'
          + '<span aria-hidden="true">'+changeGlyph+'</span>'+escapeHtml(changeTxt)+'</span>';
        // Elo, not RR, is the figure on a collapsed card: RR resets to near zero on every
        // promotion, so across a list of accounts it doesn't rank or compare — elo is continuous.
        // RR is still one line away in the expanded meta, on the bar below, and in the tooltip.
        // Falls back to RR when elo is missing (unranked, or the API didn't return one).
        const figureHtml = cur.elo
          ? '<span class="val-card-figure"><b>'+cur.elo.toLocaleString()+'</b> elo</span>'
          : '<span class="val-card-figure"><b>'+cur.rr+'</b> RR</span>';
        statusHtml = '<div class="val-card-status">'
          + '<span class="val-tier-name">'+escapeHtml(cur.tierName||'Unranked')+'</span>'
          + figureHtml
          // a failed check keeps the last known rank on the card
          + (err ? '<span class="val-card-err" role="img" aria-label="Last check failed">⚠</span>' : '')
          + nowHtml
          + '</div>';
        // hairline along the card's bottom edge rather than a row of its own — no height cost
        barHtml = '<div class="val-rr-track" role="img" data-rr-label="'+cur.rr+' of 100 RR">'
          + '<div class="val-rr-fill'+fillAnimCls+'" style="width:'+prevPct+'%;" data-target-pct="'+rrPct+'"></div></div>';

        if(selected){
          const metaBits = [ (VAL_REGION_LABELS[acc.region]||acc.region) + ' · ' + String(acc.platform||'').toUpperCase() ];
          // RR lives here now that elo has taken the collapsed card's figure slot — unless elo was
          // missing, in which case the line above is already showing RR
          if(cur.elo) metaBits.push(cur.rr+' RR');
          if(cur.peakTierName) metaBits.push('Peak '+cur.peakTierName);
          const lastMatchTxt = valTimeAgo(valLastMatchTime(acc));
          if(lastMatchTxt) metaBits.push('last match '+lastMatchTxt);
          const lm = acc.lastMatch;
          metaHtml = '<div class="val-meta">'+escapeHtml(metaBits.join(' · '))+' · <span class="val-updated"></span>'
            + (lm && lm.id === (valRrNewest(acc) || {}).m
              ? '<br><b>'+(lm.w > lm.l ? 'Won' : lm.w < lm.l ? 'Lost' : 'Drew')+' '+lm.w+'–'+lm.l+'</b> '
                + escapeHtml('on '+(lm.map || 'an unknown map')+' · '+(lm.agent ? lm.agent+' ' : '')+lm.k+'/'+lm.d+'/'+lm.a)
              : '')
            + (err ? '<br><span class="val-err">'+escapeHtml(err)+'</span>' : '')
            + '</div>';
        }
      } else {
        statusHtml = '<div class="val-card-status"><span class="val-card-idle">Not fetched yet — hit ⟳</span>'+nowHtml+'</div>';
      }
      const agentInfo = (acc.lastAgent && valAgentCache) ? valAgentCache[acc.lastAgent.toLowerCase()] : null;
      const agentBgHtml = (agentInfo && agentInfo.background)
        ? '<div class="val-agent-bg" data-agent-name="'+escapeHtml(agentInfo.name)+'" aria-hidden="true"></div>' : '';
      card.innerHTML = agentBgHtml + '<div class="val-account-top">'
        + '<span class="val-drag-handle'+(manualOrder?' active':'')+'" draggable="'+manualOrder+'" title="Drag to reorder" aria-hidden="true">⠿</span>'
        + iconHtml
        + '<div class="val-card-id">'
        + '<div class="val-card-name-row">'
        // a real button so the expand/collapse this card drives is reachable by keyboard; the
        // click still bubbles to the card handler below
        + '<button type="button" class="val-riotid" data-select="'+acc.id+'" aria-expanded="'+selected+'">'
        + escapeHtml(acc.name)+'<span class="val-tag">#'+escapeHtml(acc.tag)+'</span></button>'
        + deltaHtml
        + '</div>'
        + statusHtml
        + '</div>'
        + '<span class="val-acc-actions">'
        + '<button type="button" class="val-icon-btn" data-refresh="'+acc.id+'">'
        + '<span aria-hidden="true">⟳</span></button>'
        + '<button type="button" class="val-icon-btn val-icon-btn-danger" data-del="'+acc.id+'">'
        + '<span aria-hidden="true">✕</span></button>'
        + '</span></div>'
        + barHtml
        + (selected
            ? metaHtml
              + '<div class="val-card-chart"></div>'
              + '<div class="val-group-field"><input type="text" class="mini-input val-group-input" placeholder="Subgroup…" maxlength="40"></div>'
            : '');

      // Everything user-supplied (Riot IDs, agent names, subgroups) is assigned as a property
      // rather than interpolated into an attribute above — escapeHtml() deliberately leaves double
      // quotes alone, so a name containing one would otherwise break out of its attribute.
      const nameBtn = card.querySelector('.val-riotid');
      nameBtn.title = selected ? riotId+' — collapse RR history' : riotId+' — show RR history';
      // a collapsed card carries no subgroup field; the full detail only exists when expanded
      const groupInput = card.querySelector('.val-group-input');
      if(groupInput){
        groupInput.value = acc.group||'';
        groupInput.title = 'Organize this account into a subgroup';
        groupInput.setAttribute('aria-label', 'Subgroup for '+riotId);
      }
      // the collapsed card truncates its status line, so the full text lives on the card itself
      card.title = err ? riotId+' — '+err
        : (cur ? riotId+' — '+(cur.tierName||'Unranked')+', '+cur.rr+' RR'
                 + (cur.elo ? ', '+cur.elo.toLocaleString()+' elo' : '')
          : riotId+' — not fetched yet');
      card.querySelector('[data-refresh]').setAttribute('aria-label', 'Refresh rank for '+riotId);
      card.querySelector('[data-refresh]').title = 'Refresh rank';
      card.querySelector('[data-del]').setAttribute('aria-label', 'Remove '+riotId);
      card.querySelector('[data-del]').title = 'Remove account';
      const agentEl = card.querySelector('.val-agent-bg');
      if(agentEl && agentInfo){
        agentEl.style.backgroundImage = 'url("'+agentInfo.background.replace(/"/g,'%22')+'")';
        agentEl.title = 'Last played: '+agentInfo.name;
      }
      const deltaEl = card.querySelector('.val-delta');
      if(deltaEl){
        deltaEl.setAttribute('aria-label', deltaEl.dataset.deltaLabel);
        deltaEl.title = deltaEl.dataset.deltaLabel;
      }
      const trackEl = card.querySelector('.val-rr-track');
      if(trackEl) trackEl.setAttribute('aria-label', trackEl.dataset.rrLabel);

      listEl.appendChild(card);
      }); // end groupsMap[gkey].forEach
    }); // end groupOrder.forEach

    // trigger the RR fill bars to animate from their pre-change width to the current width —
    // double rAF so the browser paints the starting width first before the transition kicks in
    requestAnimationFrame(()=>{
      requestAnimationFrame(()=>{
        listEl.querySelectorAll('.val-rr-fill[data-target-pct]').forEach(fillEl=>{
          fillEl.style.width = fillEl.dataset.targetPct+'%';
        });
      });
    });

    // Clicking a card turns it into its own RR history; clicking it again turns it back.
    // The chart now lives *inside* the card, so .val-chart-panel has to be excluded too —
    // otherwise picking a zoom range or dragging across the plot would collapse the card
    // out from under the pointer.
    listEl.querySelectorAll('.val-account-card').forEach(card=>{
      card.addEventListener('click', (e)=>{
        if(e.target.closest('.val-acc-actions') || e.target.closest('.val-drag-handle')
           || e.target.closest('.val-group-field') || e.target.closest('.val-chart-panel')) return;
        state.valorant.selectedAccountId =
          (state.valorant.selectedAccountId === card.dataset.accId) ? null : card.dataset.accId;
        save(); renderValorant();
      });
    });
    listEl.querySelectorAll('[data-refresh]').forEach(x=>{
      x.addEventListener('click', (e)=>{ e.stopPropagation(); fetchValorantAccount(x.dataset.refresh, 0); });
    });
    listEl.querySelectorAll('[data-del]').forEach(x=>{
      x.addEventListener('click', (e)=>{
        e.stopPropagation();
        const id = x.dataset.del;
        // the slim card puts a 26px delete button next to a 26px refresh button, so a mis-tap is
        // cheap to make and impossible to undo — the tracked history for that account is gone
        const victim = state.valorant.accounts.find(a=>a.id===id);
        if(victim && !window.confirm('Stop tracking '+victim.name+'#'+victim.tag+'? Its stored RR history will be lost.')) return;
        state.valorant.accounts = state.valorant.accounts.filter(a=>a.id!==id);
        // close the panel rather than sliding it onto an unrelated account
        if(state.valorant.selectedAccountId===id) state.valorant.selectedAccountId = null;
        save(); renderValorant();
      });
    });
    listEl.querySelectorAll('.val-group-input').forEach(inp=>{
      inp.addEventListener('click', e=> e.stopPropagation());
      inp.addEventListener('change', ()=>{
        const id = inp.closest('.val-account-card').dataset.accId;
        const acc2 = state.valorant.accounts.find(x=>x.id===id);
        if(acc2){ acc2.group = inp.value.trim(); save(); renderValorant(); }
      });
    });

    valRr.fresh.clear();
    if(heldAt && listEl.querySelector(heldAt)) listEl.querySelector(heldAt).focus({ preventScroll:true });
    mountValChartPanel(listEl);
    renderValorantChart();
    paintValRr();
    syncValRrLoop();
  }

  // How many columns the account grid is currently showing. A laid-out grid reports its used
  // track sizes here ("228px 228px …"); a grid inside a display:none view instead reports the
  // authored repeat(auto-fill, …) string, which is the signal that no measurement is possible yet
  // — the ResizeObserver below re-runs this once the view is actually shown.
  function valGridColumnCount(listEl){
    const tpl = getComputedStyle(listEl).gridTemplateColumns;
    if(!tpl || tpl === 'none' || /[a-z]+\(/i.test(tpl)) return 1;
    return Math.max(1, tpl.trim().split(/\s+/).length);
  }

  /* The selected card *becomes* the chart: it spans the full grid width and holds the RR history
     in place of its own summary. Because a full-width item can't share a row with the cards around
     it, the browser would otherwise push it onto the next row and leave a hole in the one above —
     so the card is first moved to sit just past the last complete row of its neighbours.

     Grouped cards are handled per subgroup, since a subgroup header spans every column and so
     always starts a fresh row. */
  function mountValChartPanel(listEl){
    const panel = el('valChartCard');
    const selId = state.valorant.selectedAccountId;
    const card = selId
      ? Array.from(listEl.querySelectorAll('.val-account-card')).find(c=>c.dataset.accId===selId)
      : null;
    if(!card){
      panel.style.display = 'none';
      el('valChartHome').appendChild(panel);
      return;
    }

    const cols = valGridColumnCount(listEl);
    const segments = []; let cur = [];
    Array.from(listEl.children).forEach(ch=>{
      if(ch.classList.contains('val-group-header')){ if(cur.length) segments.push(cur); cur = []; }
      else if(ch.classList.contains('val-account-card')) cur.push(ch);
    });
    if(cur.length) segments.push(cur);
    const seg = segments.find(s=> s.indexOf(card) >= 0);
    if(seg && seg.length > 1){
      const k = seg.indexOf(card);
      const rest = seg.filter(c=> c !== card);
      const segEnd = seg[seg.length-1].nextSibling; // captured before the move
      // round up to a whole number of rows, so the cards before it always fill their rows exactly
      const at = Math.min(rest.length, Math.ceil(k/cols)*cols);
      const ref = at < rest.length ? rest[at] : segEnd;
      if(ref !== card) listEl.insertBefore(card, ref);
    }

    card.querySelector('.val-card-chart').appendChild(panel);
    panel.style.display = 'block';
  }

  el('valChartCloseBtn').addEventListener('click', ()=>{
    state.valorant.selectedAccountId = null;
    save(); renderValorant();
  });

  /* The chart now sits inside the account card, whose click handler toggles the card shut — so no
     click inside the chart may reach it. Testing e.target against .val-chart-panel in that handler
     is not enough on its own: a zoom button rebuilds the zoom row from its own click handler, so by
     the time the event bubbles up, e.target has been detached from the document and closest() walks
     a parentless node. Stopping at the panel is independent of what the target did to itself.
     The panel element itself is never replaced, so this binds once. */
  el('valChartCard').addEventListener('click', e=> e.stopPropagation());

  /* Both the panel's row position and the chart's geometry depend on the grid's rendered width,
     and neither is knowable while the tab is hidden — every offsetTop reads 0 in a display:none
     view, which would park the panel at the end of the list instead of under its card. Watching
     the list itself covers all three cases that matter: the window resizing, the nav collapsing,
     and this view being shown for the first time.

     Width only: inserting the panel changes the list's *height*, so reacting to height as well
     would have the observer retrigger itself. */
  let valLastListWidth = 0;
  let valResizeTimer = null;
  if(typeof ResizeObserver === 'function'){
    new ResizeObserver(entries=>{
      const w = Math.round(entries[0].contentRect.width);
      if(!w || w === valLastListWidth) return;
      valLastListWidth = w;
      if(!state.valorant || !state.valorant.selectedAccountId) return;
      clearTimeout(valResizeTimer);
      valResizeTimer = setTimeout(()=>{
        const listEl2 = el('valAccountList');
        if(!listEl2.querySelector('.val-account-card')) return;
        mountValChartPanel(listEl2);
        renderValorantChart();
      }, 120);
    }).observe(valAccountListEl);
  }

  // RR history is per-match, not per-day, so "zoom" narrows to the N most recent matches
  // rather than a calendar range — more useful when matches are played in bursts.
  const VAL_CHART_ZOOMS = [
    {key:'10', label:'Last 10', count:10},
    {key:'25', label:'Last 25', count:25},
    {key:'50', label:'Last 50', count:50},
    {key:'all', label:'All', count:null}
  ];
  let valChartZoom = 'all'; // not persisted — resets to a sensible default each page load
  let chartGradId = 0; // keeps each render's area-gradient id unique rather than reusing one name

  function renderValorantChart(){
    const wrap = el('valChartWrap');
    const accounts = state.valorant.accounts;
    const zoomRow = el('valChartZoomRow');
    const statsEl = el('valChartStats');
    const acc = accounts.find(a=>a.id===state.valorant.selectedAccountId);
    if(!acc){ wrap.innerHTML=''; zoomRow.style.display='none'; statsEl.innerHTML=''; return; }
    const fullHist = (acc.history||[]).filter(h=> typeof h.rr === 'number');
    if(fullHist.length < 2){
      wrap.innerHTML = '<div class="val-chart-empty">Not enough match history yet — refresh after a competitive match to start building the graph.</div>';
      zoomRow.style.display = 'none';
      statsEl.innerHTML = '';
      return;
    }

    zoomRow.style.display = 'flex';
    zoomRow.innerHTML = VAL_CHART_ZOOMS.map(z=>
      '<button type="button" class="chart-zoom-btn'+(valChartZoom===z.key?' active':'')+'"'
      + (valChartZoom===z.key?' aria-pressed="true"':'')+' data-vzoom="'+z.key+'">'+z.label+'</button>'
    ).join('');
    zoomRow.querySelectorAll('[data-vzoom]').forEach(btn=>{
      btn.addEventListener('click', ()=>{ valChartZoom = btn.dataset.vzoom; renderValorantChart(); });
    });

    const zoomOpt = VAL_CHART_ZOOMS.find(z=>z.key===valChartZoom) || VAL_CHART_ZOOMS[3];
    const hist = zoomOpt.count ? fullHist.slice(-zoomOpt.count) : fullHist;
    if(hist.length < 2){
      wrap.innerHTML = '<div class="val-chart-empty">Only one match in this range — try a wider zoom.</div>';
      statsEl.innerHTML = '';
      return;
    }

    // Raw RR resets to a low number every time a tier is gained (e.g. Platinum 2 @ 88 RR ->
    // Platinum 3 @ 10 RR), which made rank-ups look like drops on the old chart. Riot's tier IDs
    // increase by exactly 1 per sub-tier, so combining tierId*100 + RR gives one continuous,
    // monotonic "rank power" scale: a promotion always moves the line up, a demotion always
    // moves it down, matching what actually happened to the player's rank.
    const tierIdOf = h => (typeof h.tierId === 'number' ? h.tierId : null);
    let lastKnownTierId = 0;
    const valOf = h => {
      const tid = tierIdOf(h);
      if(tid != null) lastKnownTierId = tid;
      return lastKnownTierId * 100 + (typeof h.rr === 'number' ? h.rr : 0);
    };
    // map tierId -> tier name, used to label the y-axis in rank terms instead of a raw number
    const tierIdToName = {};
    hist.forEach(h=>{ const tid = tierIdOf(h); if(tid != null && h.tier) tierIdToName[tid] = h.tier; });
    if(acc.current && typeof acc.current.tierId === 'number' && acc.current.tierName) tierIdToName[acc.current.tierId] = acc.current.tierName;

    // Drawn at the container's real pixel width so one viewBox unit is one CSS pixel. The old
    // fixed 780-unit viewBox was scaled to fit, which shrank every label along with it — on a
    // phone the axis text was rendering around 5px.
    const W = Math.max(300, Math.round(wrap.clientWidth) || 720);
    const narrow = W < 520;
    // height tracks width so a full-width card doesn't get a 1200×250 letterbox that flattens
    // every RR swing into a near-horizontal line
    const H = Math.round(Math.max(190, Math.min(300, W * 0.26)));
    const padL = 12, padR = 14, padT = 26, padB = 26;
    const vals = hist.map(valOf);
    // Y-axis is dynamic rather than hard-clamped to 0-100: Radiant accounts can carry RR well
    // past 100 (Riot's "combined rating" used to separate Radiant players), so capping at 100
    // used to flatten/crop those graphs. We still never go below 0.
    const rawSpan = Math.max(20, Math.max(...vals) - Math.min(...vals));
    let minV = Math.max(0, Math.min(...vals) - rawSpan*0.14);
    let maxV = Math.max(...vals) + rawSpan*0.14;
    if(minV >= maxV){ minV = 0; maxV = 100; }
    const xOf = i => padL + (hist.length===1 ? 0 : (i/(hist.length-1)) * (W-padL-padR));
    const yOf = v => padT + (1-(v-minV)/(maxV-minV)) * (H-padT-padB);
    const plotBottom = H - padB;

    // express a combined value in "tier name + RR-in-tier" terms — the combined number itself
    // means nothing to a player
    function combinedLabel(v){
      const tid = Math.floor(v/100);
      const rrPart = Math.max(0, Math.min(99, Math.round(v - tid*100)));
      const name = tierIdToName[tid];
      return name ? (name+' · '+rrPart) : String(Math.round(v));
    }

    /* Y axis is the tier boundaries themselves — a dashed rule wherever a tier begins, labelled
       with the tier it opens. The old chart filled every band with a translucent tint, which meant
       tier color was being said five ways at once (bands + line + dots + icons + legend) and the
       line had to fight its own background. One thin rule carries the same information. */
    let gridSvg = '';
    let boundaries = 0;
    for(let tid=Math.ceil(minV/100); tid<=Math.floor(maxV/100); tid++){
      const name = tierIdToName[tid];
      if(!name) continue; // unknown tier — don't guess a label for it
      const y = yOf(tid*100);
      const c = valTierColor(name);
      gridSvg += '<line x1="'+padL+'" y1="'+y.toFixed(1)+'" x2="'+(W-padR)+'" y2="'+y.toFixed(1)+'" stroke="'+hexToRgba(c,0.5)+'" stroke-width="1" stroke-dasharray="3 4"/>';
      gridSvg += '<text class="val-chart-tierlbl" x="'+(padL+3)+'" y="'+(y-5).toFixed(1)+'" fill="'+c+'">'+escapeHtml(name)+'</text>';
      boundaries++;
    }
    // the whole range can sit inside one tier (no boundary crossed), which would leave the plot
    // with no horizontal reference at all — fall back to two neutral rules labelled in RR
    if(boundaries < 1){
      [1/3, 2/3].forEach(f=>{
        const v = minV + (maxV-minV)*f;
        const y = yOf(v);
        gridSvg += '<line x1="'+padL+'" y1="'+y.toFixed(1)+'" x2="'+(W-padR)+'" y2="'+y.toFixed(1)+'" stroke="var(--border)" stroke-width="1" stroke-dasharray="3 4"/>';
        gridSvg += '<text class="val-chart-tierlbl" x="'+(padL+3)+'" y="'+(y-5).toFixed(1)+'" fill="var(--muted)">'+escapeHtml(combinedLabel(v))+'</text>';
      });
    }

    // the line as one path, plus a soft area beneath it tinted with the tier the account ended the
    // range in — gives the line weight without another layer of color competing with it
    let linePath = '';
    hist.forEach((h,i)=>{ linePath += (i?'L':'M') + xOf(i).toFixed(1)+' '+yOf(vals[i]).toFixed(1)+' '; });
    const endColor = valTierColor(hist[hist.length-1].tier || (acc.current && acc.current.tierName));
    const areaSvg = '<path d="'+linePath+'L'+xOf(hist.length-1).toFixed(1)+' '+plotBottom+' L'+xOf(0).toFixed(1)+' '+plotBottom+' Z" fill="url(#valArea'+chartGradId+')"/>';
    const defsSvg = '<defs><linearGradient id="valArea'+chartGradId+'" x1="0" y1="0" x2="0" y2="1">'
      + '<stop offset="0%" stop-color="'+endColor+'" stop-opacity="0.28"/>'
      + '<stop offset="100%" stop-color="'+endColor+'" stop-opacity="0"/></linearGradient></defs>';

    // Each segment keeps its destination tier's color, so a climb into Diamond visibly turns
    // diamond-blue. Drawn as one polyline per segment with round joins so it reads as a line
    // rather than a chain of sticks.
    let lineSvg = '';
    for(let i=1;i<hist.length;i++){
      const segColor = valTierColor(hist[i].tier || hist[i-1].tier);
      lineSvg += '<line x1="'+xOf(i-1).toFixed(1)+'" y1="'+yOf(vals[i-1]).toFixed(1)+'" x2="'+xOf(i).toFixed(1)+'" y2="'+yOf(vals[i]).toFixed(1)+'" stroke="'+segColor+'" stroke-width="2" stroke-linecap="round"/>';
    }

    /* Dots only where something happened. The old chart drew one at every match, which at "All"
       zoom on an active account turned the line into a solid bead chain; the hover cursor covers
       reading any individual match now. */
    const changeIdx = [];
    hist.forEach((h,i)=>{ if(i>0 && h.tier && h.tier !== hist[i-1].tier) changeIdx.push(i); });
    const keyIdx = new Set([0].concat(changeIdx));
    let dotsSvg = '';
    keyIdx.forEach(i=>{
      dotsSvg += '<circle cx="'+xOf(i).toFixed(1)+'" cy="'+yOf(vals[i]).toFixed(1)+'" r="3" fill="'+valTierColor(hist[i].tier)+'" stroke="var(--surface)" stroke-width="1.5"/>';
    });
    // where the account stands now gets a ring, so the eye lands on the current value first
    const lastX = xOf(hist.length-1), lastY = yOf(vals[hist.length-1]);
    dotsSvg += '<circle cx="'+lastX.toFixed(1)+'" cy="'+lastY.toFixed(1)+'" r="7" fill="'+hexToRgba(endColor,0.22)+'"/>'
      + '<circle cx="'+lastX.toFixed(1)+'" cy="'+lastY.toFixed(1)+'" r="3.8" fill="'+endColor+'" stroke="var(--surface)" stroke-width="1.5"/>';

    // rank icons at promotions/demotions only, and only when there's room for them — past a
    // handful they collide with each other and with the line
    let tierLabelSvg = '';
    if(!narrow && changeIdx.length && changeIdx.length <= 6){
      const size = 18;
      changeIdx.forEach(i=>{
        const iconInfo = (valTierIconCache && hist[i].tierId!=null) ? valTierIconCache[hist[i].tierId] : null;
        const iconUrl = iconInfo && (iconInfo.small || iconInfo.large);
        if(!iconUrl) return;
        const y = yOf(vals[i]);
        const above = y > padT + size + 4;
        tierLabelSvg += '<image href="'+iconUrl+'" x="'+(xOf(i)-size/2).toFixed(1)+'" y="'+((above ? y-8-size : y+8)).toFixed(1)+'" width="'+size+'" height="'+size+'"/>';
      });
    }

    const labelIdxs = narrow ? [0, hist.length-1] : [0, Math.floor((hist.length-1)/2), hist.length-1];
    let xLabelSvg = '';
    [...new Set(labelIdxs)].forEach(i=>{
      const anchor = i===0 ? 'start' : (i===hist.length-1 ? 'end' : 'middle');
      const x = i===0 ? padL : (i===hist.length-1 ? W-padR : xOf(i));
      xLabelSvg += '<text class="val-chart-axlbl" x="'+x.toFixed(1)+'" y="'+(H-7)+'" text-anchor="'+anchor+'">'+escapeHtml(fmtDate(new Date(hist[i].date).getTime()))+'</text>';
    });

    const net = vals[vals.length-1] - vals[0];
    const first = hist[0], last = hist[hist.length-1];
    const summary = 'RR history, '+hist.length+' matches, from '+(first.tier||'unranked')+' at '+first.rr
      + ' RR to '+(last.tier||'unranked')+' at '+last.rr+' RR, net '+(net>0?'plus ':'')+net+' RR.';

    wrap.innerHTML = '<svg class="val-chart-svg" viewBox="0 0 '+W+' '+H+'" width="'+W+'" height="'+H+'"'
      + ' role="img" tabindex="0">'
      + defsSvg + gridSvg + areaSvg + lineSvg + dotsSvg + tierLabelSvg + xLabelSvg
      + '<line class="val-chart-cursor" x1="0" y1="'+padT+'" x2="0" y2="'+plotBottom+'"/>'
      + '<circle class="val-chart-hoverdot" cx="0" cy="0" r="5" stroke="var(--surface)" stroke-width="2"/>'
      + '</svg>'
      + '<div class="val-chart-tip" hidden>'
      + '<div class="val-chart-tip-date"></div>'
      + '<div class="val-chart-tip-rank"></div>'
      + '<div class="val-chart-tip-rr"><span class="val-chart-tip-rrval"></span><span class="val-chart-tip-delta"></span></div>'
      + '</div>';
    chartGradId++;
    // .hovering lives on the container, which survives the innerHTML above — without this, a
    // re-render (zoom change, resize) leaves the previous hover state on, stranding the crosshair
    // and dot at the fresh SVG's default 0,0
    wrap.classList.remove('hovering');

    // stats strip: the headline the chart is making, stated in words above it — and the only form
    // of the chart's content that a screen reader or a reduced-motion/no-hover user can read
    const ups = hist.filter(h=> (h.lastChange||0) > 0).length;
    const downs = hist.filter(h=> (h.lastChange||0) < 0).length;
    const netCls = net > 0 ? 'up' : (net < 0 ? 'down' : 'flat');
    const netGlyph = net > 0 ? '▲' : (net < 0 ? '▼' : '–');
    // today's games, whatever range is picked: the running total of a session
    const today = fullHist.filter(h=> localDateStr(new Date(h.date)) === localDateStr(new Date()));
    const dayNet = today.reduce((t,h)=> t + (h.lastChange||0), 0);
    statsEl.innerHTML =
        (today.length ? '<div class="val-chart-stat"><div class="val-chart-stat-num '+(dayNet>0?'up':dayNet<0?'down':'flat')+'">'
          + '<span aria-hidden="true">'+(dayNet>0?'▲':dayNet<0?'▼':'–')+'</span> '+(dayNet>0?'+':'')+dayNet+'</div>'
          + '<div class="val-chart-stat-lbl">RR today, '+today.length+' match'+(today.length===1?'':'es')+'</div></div>' : '')
      + '<div class="val-chart-stat"><div class="val-chart-stat-num '+netCls+'">'
      + '<span aria-hidden="true">'+netGlyph+'</span> '+(net>0?'+':'')+net+'</div>'
      + '<div class="val-chart-stat-lbl">Net RR this range</div></div>'
      + '<div class="val-chart-stat"><div class="val-chart-stat-num">'+hist.length+'</div>'
      + '<div class="val-chart-stat-lbl">Matches</div></div>'
      + '<div class="val-chart-stat"><div class="val-chart-stat-num">'+ups+' <span class="val-chart-stat-sep">/</span> '+downs+'</div>'
      + '<div class="val-chart-stat-lbl">RR gained / lost</div></div>';

    /* Hover readout. Replaces the old per-dot <title> tooltips, which needed a pixel-accurate hit
       on a 3.5px circle and then waited on the OS tooltip delay. This snaps to the nearest match
       anywhere in the plot and reads instantly. */
    const svgEl = wrap.querySelector('svg');
    svgEl.setAttribute('aria-label', summary); // set as a property — tier names reach it unescaped
    const tipEl = wrap.querySelector('.val-chart-tip');
    const cursorEl = wrap.querySelector('.val-chart-cursor');
    const hoverDotEl = wrap.querySelector('.val-chart-hoverdot');
    const step = hist.length > 1 ? (W-padL-padR)/(hist.length-1) : 1;
    let hoverIdx = -1;

    function showHoverAt(i){
      i = Math.max(0, Math.min(hist.length-1, i));
      if(i === hoverIdx) return;
      hoverIdx = i;
      const h = hist[i], x = xOf(i), y = yOf(vals[i]);
      const c = valTierColor(h.tier);
      cursorEl.setAttribute('x1', x.toFixed(1)); cursorEl.setAttribute('x2', x.toFixed(1));
      hoverDotEl.setAttribute('cx', x.toFixed(1)); hoverDotEl.setAttribute('cy', y.toFixed(1));
      hoverDotEl.setAttribute('fill', c);
      wrap.classList.add('hovering');
      tipEl.hidden = false;
      // the tier color goes in as a custom property so CSS can derive a readable text shade for
      // the active theme, same as the account cards do
      tipEl.style.setProperty('--tier', c);
      tipEl.querySelector('.val-chart-tip-date').textContent = fmtDate(new Date(h.date).getTime());
      tipEl.querySelector('.val-chart-tip-rank').textContent = h.tier || 'Unranked';
      tipEl.querySelector('.val-chart-tip-rrval').textContent = h.rr + ' RR';
      const d = h.lastChange || 0;
      const deltaEl2 = tipEl.querySelector('.val-chart-tip-delta');
      deltaEl2.textContent = d > 0 ? ('▲ +'+d) : (d < 0 ? ('▼ '+d) : '–');
      deltaEl2.className = 'val-chart-tip-delta ' + (d > 0 ? 'up' : (d < 0 ? 'down' : 'flat'));
      // clamp inside the plot so the tooltip never hangs off either edge
      const tw = tipEl.offsetWidth, th = tipEl.offsetHeight;
      tipEl.style.left = Math.max(2, Math.min(W - tw - 2, x - tw/2)).toFixed(1) + 'px';
      tipEl.style.top  = Math.max(2, y - th - 14).toFixed(1) + 'px';
    }
    function hideHover(){ hoverIdx = -1; wrap.classList.remove('hovering'); tipEl.hidden = true; }
    function idxFromEvent(e){
      const rect = svgEl.getBoundingClientRect();
      if(!rect.width) return 0;
      return Math.round(((e.clientX - rect.left) * (W / rect.width) - padL) / step);
    }
    svgEl.addEventListener('pointermove', e=> showHoverAt(idxFromEvent(e)));
    svgEl.addEventListener('pointerdown', e=> showHoverAt(idxFromEvent(e)));
    svgEl.addEventListener('pointerleave', hideHover);
    svgEl.addEventListener('pointercancel', hideHover);
    svgEl.addEventListener('blur', hideHover);
    // arrow keys walk the same readout, so the per-match detail isn't pointer-only
    svgEl.addEventListener('keydown', e=>{
      if(e.key === 'ArrowRight' || e.key === 'ArrowLeft'){
        e.preventDefault();
        showHoverAt((hoverIdx < 0 ? hist.length-1 : hoverIdx) + (e.key === 'ArrowRight' ? 1 : -1));
      } else if(e.key === 'Home'){ e.preventDefault(); showHoverAt(0); }
      else if(e.key === 'End'){ e.preventDefault(); showHoverAt(hist.length-1); }
      else if(e.key === 'Escape'){ hideHover(); }
    });
    // clicking a card re-renders this whole panel, so nothing here needs teardown — the listeners
    // die with the elements they're bound to
  }

  function showValAddErr(msg){
    const e2 = el('valAddErr');
    e2.textContent = msg;
    e2.style.display = 'block';
  }

  el('valSaveKeyBtn').addEventListener('click', ()=>{
    state.valorant.apiKey = el('valApiKey').value.trim();
    save(); renderValorant();
  });

  el('valAddAccountBtn').addEventListener('click', ()=>{
    el('valAddErr').style.display = 'none';
    const raw = el('valNewRiotId').value.trim();
    const region = el('valNewRegion').value;
    const platform = el('valNewPlatform').value;
    if(!raw.includes('#')){ showValAddErr('Enter a Riot ID in the form Name#Tag, e.g. "Henrik3#VALO".'); return; }
    const hashIdx = raw.indexOf('#');
    const name = raw.slice(0, hashIdx).trim();
    const tag = raw.slice(hashIdx+1).trim();
    if(!name || !tag){ showValAddErr('Enter a Riot ID in the form Name#Tag, e.g. "Henrik3#VALO".'); return; }
    if(state.valorant.accounts.some(a=> a.name.toLowerCase()===name.toLowerCase() && a.tag.toLowerCase()===tag.toLowerCase() && a.region===region)){
      showValAddErr('That account is already being tracked.'); return;
    }
    const acc = { id: uid(), name, tag, region, platform, history: [], current: null, lastFetched: null, group: '', lastAgent: '' };
    state.valorant.accounts.push(acc);
    state.valorant.selectedAccountId = acc.id;
    el('valNewRiotId').value = '';
    save(); renderValorant();
    fetchValorantAccount(acc.id, 0);
  });
  el('valNewRiotId').addEventListener('keydown', e=>{ if(e.key==='Enter') el('valAddAccountBtn').click(); });


  /* ================= VOD REVIEW =================
     A tally of the mistakes caught while reviewing your own demos: one row per mistake, a +1 you
     tap as you spot it, and a range toggle answering "which do I make most" over today / the last
     week / all time.

     Three things hold it up. Counts are stored as PER-DAY buckets (m.days['YYYY-MM-DD']) rather
     than a running total, which is what makes the range toggle possible at all without keeping one
     record per press — a total alone can only ever answer "all time". Those buckets are trimmed to
     VOD_DAY_CAP days on write, because this rides the shared blob that is re-uploaded in full on
     every save from every tab (the state.access ACCESS_LOG_CAP reasoning). And a mistake is
     identified by its id, never its name, so renaming one keeps its history — the suggestion chips
     add by name, so they check for an existing row case-insensitively instead of stacking a
     near-duplicate next to it. */
  const VOD_DAY_CAP = 400;
  // Seeds for the chip row, not a fixed taxonomy: they're one tap to add and then ordinary rows
  // that can be renamed or deleted. Kept to the mistakes a review actually names out loud.
  const VOD_SUGGESTIONS = ['Dry peeked','No trade','Wide swung','Over-aggro','Died first','Bad crosshair placement',
    'Re-peeked same angle','Wasted util','No util before entry','Bad rotate','Over-rotated','No comms',
    'Force bought','Saved when I should buy','Peeked without info','Tunnel vision','Ignored minimap',
    'Lost ult tracking','Bad spacing','Reloaded in the open','Chased the kill','Planted in the open',
    'Late defuse call','Panic sprayed'];

  // Search text lives in a module variable, not in state: it's a way of looking at the list right
  // now, and persisting it would hide most of the tally on the next visit with no clue why.
  let valVodQuery = '';

  function valVodMistakes(){ return (state.valorant.vod && state.valorant.vod.mistakes) || []; }
  function valVodRange(){ return (state.valorant.vod && state.valorant.vod.range) || 'all'; }

  // Sum a mistake's per-day buckets over the active range. 'today' is one key; '7' is the last
  // seven CALENDAR days including today (localDateStr, never now-7*24h — a millisecond window cuts
  // off mid-way through the oldest day, the calendar.js daysLeft() ruling).
  function valVodCount(m, range){
    const days = m.days || {};
    if(range === 'all') return Object.keys(days).reduce((n,k)=> n + (days[k]||0), 0);
    if(range === 'today') return days[localDateStr(new Date())] || 0;
    let n = 0;
    for(let i=0;i<7;i++){
      const d = new Date(); d.setDate(d.getDate()-i);
      n += days[localDateStr(d)] || 0;
    }
    return n;
  }

  function valVodBump(id, delta){
    const m = valVodMistakes().find(x=> x.id === id);
    if(!m) return;
    const key = localDateStr(new Date());
    if(!m.days) m.days = {};
    const next = (m.days[key] || 0) + delta;
    // a minus-one never goes below zero for the day and clears the key entirely at zero, so an
    // untouched day leaves no bucket behind to spend cap space
    if(next > 0) m.days[key] = next; else delete m.days[key];
    const keys = Object.keys(m.days).sort();
    if(keys.length > VOD_DAY_CAP) keys.slice(0, keys.length - VOD_DAY_CAP).forEach(k=> delete m.days[k]);
    save(); renderValVod();
  }

  function valVodAdd(name){
    const clean = (name||'').trim();
    if(!clean) return;
    const existing = valVodMistakes().find(m=> m.name.trim().toLowerCase() === clean.toLowerCase());
    if(existing){
      // adding a mistake you already track is almost always a mis-remembered name, not a request
      // for a second row — bump the one that already holds the history instead
      valVodBump(existing.id, 1);
      return;
    }
    valVodMistakes().push({ id: uid(), name: clean, days: {} });
    save(); renderValVod();
  }

  function valVodLastDay(m){
    const keys = Object.keys(m.days || {}).sort();
    const last = keys[keys.length-1];
    if(!last) return 'never';
    if(last === localDateStr(new Date())) return 'today';
    const y = new Date(); y.setDate(y.getDate()-1);
    if(last === localDateStr(y)) return 'yesterday';
    return last;
  }

  function renderValVod(){
    const range = valVodRange();
    ['today','7','all'].forEach(r=>{
      const btn = el('valVodRangeBtn' + (r === '7' ? '7' : r.charAt(0).toUpperCase() + r.slice(1)));
      if(btn) btn.classList.toggle('active', r === range);
    });

    const list = valVodMistakes().map(m=> ({ m, n: valVodCount(m, range), total: valVodCount(m, 'all') }));
    // ordered by the count being SHOWN, so the top row always answers the question the range asks;
    // ties fall back to the all-time count and then to the name, so the order can't jitter
    list.sort((a,b)=> b.n - a.n || b.total - a.total || a.m.name.localeCompare(b.m.name));
    const top = list[0] && list[0].n ? list[0] : null;
    const sum = list.reduce((n,r)=> n + r.n, 0);
    const rangeLbl = range === 'today' ? 'today' : (range === '7' ? 'in the last 7 days' : 'all time');

    // the summary and the meter scale are computed from the WHOLE list above, then the rows are
    // filtered — a filtered row keeps the bar length it has in the real ranking
    const q = valVodQuery.trim().toLowerCase();
    const shown = q ? list.filter(r=> r.m.name.toLowerCase().includes(q)) : list;

    el('valVodEmpty').style.display = list.length ? 'none' : 'block';
    // Add turns on the moment the field holds something that isn't already a row: the field is the
    // add form, so the button has to say so rather than waiting to be looked for
    const dupe = q && valVodMistakes().some(m=> m.name.trim().toLowerCase() === q);
    const addBtn = el('valVodAddBtn');
    addBtn.hidden = !q || !!dupe;
    addBtn.textContent = 'Add “' + valVodQuery.trim() + '”';
    const noMatch = el('valVodNoMatch');
    noMatch.style.display = (list.length && !shown.length) ? 'block' : 'none';
    noMatch.textContent = 'Nothing tracked matches that yet — press Enter to add it.';

    // one figure, one name: the count leads because it is the number that moves while you review,
    // and the most-common name sits beside it as the thing that number is asking you to fix
    el('valVodSummary').innerHTML = !list.length ? ''
      : '<span class="val-vod-figure"><b>' + sum + '</b> <span>mistake' + (sum === 1 ? '' : 's') + ' ' + rangeLbl + '</span></span>'
        + (top ? '<span class="val-vod-topmost">Most common <b>' + escapeHtml(top.m.name) + '</b></span>' : '');

    el('valVodList').innerHTML = shown.map(r=>{
      /* One line per mistake so a whole review's worth of them is on screen at once: the name, the
         count and the two steppers are the line, and the share-of-the-busiest meter is a 2px rule
         along the row's bottom edge rather than a block of its own. The all-time/last-logged detail
         that used to be a second line is the row's title instead — it's reference, not something
         read while tapping. */
      const pct = top && top.n ? Math.round((r.n / top.n) * 100) : 0;
      /* Heat: how red a row is IS its share of the worst one, so the list reads as a gradient from
         the mistake to fix down to the ones that barely happen. It's emitted as two percentages
         rather than one ratio because CSS color-mix() wants a percentage directly — the strong one
         colours the count and the meter, the soft one is the wash behind the row. Both are 0 for a
         row with no logs in this range, which is what keeps an untouched list plain. */
      const heat = r.n ? pct : 0;
      const tip = r.m.name + ' — ' + r.total + ' all time, last logged ' + valVodLastDay(r.m);
      return '<div class="val-vod-row' + (r.n ? '' : ' is-zero') + '" data-vodid="' + escapeHtml(r.m.id) + '"'
        + ' style="--vod-heat:' + heat + '%;--vod-heat-soft:' + (heat * 0.13).toFixed(1) + '%"'
        + ' title="' + escapeHtml(tip).replace(/"/g,'&quot;') + '">'
        + '<div class="val-vod-namewrap">'
          + '<span class="val-vod-name" data-vodname tabindex="0" role="button" title="Rename"><span class="val-vod-nametxt"></span></span>'
          + '<input type="text" class="val-vod-nameedit" data-vodedit maxlength="60" aria-label="Mistake name" hidden>'
        + '</div>'
        + '<div class="val-vod-tally"><b>' + r.n + '</b><span>&times;</span></div>'
        + '<button type="button" class="val-vod-step" data-vodact="dec" title="Undo one" aria-label="Undo one ' + escapeHtml(r.m.name) + '">&minus;</button>'
        + '<button type="button" class="val-vod-step val-vod-inc" data-vodact="inc" title="Log one" aria-label="Add one ' + escapeHtml(r.m.name) + '">+</button>'
        + '<button type="button" class="val-vod-del" data-vodact="del" title="Delete mistake" aria-label="Delete ' + escapeHtml(r.m.name) + '">&#10005;</button>'
        + '<div class="val-vod-meter"><span style="width:' + pct + '%"></span></div>'
      + '</div>';
    }).join('');
    // names are ASSIGNED (textContent / .value), never interpolated into a value="..." attribute —
    // escapeHtml() does not escape double quotes (the notes.js title-input rule)
    Array.prototype.forEach.call(el('valVodList').children, (row, i)=>{
      const view = row.querySelector('[data-vodname] .val-vod-nametxt');
      if(view) view.textContent = shown[i].m.name;
      const input = row.querySelector('[data-vodedit]');
      if(input) input.value = shown[i].m.name;
    });
    markValVodClipped();

    // Chips for anything not already tracked, filtered by the same query as the rows — typing
    // "dry" narrows the rail to "Dry peeked", so the common case is three keystrokes and a tap.
    // The rail empties itself once every suggestion has been added.
    const have = {};
    valVodMistakes().forEach(m=> { have[m.name.trim().toLowerCase()] = true; });
    const chips = VOD_SUGGESTIONS.filter(name=> !have[name.toLowerCase()] && (!q || name.toLowerCase().includes(q)));
    el('valVodSuggest').innerHTML = chips.map(name=>
      '<button type="button" class="val-vod-chip" data-vodadd="' + escapeHtml(name) + '">+ ' + escapeHtml(name) + '</button>').join('');
  }

  /* A one-line row clips a long mistake name, so hovering (or focusing) one slides the text across
     to show the rest of it and slides it back. The overflow can only be MEASURED, not expressed in
     CSS, so each name gets its own --vod-shift/--vod-dur written here after every render and the
     animation itself lives in the stylesheet; rows that fit are left completely alone, which is
     most of them. Duration is proportional to the distance (a fixed one crawls across a two-word
     overrun and races across a long one), and the whole thing is switched off under
     prefers-reduced-motion in CSS — the row's title attribute already carries the full name, so
     nothing is only available through the animation. */
  function markValVodClipped(){
    Array.prototype.forEach.call(el('valVodList').querySelectorAll('[data-vodname]'), name=>{
      const txt = name.firstElementChild;
      if(!txt) return;
      const over = txt.scrollWidth - name.clientWidth;
      if(over > 2){
        name.classList.add('is-clipped');
        name.style.setProperty('--vod-shift', (-over - 2) + 'px');
        name.style.setProperty('--vod-dur', Math.min(9, Math.max(2.4, over / 26)).toFixed(2) + 's');
      }else{
        name.classList.remove('is-clipped');
        name.style.removeProperty('--vod-shift');
        name.style.removeProperty('--vod-dur');
      }
    });
  }

  /* Renaming is a swap rather than a permanently-live input: an input can't be made to slide its
     own text, and a row of twelve boxed fields read as a form instead of a tally. The input is
     already in the markup and merely unhidden, so the caret lands in the same place the text was
     sitting. */
  // the name as it stood when the edit began, so clearing the field and clicking away can be
  // undone — m.name itself is overwritten on every keystroke
  let valVodLastGoodName = '';
  function openValVodRename(nameEl){
    const wrap = nameEl.parentElement;
    valVodLastGoodName = (nameEl.textContent || '').trim();
    const input = wrap.querySelector('[data-vodedit]');
    if(!input) return;
    nameEl.hidden = true;
    input.hidden = false;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  // Deliberately does NOT re-render: a click on the same row's + is what usually ends the edit, and
  // rebuilding the list on focusout would destroy that button between mousedown and click, eating
  // the press. The view span is updated in place and re-measured instead.
  function closeValVodRename(input){
    const row = input.closest('[data-vodid]');
    const m = valVodMistakes().find(x=> x.id === (row && row.dataset.vodid));
    // an empty name would leave a row with nothing to click, so a blank commit reverts instead
    // the per-keystroke handler above has already written every intermediate value, so a blank
    // field has to be undone here rather than merely ignored
    if(m && !input.value.trim()){ input.value = valVodLastGoodName || m.name; }
    if(m && m.name !== input.value){ m.name = input.value; save(); }
    const nameEl = row && row.querySelector('[data-vodname]');
    if(nameEl && m){
      nameEl.firstElementChild.textContent = m.name;
      if(row.title) row.title = row.title.replace(/^[^—]*—/, m.name + ' —');
    }
    input.hidden = true;
    if(nameEl){ nameEl.hidden = false; markValVodClipped(); }
  }

  /* Every control inside the panel is rebuilt by renderValVod(), so all of them are delegated from
     the panel itself, which is not — the same arrangement as #valSubtabLive. */
  el('valSubtabVod').addEventListener('click', e=>{
    const chip = e.target.closest('[data-vodadd]');
    if(chip){ valVodAdd(chip.dataset.vodadd); return; }
    const nameEl = e.target.closest('[data-vodname]');
    if(nameEl){ openValVodRename(nameEl); return; }
    const btn = e.target.closest('[data-vodact]');
    if(!btn) return;
    const row = btn.closest('[data-vodid]');
    if(!row) return;
    const id = row.dataset.vodid;
    if(btn.dataset.vodact === 'inc') valVodBump(id, 1);
    else if(btn.dataset.vodact === 'dec') valVodBump(id, -1);
    else if(btn.dataset.vodact === 'del'){
      const m = valVodMistakes().find(x=> x.id === id);
      if(!m) return;
      if(!confirm('Delete "' + m.name + '" and its whole count history?')) return;
      state.valorant.vod.mistakes = valVodMistakes().filter(x=> x.id !== id);
      save(); renderValVod();
    }
  });
  // renaming keeps the row's id and therefore its history; it never re-renders on input, or the
  // field would be rebuilt mid-keystroke and drop the caret (the notes.js rule) — the re-render
  // that re-measures the sliding text happens once, on the way out
  el('valSubtabVod').addEventListener('input', e=>{
    const input = e.target.closest('[data-vodedit]');
    if(!input) return;
    const row = input.closest('[data-vodid]');
    const m = valVodMistakes().find(x=> x.id === (row && row.dataset.vodid));
    if(!m) return;
    m.name = input.value;
    save();
  });
  // capture, because focusout/blur do not bubble
  el('valSubtabVod').addEventListener('focusout', e=>{
    const input = e.target.closest && e.target.closest('[data-vodedit]');
    if(input && !input.hidden) closeValVodRename(input);
  });
  el('valSubtabVod').addEventListener('keydown', e=>{
    const input = e.target.closest && e.target.closest('[data-vodedit]');
    if(input){
      if(e.key === 'Enter' || e.key === 'Escape'){ e.preventDefault(); input.blur(); }
      return;
    }
    // the name is a span acting as a button, so it needs the keyboard path a button has for free
    const nameEl = e.target.closest && e.target.closest('[data-vodname]');
    if(nameEl && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); openValVodRename(nameEl); }
  });
  /* The one field is the search AND the add form. Committing it clears the query too — leaving it
     filtered would hide every row but the one just added, which reads as the rest having gone. */
  function commitValVodField(){
    const raw = el('valVodSearch').value;
    if(!raw.trim()) return;
    valVodQuery = '';
    el('valVodSearch').value = '';
    valVodAdd(raw);   // ends in renderValVod()
  }
  el('valVodAddBtn').addEventListener('click', commitValVodField);
  // the field is static markup, so typing in it re-renders the list without rebuilding the field
  // the caret is in
  el('valVodSearch').addEventListener('input', e=>{ valVodQuery = e.target.value; renderValVod(); });
  el('valVodSearch').addEventListener('keydown', e=>{
    if(e.key === 'Enter'){ e.preventDefault(); commitValVodField(); return; }
    if(e.key !== 'Escape') return;
    valVodQuery = ''; e.target.value = ''; renderValVod();
  });
  el('valVodRangeToggle').addEventListener('click', e=>{
    const btn = e.target.closest('[data-vodrange]');
    if(!btn) return;
    state.valorant.vod.range = btn.dataset.vodrange;
    save(); renderValVod();
  });
