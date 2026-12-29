  /* ---------- persistence ----------
     This app can run two ways:
     1) Inside Claude (claude.ai) — uses the built-in window.storage API automatically, no setup needed.
     2) Deployed elsewhere (e.g. GitHub Pages) — window.storage won't exist, so it falls back to Supabase.
        No login: every visitor reads/writes the same shared row (see SHARED_ROW_ID below).
        Anyone with the link can view and edit the data — there's no per-user separation.
        To enable that, create a free Supabase project, then:
          a) Table + policy (run in the Supabase SQL editor):
               create table app_data (
                 id text primary key,
                 data jsonb,
                 updated_at timestamptz default now()
               );
               alter table app_data enable row level security;
               create policy "Anyone can read and write" on app_data
                 for all using (true) with check (true);
          b) Paste your Project URL and anon public key below.

     Three rows are used in this table: id='shared' (this file — every tab's data, one JSON blob),
     id='jobs' (the Jobs tab — see js/jobs.js) and id='notes' (the Notes outliner — see js/notes.js).
     Those two save/load independently so a growing application list or notes tree isn't re-uploaded
     on every unrelated edit, and so their own frequent writes don't re-upload everything else. No
     extra SQL is needed for the additional rows: the policy above already covers any id, and the
     app creates each row itself on first save.
  ---------------------------------- */
  const SUPABASE_URL = 'https://gsmzeqybnacjtxtrpuil.supabase.co';
  const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImdzbXplcXlibmFjanR4dHJwdWlsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODQ1NDI3OTIsImV4cCI6MjEwMDExODc5Mn0.99hVBDa3ZWFxj4rRQFfBW28MCgsaWHT7PTJFZJqca8I';

  const usingClaudeStorage = (typeof window.storage !== 'undefined' && window.storage && typeof window.storage.get === 'function');
  const supabaseConfigured = !SUPABASE_URL.includes('YOUR_SUPABASE') && !SUPABASE_ANON_KEY.includes('YOUR_SUPABASE');
  // No login: everyone who opens this page reads/writes the same row. Anyone with the
  // link can view and edit the data — there is no per-user separation.
  const SHARED_ROW_ID = 'shared';
  let supa = null;
  // Guards against clobbering remote data with the in-memory defaults: save() is a no-op until
  // a load has genuinely succeeded (either real data was applied, or we positively confirmed
  // there's nothing saved yet). A failed/ambiguous load must never be allowed to trigger a save.
  let loadedOk = false;
  // The row's updated_at as of our last successful load/save. save() uses this for optimistic
  // concurrency: if another tab/device saved after we last read, our updated_at is stale and the
  // conditional write below matches zero rows, so we stop instead of silently clobbering their edit.
  let lastKnownUpdatedAt = null;
  let conflictShown = false;
  // True while this page holds an edit the server doesn't: a save is running, was refused as a
  // conflict, or failed offline. pullIfRemoteNewer() must never replace `state` while it is set.
  let localUnsaved = false;

  function showConflictBanner(){
    if(conflictShown) return;
    conflictShown = true;
    const b = el('conflictBanner');
    b.style.display = 'block';
    b.innerHTML = 'Another tab or device saved newer changes to this data after this page loaded its copy. Your latest edit here was <b>not saved</b>, to avoid overwriting theirs.'
      + '<div class="conflict-actions">'
      + '<button class="btn btn-sm btn-primary" id="conflictReloadBtn">Reload to see their changes</button>'
      + '<button class="btn btn-sm btn-ghost" id="conflictForceBtn">Keep my changes (overwrite theirs)</button>'
      + '</div>';
    // choosing theirs is choosing to drop this edit, so load() must not offer it back
    el('conflictReloadBtn').addEventListener('click', ()=>{ forgetUnsynced(SHARED_ROW_ID); window.location.reload(); });
    el('conflictForceBtn').addEventListener('click', async ()=>{ await save(true); });
  }
  function hideConflictBanner(){
    if(!conflictShown) return;
    conflictShown = false;
    el('conflictBanner').style.display = 'none';
  }

  /* ---------- offline data cache ----------
     Mirrors the last known-good state into localStorage so the app has something
     to show when Supabase (or window.storage) can't be reached — e.g. no signal
     on the iPhone, or the desktop browser is offline. What makes an edit in it
     outlive the page is the "unsynced edits" block below; save() still uses the
     optimistic-concurrency check (lastKnownUpdatedAt), so a stale offline copy
     can never silently clobber a newer save made elsewhere.
  ---------------------------------------- */
  const OFFLINE_CACHE_KEY = 'p25-offline-data';
  // The copy just read from the server. An edit on its way out goes through mirrorUnsynced().
  function cacheStateLocally(){
    if(keepUnsyncedMirror(SHARED_ROW_ID)) return;
    // updatedAt travels with the snapshot so a fresh offline load can restore it into
    // lastKnownUpdatedAt below — without it, the first save() after reconnecting would
    // fall through to the unconditional upsert branch and could clobber a newer remote save.
    try{ localStorage.setItem(OFFLINE_CACHE_KEY, JSON.stringify({ data: state, cachedAt: Date.now(), updatedAt: lastKnownUpdatedAt })); }
    catch(e){ /* private browsing / storage quota — best effort only */ }
  }
  function loadLocalCache(){
    try{
      const raw = localStorage.getItem(OFFLINE_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    }catch(e){ return null; }
  }
  /* ---------- unsynced edits ----------
     An edit that never reached the server (offline, or the page closed while it was being sent)
     used to live only in the mirror above, and the next online load replaced that mirror with the
     server's copy: the edit was gone, after a banner had promised it would sync. So each of the
     four stores (this row, jobs, notes, scratch) leaves a small mark beside its mirror until the
     server confirms the write, and load() looks for that mark before it trusts the server's copy.

       p25-unsynced-<row>  { rev, base, sent:[iso…], last, at }
         rev   ties the mark to the mirror written with it. A mirror that failed to write (quota)
               leaves an older one behind, and that one must never be mistaken for the edit.
         base  the row's updated_at the edit was made on top of
         sent  every updated_at this device tried to write on top of base; `last` is this rev's.
               The row can carry one of these although no reply ever arrived.
       p25-base-<row>  { at, data }  the server's row the edit was made on (liveKeepBase() in
               js/live.js). With it, an edit whose row has since been changed elsewhere is merged.
       p25-unsynced-copy-<row>  { data, at }  the same edit when there is no such copy: kept whole
               until the user picks a side (offerUnsyncedCopy()). */
  const UNSYNCED_KEY = 'p25-unsynced-';
  const UNSYNCED_COPY_KEY = 'p25-unsynced-copy-';
  const sameStamp = (a, b) => !!a && !!b && Date.parse(a) === Date.parse(b); // '…Z' vs '…+00:00'
  function readLocalJson(key){
    try{ const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : null; }catch(e){ return null; }
  }
  function forgetUnsynced(row){
    try{ localStorage.removeItem(UNSYNCED_KEY + row); localStorage.removeItem(LIVE_BASE_KEY + row); }catch(e){}
  }
  function hasUnsynced(row){ return !!readLocalJson(UNSYNCED_KEY + row); }
  // localStorage is shared by every tab, so a mark on its own doesn't say whose edit it is. Only
  // the page that made it (or picked it up from an earlier visit) may act on it.
  const ownRevs = {};
  function ownsUnsynced(row){ const m = readLocalJson(UNSYNCED_KEY + row); return !!m && m.rev === ownRevs[row]; }
  function adoptUnsynced(row, mirror){ const m = readLocalJson(UNSYNCED_KEY + row); if(m && mirror && mirror.rev === m.rev) ownRevs[row] = m.rev; }
  // A guest session reads the server's copy but may never write, so it can neither deliver the
  // owner's pending edit nor be allowed to replace the mirror holding it.
  function keepUnsyncedMirror(row){ return !appCanWrite() && hasUnsynced(row); }

  // Mirrors an edit before it is sent. Returns its rev, or null when this device can't store it.
  function mirrorUnsynced(row, cacheKey, data, base){
    const prev = readLocalJson(UNSYNCED_KEY + row);
    const rev = uid();
    const carry = !!prev && (prev.base || null) === (base || null);
    try{
      localStorage.setItem(cacheKey, JSON.stringify({ data, cachedAt: Date.now(), updatedAt: base, rev }));
      localStorage.setItem(UNSYNCED_KEY + row, JSON.stringify({ rev, base: base || null, sent: carry ? (prev.sent || []) : [], last: null, at: Date.now() }));
      ownRevs[row] = rev;
      return rev;
    }catch(e){ forgetUnsynced(row); return null; }
  }
  // clears the mark only if nothing newer has been mirrored since
  function confirmSynced(row, rev){
    const mark = readLocalJson(UNSYNCED_KEY + row);
    if(mark && mark.rev === rev) forgetUnsynced(row);
  }

  /* The one conditional write behind all four stores. Throws when the server can't be reached.
     Zero rows matched normally means someone else saved in between, but a reply lost on the way
     back looks identical: the row then carries a stamp this page wrote itself. That case is
     retried on top of it instead of accusing "another device". */
  const sentStamps = {}; // row -> stamps this page has tried to write
  async function pushRow(row, payload, base, force, rev){
    const nowIso = new Date().toISOString();
    const mine = sentStamps[row] || (sentStamps[row] = []);
    const mark = readLocalJson(UNSYNCED_KEY + row);
    const ours = mine.concat((mark && mark.rev === rev && mark.sent) || []); // incl. an earlier visit's
    mine.push(nowIso); // before it is sent: the reply is the part that may never come
    if(mine.length > 20) mine.shift();
    if(mark && rev && mark.rev === rev){
      mark.sent = (mark.sent || []).concat(nowIso).slice(-20);
      mark.last = nowIso;
      try{ localStorage.setItem(UNSYNCED_KEY + row, JSON.stringify(mark)); }catch(e){}
    }
    const table = () => supa.from('app_data');
    let data, error;
    if(base && !force){
      const update = from => table().update({ data: payload, updated_at: nowIso })
        .eq('id', row).eq('updated_at', from).select('updated_at');
      ({ data, error } = await update(base));
      if(error) throw error;
      if(!data || !data.length){
        const head = await table().select('updated_at').eq('id', row).maybeSingle();
        if(head.error) throw head.error;
        const theirs = head.data && head.data.updated_at;
        if(!ours.some(s => sameStamp(s, theirs))) return { conflict: true };
        ({ data, error } = await update(theirs));
        if(error) throw error;
        if(!data || !data.length) return { conflict: true };
      }
    } else {
      ({ data, error } = await table().upsert({ id: row, data: payload, updated_at: nowIso }).select('updated_at'));
      if(error) throw error;
    }
    return { conflict: false, updatedAt: (data && data[0] && data[0].updated_at) || nowIso };
  }

  /* Called by each load with the row's current updated_at (null = no such row). Returns this
     device's undelivered data when it can simply be sent on, because the server still holds what
     the edit was made on top of. When the row has moved on, the two are merged if this device kept
     what the edit was made on; otherwise it is set aside for the user, and null comes back,
     meaning "use the server's copy". `remoteText` is the server's row as JSON. */
  function takeUnsynced(row, cacheKey, remoteUpdatedAt, remoteText){
    if(!appCanWrite()) return null;
    const mark = readLocalJson(UNSYNCED_KEY + row);
    if(!mark) return null;
    const mirror = readLocalJson(cacheKey);
    const landed = sameStamp(mark.last, remoteUpdatedAt);
    if(landed || !mirror || !mirror.data || mirror.rev !== mark.rev){ forgetUnsynced(row); return null; }
    const untouched = !remoteUpdatedAt || sameStamp(mark.base, remoteUpdatedAt)
      || (mark.sent || []).some(s => sameStamp(s, remoteUpdatedAt));
    if(untouched) return mirror.data;
    const base = readLocalJson(LIVE_BASE_KEY + row);
    if(base && remoteText && sameStamp(base.at, mark.base)){
      const merged = liveMerge(row, base.data, mirror.data, JSON.parse(remoteText));
      forgetUnsynced(row); // the caller saves the merge, which leaves a mark of its own
      liveClash(row, merged.clashes);
      return merged.doc;
    }
    try{
      localStorage.setItem(UNSYNCED_COPY_KEY + row, JSON.stringify({ data: mirror.data, at: mark.at || mirror.cachedAt }));
    }catch(e){ console.error('could not set the unsynced copy of ' + row + ' aside', e); }
    forgetUnsynced(row);
    return null;
  }
  // The banner for a copy takeUnsynced() set aside. It stays across reloads until one is picked.
  function offerUnsyncedCopy(row, hostId, what, apply){
    const id = 'unsyncedCopy-' + row;
    const old = el(id); if(old) old.remove();
    const copy = appCanWrite() ? readLocalJson(UNSYNCED_COPY_KEY + row) : null;
    const host = el(hostId);
    if(!copy || !copy.data || !host) return;
    const b = document.createElement('div');
    b.id = id;
    b.className = host.className + ' unsynced-copy';
    b.setAttribute('role', 'status');
    const when = copy.at ? new Date(copy.at).toLocaleString(undefined, { dateStyle:'medium', timeStyle:'short' }) : 'earlier';
    b.innerHTML = '<span>Changes you made to ' + what + ' on this device (' + escapeHtml(when) + ') never reached the server, and it has been changed elsewhere since. '
      + 'You’re looking at the server’s version.</span>'
      + '<div class="conflict-actions">'
      + '<button type="button" class="btn btn-sm btn-primary" data-keep="server">Keep the server’s version</button>'
      + '<button type="button" class="btn btn-sm btn-ghost" data-keep="device">Replace it with this device’s</button>'
      + '</div>';
    b.addEventListener('click', e=>{
      const pick = e.target.closest('[data-keep]');
      if(!pick) return;
      b.remove();
      if(pick.dataset.keep === 'device') apply(copy.data);
      try{ localStorage.removeItem(UNSYNCED_COPY_KEY + row); }catch(err){}
    });
    host.parentNode.insertBefore(b, host);
  }

  /* ---------- reading the four rows ----------
     supabase-js retries a failed read for about seven seconds, and the rows used to be read one
     after another: offline, that was half a minute of load screen in front of a copy already on the
     device. load() now starts all of them together, which also makes an ordinary start one round
     trip instead of four, and a device that knows it is offline doesn't ask at all. */
  const rowReads = {};
  function readRow(row){
    if(navigator.onLine === false) return Promise.resolve({ data: null, error: { message: 'offline' } });
    return Promise.resolve(supa.from('app_data').select('data, updated_at').eq('id', row).maybeSingle());
  }
  function prefetchRows(rows){ rows.forEach(row=>{ rowReads[row] = readRow(row); }); }
  // the read load() already started, once; any later call is a fresh one
  function fetchRow(row){
    const started = rowReads[row];
    delete rowReads[row];
    return started || readRow(row);
  }

  function showOfflineBanner(msg){
    const b = el('offlineBanner');
    if(!b) return;
    b.style.display = 'block';
    b.innerHTML = msg;
  }
  function hideOfflineBanner(){
    const b = el('offlineBanner');
    if(b) b.style.display = 'none';
  }

  /* ---------- read-only banner (js/pin.js) ----------
     A guest can still click Add, tick a box, drag a card: the mutation happens in memory, this
     session's `state` changes, the tab re-renders, and then the save is refused. Nothing is
     persisted and nothing of the owner's is harmed — but on screen it looks exactly like it
     worked, right up until the reload that quietly throws it away. That gap is what this banner
     closes, and it's why the read-only rule is enforced at the save layer rather than by trying to
     intercept mutations across twenty-odd files: there is one choke point, so there is one honest
     place to say so.
     Shown for the whole session (guests are read-only for the whole session — the state can't
     change without re-entering a PIN), and it sits with the setup/offline/conflict banners at the
     top of .main so it is on screen on every tab. */
  function showReadOnlyBanner(){
    const b = el('readOnlyBanner');
    if(!b) return;
    b.style.display = 'block';
    b.innerHTML = '<b>Read-only.</b> You’re signed in with the guest PIN, so nothing here is saved — '
      + 'anything you change goes back to normal when the page is reloaded.';
  }
  /* Called from the refused save. The banner is already up, so this only draws the eye back to it
     the first time a guest actually tries to change something — a re-entrant animation rather than
     a second message, because a stack of "couldn't save" toasts for a session that was never going
     to save anything is noise, not information. */
  let readOnlyNoted = false;
  function noteBlockedWrite(){
    if(readOnlyNoted) return;
    readOnlyNoted = true;
    const b = el('readOnlyBanner');
    if(!b || b.style.display === 'none') return;
    b.classList.remove('is-nudge');
    void b.offsetWidth; // restart the animation — re-adding a class it already has replays nothing
    b.classList.add('is-nudge');
  }
  /* The gate resolves on the first microtask for an already-unlocked session and after the PIN
     otherwise, so this is wired once at parse time rather than from a render function — the role
     can't change for the life of the page. */
  (window.p25GateReady || Promise.resolve(null)).then(role=>{ if(role === 'guest') showReadOnlyBanner(); });
  let servedFromMirror = false; // what's on screen came from this device; keep trying for the server's
  // Falls back to the local mirror when a live load fails. Returns true if a cached
  // copy existed and was applied; the generic load-warning banner is shown otherwise.
  function fallbackToLocalCache(){
    const cached = loadLocalCache();
    if(cached && cached.data){
      applyLoadedState(cached.data);
      if(cached.updatedAt !== undefined) lastKnownUpdatedAt = cached.updatedAt;
      loadedOk = true;
      servedFromMirror = true;
      adoptUnsynced(SHARED_ROW_ID, cached);
      liveFromMirror(SHARED_ROW_ID, cached);
      localUnsaved = ownsUnsynced(SHARED_ROW_ID); // edits made on an earlier offline visit
      const when = cached.cachedAt ? new Date(cached.cachedAt).toLocaleString() : 'earlier';
      showOfflineBanner('You’re offline — showing your last synced copy (from ' + escapeHtml(when) + '). '
        + 'Anything you change here is saved on this device and will sync once you’re back online.');
      return true;
    }
    showLoadWarning();
    return false;
  }
  // Send a pending write once connectivity returns. With nothing pending there is nothing to send,
  // and saving anyway would raise a conflict banner over an edit nobody made, so catch up instead.
  window.addEventListener('online', () => {
    if(!loadedOk) return;
    if(localUnsaved) save();
    catchUp(true);
  });

  function showSetupBanner(msg){
    const b = el('setupBanner');
    b.style.display = 'block';
    b.innerHTML = msg || 'This copy of Project 25 isn\u2019t connected to a database yet, so nothing will be saved between visits. Open <code>js/persistence.js</code> and fill in <code>SUPABASE_URL</code> / <code>SUPABASE_ANON_KEY</code> near the top (see the comment above them for the one-time Supabase setup steps).';
  }

  function initSupabaseIfNeeded(){
    if(usingClaudeStorage) return true;
    if(!supabaseConfigured){ showSetupBanner(); return false; }
    if(supa) return true;
    try{
      supa = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
      return true;
    }catch(e){
      console.error('Supabase init failed', e);
      // no library at all is a network problem, not a wrong key: load() falls back to the mirror
      if(window.supabase) showSetupBanner('Could not connect to Supabase. Double-check your URL/key, then reload.');
      return false;
    }
  }

  function applyLoadedState(parsed){
    state.goals = parsed.goals || [];
    state.habits = parsed.habits || [];
    // habit list sort is a saved preference; 'none' is the manual drag order (js/habits.js)
    state.habitSort = parsed.habitSort || { mode:'none', dir:'desc' };
    if(!state.habitSort.mode) state.habitSort.mode = 'none';
    if(!state.habitSort.dir) state.habitSort.dir = 'desc';
    state.countdowns = parsed.countdowns || [];
    state.countdowns.forEach(c=>{ if(c.pinned===undefined) c.pinned=false; if(c.createdAt===undefined) c.createdAt=Date.now(); });
    state.mantras = parsed.mantras || [];
    state.checklists = parsed.checklists || [];
    if(parsed.checklistExp === undefined){
      // upgrading from before exp was tracked separately from item-checked state — seed with
      // whatever's currently checked so the exp bar doesn't jump backward on upgrade
      state.checklistExp = state.checklists.reduce((sum,c)=> sum + (c.items||[]).filter(i=>i.done).length, 0);
    } else {
      state.checklistExp = parsed.checklistExp;
    }
    // null rather than the current level for data saved before the level-up popup existed: the
    // first updateExpUI() of a session marks it silently, so an upgrade can't fire a stale popup
    state.lastLevelSeen = (typeof parsed.lastLevelSeen === 'number') ? parsed.lastLevelSeen : null;
    // this state came out of storage (boot, or a backup restore), so whatever level it works out
    // to gets recorded silently by the next updateExpUI() rather than celebrated
    if(typeof resetLevelSeenPrime === 'function') resetLevelSeenPrime();
    state.finance = parsed.finance || { accounts: [], subscriptions: [], moneyGoals: [], rates: Object.assign({}, DEFAULT_RATES) };
    if(!state.finance.accounts) state.finance.accounts = [];
    if(!state.finance.subscriptions) state.finance.subscriptions = [];
    if(!state.finance.moneyGoals) state.finance.moneyGoals = [];
    if(!state.finance.debts) state.finance.debts = [];
    if(!state.finance.rates) state.finance.rates = Object.assign({}, DEFAULT_RATES);
    if(!state.finance.netWorthHistory) state.finance.netWorthHistory = [];
    CURRENCIES.forEach(c=>{ if(state.finance.rates[c]===undefined) state.finance.rates[c] = DEFAULT_RATES[c]; });
    state.finance.accounts.forEach(a=>{
      if(a.currency===undefined) a.currency = 'USD';
      if(a.imageUrl===undefined) a.imageUrl = '';
      if(a.transactions===undefined) a.transactions = [];
      if(a.open===undefined) a.open = false;
      a.transactions.forEach(t=>{ if(t.category===undefined) t.category = ''; });
    });
    state.finance.subscriptions.forEach(s=>{
      if(s.currency===undefined) s.currency = 'USD';
      if(s.cycle===undefined) s.cycle = 'monthly';
      if(s.nextDate===undefined) s.nextDate = '';
      if(s.imageUrl===undefined) s.imageUrl = '';
    });
    state.finance.moneyGoals.forEach(m=>{
      if(m.currency===undefined) m.currency = 'USD';
      if(m.deadline===undefined) m.deadline = '';
      if(m.open===undefined) m.open = false;
      if(m.contributions===undefined){
        // upgrade from the old single "saved" number into an equivalent first contribution entry
        m.contributions = (m.saved && parseFloat(m.saved)>0) ? [{ id:uid(), amount:parseFloat(m.saved), note:'', createdAt:m.createdAt||Date.now() }] : [];
      }
    });
    state.finance.debts.forEach(d=>{
      if(d.direction===undefined) d.direction = 'lent';
      if(d.currency===undefined) d.currency = 'USD';
      if(d.dueDate===undefined) d.dueDate = '';
      if(d.note===undefined) d.note = '';
      if(d.imageUrl===undefined) d.imageUrl = '';
      if(d.open===undefined) d.open = false;
      if(d.payments===undefined) d.payments = [];
      // accountId/accountTxId link a debt (and each payment) back to the account transaction it
      // created, so deleting the payment can reverse it — blank means "no account was involved"
      if(d.accountId===undefined) d.accountId = '';
      if(d.accountTxId===undefined) d.accountTxId = '';
      d.payments.forEach(p=>{
        if(p.note===undefined) p.note = '';
        if(p.accountId===undefined) p.accountId = '';
        if(p.accountTxId===undefined) p.accountTxId = '';
      });
    });
    state.fitness = parsed.fitness || { currentWeight:'', targetWeight:'', height:'', age:'', sex:'male', activity:'1.55', pace:'0.5', unit:'kg', weightLog:[] };
    if(!state.fitness.unit) state.fitness.unit = 'kg';
    if(!state.fitness.weightLog) state.fitness.weightLog = [];
    if(!state.fitness.progressPhotos) state.fitness.progressPhotos = [];
    // Calories are their own dated log, not a field on the weigh-in: the two are recorded together
    // but belong to different days (you weigh in the morning after you eat), and either can exist
    // without the other. kcalOffset is which day the log row's kcal box attributes to — 1 = the
    // day before the weigh-in, which is the default because that is the pairing being measured.
    if(!state.fitness.calorieLog) state.fitness.calorieLog = [];
    if(state.fitness.kcalOffset !== 0) state.fitness.kcalOffset = 1;
    // The food log (js/food.js). A day with foods on it has its calorieLog row written from them, and
    // that row then carries p/c/f too. foodPresets starts with one preset, seeded only while the key
    // has never existed: an emptied list is [] and stays empty.
    if(!state.fitness.foodLog) state.fitness.foodLog = [];
    if(!state.fitness.foodPresets) state.fitness.foodPresets = [
      { id:'preset-iwcm', name:'Iced white chocolate mocha, no whip', unit:'Starbucks venti, 2% milk', kcal:440, p:14, c:70, f:12 }
    ];
    if(typeof state.fitness.usdaKey !== 'string') state.fitness.usdaKey = '';
    // totals follow the foods, including when a merge question was just answered (js/live.js)
    new Set(state.fitness.foodLog.map(e=>e.date)).forEach(syncFoodDay);
    // Activities are a flat dated array like the two logs, not a field on the day, because a day
    // holds any number of them. They are recorded and displayed only — see the note above
    // calorieReview() for why exercise burn must never be added to the measured maintenance.
    if(!state.fitness.activityLog) state.fitness.activityLog = [];
    // Which of the weigh-in conditions were met that morning — only the ticked keys are stored,
    // so a day carries nothing until you tick something, and adding a fourth condition later
    // correctly leaves old days short of it rather than retroactively calling them controlled.
    if(!state.fitness.measureLog) state.fitness.measureLog = [];
    // the goal physique: one photo, same Drive-metadata-only shape as a progressPhotos entry
    if(state.fitness.dreamPhoto === undefined) state.fitness.dreamPhoto = null;
    // One record per SESSION, filed under the date you woke up on — a sleep crossing midnight
    // belongs to one date or it would be split across two and neither would hold the whole of it.
    // {id,date,bed:'HH:MM',wake:'HH:MM',mins,quality?}. `date` is deliberately not unique: a day can
    // hold more than one session (a nap, then a full night), and `id` is what tells them apart —
    // recordSleepLog() in fitness.js always appends rather than overwriting by date. A row saved
    // before `id` existed is given one here rather than left to collide with the next thing that
    // reads it by identity (the sleep list's delete button).
    if(!state.fitness.sleepLog) state.fitness.sleepLog = [];
    state.fitness.sleepLog.forEach(rec=>{ if(!rec.id) rec.id = uid(); });
    if(!(state.fitness.sleepGoal > 0)) state.fitness.sleepGoal = 8;
    if(typeof state.fitness.sleepBedGoal !== 'string') state.fitness.sleepBedGoal = '';
    // sleepPending was the night-in-progress stamp of the quick-actions sleep toggle, which is
    // gone — nothing can start or end a night any more, so a stamp left over from it would sit in
    // the shared row forever. Cleared on load; it leaves the row with the next ordinary save.
    state.fitness.sleepPending = null;
    // sleepDozeMins was the "minutes to fall asleep" offset the quick-actions sleep toggle
    // subtracted from each night; it went with the toggle. Dropped so it doesn't ride the row.
    delete state.fitness.sleepDozeMins;
    state.valorant = parsed.valorant || { apiKey:'', accounts:[], selectedAccountId:null, sortMode:'manual', wishlist:{} };
    if(!state.valorant.apiKey) state.valorant.apiKey = '';
    if(!state.valorant.accounts) state.valorant.accounts = [];
    if(!state.valorant.sortMode) state.valorant.sortMode = 'manual';
    if(state.valorant.rrAuto===undefined) state.valorant.rrAuto = true; // the RR Tracker checks by itself while open
    state.valorant.accounts.forEach(a=>{
      if(!a.platform) a.platform = 'pc';
      if(!a.history) a.history = [];
      if(a.current===undefined) a.current = null;
      delete a.error; delete a.loading; // of this visit only: valRr in valorant.js
      if(a.group===undefined) a.group = '';
      if(a.lastAgent===undefined) a.lastAgent = '';
    });
    if(state.valorant.selectedAccountId===undefined) state.valorant.selectedAccountId = null;
    // per-Riot-account daily store snapshots, keyed by the label passed to
    // scripts/valorant-login.mjs (e.g. "main", "smurf") — written by scripts/valorant-check-store.mjs,
    // run locally by the app owner (see README.md), never set by this client, just read/displayed
    if(!state.valorant.dailyStores) state.valorant.dailyStores = {};
    if(state.valorant.dailyStore || state.valorant.dailyStoreError){
      // upgrade from the old single-account shape into one entry labeled "default"
      if(!state.valorant.dailyStores.default){
        state.valorant.dailyStores.default = Object.assign({}, state.valorant.dailyStore, { error: state.valorant.dailyStoreError||'' });
      }
    }
    delete state.valorant.dailyStore;
    delete state.valorant.dailyStoreError;
    // per-Riot-account "owned, non-Battle-Pass skins" snapshot, same shape/origin as dailyStores
    // above but written by the "Check Owned Skins" local-helper action (see valorant-lib.mjs's
    // checkAccountOwnedSkins()) instead of the daily store check.
    if(!state.valorant.ownedSkins) state.valorant.ownedSkins = {};
    // scripts/valorant-local-server.mjs connection — the URL is a sensible default so most users
    // never need to touch it; the token is pasted in once from that script's console output
    if(state.valorant.localServerUrl===undefined) state.valorant.localServerUrl = '';
    if(state.valorant.localServerToken===undefined) state.valorant.localServerToken = '';
    // which account's store the Valorant tab shows — '' means "all accounts" (stacked)
    if(state.valorant.selectedStoreLabel===undefined) state.valorant.selectedStoreLabel = '';
    // which pane the Shop Tracker shows — 'store' (both shops: daily VP offers plus the weekly
    // Kingdom Credit accessories, stacked) or 'owned' (the owned-skins browser). Anything else
    // falls back to 'store', which also migrates the old 'skins'/'accessories' values this used to
    // hold back when the toggle picked between the two shops instead.
    if(state.valorant.storeMode!=='owned') state.valorant.storeMode = 'store';
    // VP purchase calculator (Settings -> Valorant Points Prices, used by the store's item
    // preview). The tiers are Riot's and are the same everywhere; the *prices* are per region and
    // per currency, so they're typed in rather than shipped — price 0 means "not sold here / not
    // filled in yet" and that tier is simply left out of a cost comparison.
    if(!state.valorant.vp || typeof state.valorant.vp !== 'object') state.valorant.vp = {};
    if(typeof state.valorant.vp.currency !== 'string') state.valorant.vp.currency = '';
    if(!Array.isArray(state.valorant.vp.packages) || !state.valorant.vp.packages.length){
      state.valorant.vp.packages = [475,1000,2050,3650,5350,11000].map(vp=>({ vp, price:0 }));
    }
    // third-party sellers (a discounted top-up shop): free-form {id,name,vp,price} rows weighed
    // against the official tiers, and `useOffers` is the switch that takes them back out
    // real VP prices harvested from past store checks, keyed by lowercased skin name — the only
    // exact price source the app has (no API publishes prices) and the only one that works for
    // melee, whose content tier carries no price information at all
    if(!state.valorant.skinPrices || typeof state.valorant.skinPrices !== 'object') state.valorant.skinPrices = {};
    if(!Array.isArray(state.valorant.vp.offers)) state.valorant.vp.offers = [];
    if(typeof state.valorant.vp.useOffers !== 'boolean') state.valorant.vp.useOffers = true;
    // Live Match panel — PREFERENCES ONLY. The lobby itself is deliberately ephemeral: it's held
    // in scripts/valorant-local-server.mjs's memory and is never written to Supabase. It describes
    // a game state that's wrong within minutes and it's full of other people's puuids, so there is
    // no RPC and nothing to restore. Don't add a write path for it (see README.md, "Live Match").
    if(!state.valorant.live || typeof state.valorant.live !== 'object') state.valorant.live = {};
    if(state.valorant.live.enabled===undefined) state.valorant.live.enabled = true;
    // '' means "follow the store account switcher / the only saved session"
    if(state.valorant.live.label===undefined) state.valorant.live.label = '';
    if(state.valorant.live.regionOverride===undefined) state.valorant.live.regionOverride = '';
    if(!(state.valorant.live.historyDepth >= 5 && state.valorant.live.historyDepth <= 20)) state.valorant.live.historyDepth = 10;
    if(state.valorant.live.showEnemyStats===undefined) state.valorant.live.showEnemyStats = true;
    if(state.valorant.live.showIncognito===undefined) state.valorant.live.showIncognito = false;
    /* Deathmatch history — { tracked:[RR Tracker account id], games:{ [account id]: [compact
       per-game summary] } }, newest first, capped at VAL_DM_CAP in valorant.js. Summaries only:
       full leaderboards are a per-device localStorage cache. See README.md, "Deathmatch history".
       The first build (Nov 2026) read games through the local helper and kept them in
       `dmHistory`, keyed by the helper's account label ("Name#Tag (note)"); those are moved onto
       the RR Tracker account with the matching Riot ID, which also seeds `tracked`, so nothing
       already read has to be fetched again. */
    {
      const v = state.valorant;
      if(!v.dm || typeof v.dm !== 'object') v.dm = {};
      if(!Array.isArray(v.dm.tracked)) v.dm.tracked = [];
      if(!v.dm.games || typeof v.dm.games !== 'object' || Array.isArray(v.dm.games)) v.dm.games = {};
      const accounts = Array.isArray(v.accounts) ? v.accounts : [];
      if(v.dmHistory && typeof v.dmHistory === 'object'){
        Object.keys(v.dmHistory).forEach(label=>{
          const list = v.dmHistory[label];
          const acc = accounts.find(a=> a && a.name && label.toLowerCase().startsWith((a.name+'#'+a.tag).toLowerCase()));
          if(!acc || !Array.isArray(list)) return;
          const have = Array.isArray(v.dm.games[acc.id]) ? v.dm.games[acc.id] : [];
          list.forEach(x=>{ if(x && x.id && !have.some(h=> h.id === x.id)) have.push(x); });
          have.sort((p,q)=> (q.t||0) - (p.t||0));
          v.dm.games[acc.id] = have;
          if(!v.dm.tracked.includes(acc.id)) v.dm.tracked.push(acc.id);
        });
        delete v.dmHistory;
      }
      // an account removed from the RR Tracker takes its deathmatches with it
      const ids = new Set(accounts.map(a=> a && a.id));
      v.dm.tracked = v.dm.tracked.filter(id=> ids.has(id));
      Object.keys(v.dm.games).forEach(id=>{
        const list = v.dm.games[id];
        if(!ids.has(id) || !Array.isArray(list)) { delete v.dm.games[id]; return; }
        v.dm.games[id] = list.filter(x=> x && typeof x.id === 'string');
      });
    }
    /* VOD review — a per-mistake tally, kept as { id, name, days:{'YYYY-MM-DD':n} }. The daily
       buckets are what let the panel's range toggle answer "today" and "last 7 days" without
       storing one record per button press; VOD_DAY_CAP in valorant.js trims the oldest keys so a
       mistake tracked for years can't grow without bound inside the shared blob. */
    if(!state.valorant.vod || typeof state.valorant.vod !== 'object') state.valorant.vod = {};
    if(!Array.isArray(state.valorant.vod.mistakes)) state.valorant.vod.mistakes = [];
    if(!['today','7','all'].includes(state.valorant.vod.range)) state.valorant.vod.range = 'all';
    state.valorant.vod.mistakes.forEach(m=>{
      if(!m.id) m.id = uid();
      if(typeof m.name !== 'string') m.name = '';
      if(!m.days || typeof m.days !== 'object') m.days = {};
    });
    state.valorant.vod.mistakes = state.valorant.vod.mistakes.filter(m=> m.name.trim());
    // gun/skin names the user wants a heads-up about when they rotate into the daily store —
    // one list per tracked account label, so a skin wishlisted on one account doesn't tick for
    // another; matched against that same label's dailyStores items in valWishlistMatchesForItem()
    // (see valorant.js). Upgrades the old flat-array shape (one shared list for every account) by
    // copying it into each currently known daily-store label, so nothing already saved is lost.
    if(Array.isArray(state.valorant.wishlist)){
      const legacy = state.valorant.wishlist;
      state.valorant.wishlist = {};
      Object.keys(state.valorant.dailyStores).forEach(label=>{
        state.valorant.wishlist[label] = legacy.map(w=>Object.assign({}, w, { id: uid() }));
      });
    }
    if(!state.valorant.wishlist || typeof state.valorant.wishlist !== 'object') state.valorant.wishlist = {};
    Object.keys(state.valorant.wishlist).forEach(label=>{
      (state.valorant.wishlist[label]||[]).forEach(w=>{
        if(w.imageUrl===undefined) w.imageUrl = '';
        if(w.skinUuid===undefined) w.skinUuid = '';
      });
    });
    // which game the Games tab is showing (Valorant | TFT). Persisted, unlike the Time and Finance
    // sub-navs, which reset to their first pane on entry — those are two views of one concern,
    // this is two different games. See showGameSubTab() in js/tft.js.
    state.games = parsed.games || {};
    if(state.games.active !== 'tft') state.games.active = 'valorant';

    /* Teamfight Tactics — manual entry only (no Riot API; the HenrikDev key is Valorant-only).
       One flat log where every record is a rank checkpoint that may also carry a placement, so the
       chart, the LP-per-game average and the placement stats all fall out of one array. LP deltas
       are DERIVED from consecutive entries and never stored, so an edited record can't leave a
       stale delta behind. Records with an unknown tier key aren't dropped here — tftSortedEntries()
       filters them, which also covers anything hand-edited after load. */
    state.tft = parsed.tft || { entries: [], target: null };
    if(!Array.isArray(state.tft.entries)) state.tft.entries = [];
    state.tft.entries.forEach(e=>{
      if(!e.id) e.id = uid();
      if(!e.date) e.date = localDateStr(new Date());
      // createdAt is what orders several games played on the same day — without it the chart and
      // the LP deltas can disagree about which game came first
      if(typeof e.createdAt !== 'number') e.createdAt = parseLocalDateStr(e.date).getTime();
      if(typeof e.division !== 'number') e.division = 4;
      if(typeof e.lp !== 'number') e.lp = 0;
      // null = a plain rank check (starting rank, decay, soft reset) rather than a game played
      if(e.placement === undefined) e.placement = null;
      // '' = typed in by hand, 'metatft' = pulled by tftSync(). srcKey is that source's own id for
      // the record (MetaTFT's rating-change timestamp) and is what makes re-syncing idempotent —
      // anything already carrying a known srcKey is skipped rather than re-added. Hand-typed rows
      // have no srcKey, so a sync can never overwrite or duplicate one.
      if(e.src === undefined) e.src = '';
      if(e.srcKey === undefined) e.srcKey = '';
      // which MetaTFT account the row was imported from (tftAccountKey() in js/tft.js). '' is a row
      // imported before the stamp existed — tftMergeSynced() reads that as another account's and
      // re-imports it, since the current account's rows come back out of the same fetch anyway.
      if(e.acct === undefined) e.acct = '';
    });
    if(!state.tft.target || typeof state.tft.target !== 'object') state.tft.target = {};
    // '' tier means no target set. For Master/Grandmaster/Challenger, `lp` is the current ladder
    // CUTOFF LP — the app can't know it, so it asks. startValue is the rank power at the moment the
    // target was last changed, so the progress bar measures the climb actually signed up for
    // instead of everything since Iron IV.
    if(typeof state.tft.target.tier !== 'string') state.tft.target.tier = '';
    if(typeof state.tft.target.division !== 'number') state.tft.target.division = 4;
    if(typeof state.tft.target.lp !== 'number') state.tft.target.lp = 0;
    if(typeof state.tft.target.date !== 'string') state.tft.target.date = '';
    if(state.tft.target.startValue === undefined) state.tft.target.startValue = null;
    if(state.tft.target.setAt === undefined) state.tft.target.setAt = null;
    /* The set/season the climb is racing. Rank resets when a set ends, so that date — not an
       arbitrary one — is the deadline the pace line measures against. `set` is detected from synced
       records (tft_set_name); `endDate` is typed by hand because Riot announces it in patch notes
       and no API publishes it. Migrates the old per-target `date` field, which held the same idea
       before it was hoisted out of the target. */
    if(!state.tft.season || typeof state.tft.season !== 'object') state.tft.season = {};
    if(typeof state.tft.season.set !== 'string') state.tft.season.set = '';
    if(typeof state.tft.season.endDate !== 'string') state.tft.season.endDate = '';
    if(!state.tft.season.endDate && state.tft.target.date) state.tft.season.endDate = state.tft.target.date;

    /* MetaTFT auto-sync settings. Their public API sends permissive CORS (it reflects the Origin
       header), so unlike the Valorant tooling this needs no local helper and no Edge Function —
       the browser calls it directly. `cutoffs` caches the last promotion_thresholds read so an
       apex target can show the live Grandmaster/Challenger LP cutoff instead of asking for it.
       Note the region here is the *platform* code (sg2, na1, euw1 …), not the routing region
       MetaTFT shows in its own profile URLs — /player/sea/… is indexed under sg2. */
    if(!state.tft.sync || typeof state.tft.sync !== 'object') state.tft.sync = {};
    if(typeof state.tft.sync.region !== 'string' || !state.tft.sync.region) state.tft.sync.region = 'sg2';
    if(typeof state.tft.sync.riotId !== 'string') state.tft.sync.riotId = '';
    if(state.tft.sync.auto === undefined) state.tft.sync.auto = true;
    if(state.tft.sync.lastSyncedAt === undefined) state.tft.sync.lastSyncedAt = null;
    if(typeof state.tft.sync.lastError !== 'string') state.tft.sync.lastError = '';
    if(state.tft.sync.cutoffs === undefined) state.tft.sync.cutoffs = null;

    /* Live lobby PREFERENCES only. The roster itself never lands in state — it is other people's
       accounts, it is wrong within minutes, and this panel polls every few seconds while it is
       open, so a persisted copy would re-upload the whole shared row continuously. Same ruling,
       for the same reason, as state.valorant.live. See the LIVE LOBBY section in js/tft.js. */
    if(!state.tft.lobby || typeof state.tft.lobby !== 'object') state.tft.lobby = {};
    if(typeof state.tft.lobby.enabled !== 'boolean') state.tft.lobby.enabled = true;

    state.clock = parsed.clock || { fasting: { enabled:false, eatingStart:'12:00', eatingEnd:'20:00' }, blocks: [] };
    if(!state.clock.fasting) state.clock.fasting = { enabled:false, eatingStart:'12:00', eatingEnd:'20:00' };
    if(state.clock.fasting.enabled===undefined) state.clock.fasting.enabled = false;
    if(!state.clock.fasting.eatingStart) state.clock.fasting.eatingStart = '12:00';
    if(!state.clock.fasting.eatingEnd) state.clock.fasting.eatingEnd = '20:00';
    if(!Array.isArray(state.clock.blocks)) state.clock.blocks = [];
    state.clock.blocks.forEach(b=>{ if(b.color===undefined) b.color = ''; if(b.emoji===undefined) b.emoji = ''; });

    // Google Calendar — preferences only; the events themselves are memory-only and deliberately
    // never persisted (see js/calendar.js's header for why).
    state.calendar = parsed.calendar || {};
    if(!Array.isArray(state.calendar.calendarIds)) state.calendar.calendarIds = [];
    if(!state.calendar.lookaheadDays) state.calendar.lookaheadDays = 14;
    if(!state.calendar.bubbleDays) state.calendar.bubbleDays = 7;
    if(!state.calendar.bubbleCount) state.calendar.bubbleCount = 1;
    if(state.calendar.bubbleCountdowns === undefined) state.calendar.bubbleCountdowns = true;
    // bubbleMinutes was the old hour-ahead lead time, replaced by the day horizon above.
    // Dropped rather than left to ride along, since the shared blob is re-uploaded whole.
    delete state.calendar.bubbleMinutes;
    if(state.calendar.bubbleEnabled === undefined) state.calendar.bubbleEnabled = true;
    if(state.calendar.bubbleSound === undefined) state.calendar.bubbleSound = true;
    // `dismissed` held bubbles waved off until their event started; ✕ is session-only now and
    // records nothing, so the key is swept rather than left riding in the blob forever.
    delete state.calendar.dismissed;

    state.wishlist = parsed.wishlist || [];
    state.wishlist.forEach(w=>{
      if(w.imageUrl===undefined) w.imageUrl = '';
      if(w.createdAt===undefined) w.createdAt = Date.now();
      if(w.contributions===undefined){
        // upgrade from the old flat "saved" number into an equivalent first contribution entry —
        // same pattern as finance.moneyGoals' saved->contributions migration above
        w.contributions = (w.saved && parseFloat(w.saved)>0) ? [{ id:uid(), amount:parseFloat(w.saved), createdAt:w.createdAt||Date.now() }] : [];
      }
      delete w.saved;
      if(w.favorite===undefined) w.favorite = false;
      if(w.bought===undefined) w.bought = false;
    });

    // NOTE: state.jobs is deliberately NOT hydrated here — Jobs has its own dedicated storage
    // resource (a separate app_data row / window.storage key) so editing an unrelated tab doesn't
    // re-upload every job application and vice versa. Its hydration + field defaults live in
    // applyLoadedJobsState() in js/jobs.js. state.jobSiteAccounts below deliberately STAYS here:
    // it's a small bounded list, not a growth driver, and is not part of that split.
    state.jobSiteAccounts = parsed.jobSiteAccounts || [];
    state.jobSiteAccounts.forEach(a=>{
      if(a.loginUrl===undefined) a.loginUrl = '';
      if(a.username===undefined) a.username = '';
      if(a.password===undefined) a.password = '';
      if(a.imageUrl===undefined) a.imageUrl = '';
    });
    // Jobs subcategory pill colors — see the note in core.js for why this one isn't in the jobs row.
    state.jobCategoryColors = (parsed.jobCategoryColors && typeof parsed.jobCategoryColors === 'object')
      ? parsed.jobCategoryColors : {};

    state.profile = parsed.profile || {name:'',age:'',netWorth:'',netWorthCurrency:'USD'};
    if(!state.profile.netWorthCurrency) state.profile.netWorthCurrency = 'USD';
    // avatarImage/avatarGeneratedAt/race/skinTone/hairColor/hairStyle/eyeColor/clothing/background:
    // dropped along with the AI avatar + About Me feature (used to embed a large base64 image
    // straight into this shared row, re-transferred on every load/save). Deleting rather than just
    // not-setting purges these from any row saved before this change — the first save() after
    // upgrading writes state.profile back out without the fields at all.
    delete state.profile.avatarImage;
    delete state.profile.avatarGeneratedAt;
    ['race','skinTone','hairColor','hairStyle','eyeColor','clothing','background'].forEach(k=> delete state.profile[k]);
    // Motivation -> Self and its avatar were removed in Dec 2026. Nothing reads this key any more;
    // it is carried through untouched because it holds the only links to the artwork uploaded for
    // it, and a save replaces the whole row, so dropping it here would delete them for good.
    if(parsed.self) state.self = parsed.self;
    state.focus = parsed.focus || null;
    state.playSession = parsed.playSession || null;
    state.sessionMusic = parsed.sessionMusic || { url:'', enabled:true, volume:35, shuffle:true, mode:'embed', playlists:[] };
    if(typeof state.sessionMusic.volume !== 'number') state.sessionMusic.volume = 35;
    if(!Array.isArray(state.sessionMusic.playlists)) state.sessionMusic.playlists = [];
    // anything saved before the external mode existed was the embed player, so that's the default
    if(state.sessionMusic.mode !== 'external') state.sessionMusic.mode = 'embed';
    state.theme = parsed.theme || (parsed.darkMode ? 'dark' : 'light');
    // navbar appearance — saved by the Settings tab, applied by
    // applyTabOrder()/applyTabIcons()/applyTabVisibility()
    state.tabOrder = Array.isArray(parsed.tabOrder) ? parsed.tabOrder : [];
    state.hideTabIcons = !!parsed.hideTabIcons;
    state.barTabs = Array.isArray(parsed.barTabs) ? parsed.barTabs.filter(k=> typeof k === 'string') : [];
    /* Sub-tab strip order (js/subtaborder.js). Only the shape is checked here — arrays of strings
       under string keys. Which keys a strip actually has is the DOM's to say, and
       subtabOrderFor() repairs each list against it on read (unknown keys dropped, missing ones
       slotted back at their default position) rather than this rejecting a list wholesale. */
    state.subtabOrder = {};
    if(parsed.subtabOrder && typeof parsed.subtabOrder === 'object' && !Array.isArray(parsed.subtabOrder)){
      Object.keys(parsed.subtabOrder).forEach(k=>{
        const list = parsed.subtabOrder[k];
        if(Array.isArray(list)) state.subtabOrder[k] = list.filter(x=> typeof x === 'string');
      });
    }
    /* How far back the Net Worth / Fitness ▲▼ arrows compare (Settings -> Trend Comparison).
       '0' means "against the previous reading, whenever it was", which is how they always behaved;
       '7'/'30'/'90'/'365' are rolling day counts and 'week'/'month' are calendar anchors, so this
       is a string rather than a number. trendWindowDays is the field's first name, read here so a
       save made under it doesn't silently reset the setting. */
    state.trendWindow = parsed.trendWindow != null
      ? String(parsed.trendWindow)
      : String(Number(parsed.trendWindowDays) || 0);
    // 'settings' is filtered out on the way in as well as on the way out — a saved order from a
    // build that let it through must not be able to lock the Settings tab away
    state.hiddenTabs = (Array.isArray(parsed.hiddenTabs) ? parsed.hiddenTabs : []).filter(k=>k!=='settings');
    /* The Valorant tab became Games (Valorant + TFT). Rewrite the old key in both lists rather than
       leaning on applyTabOrder()'s "unknown keys fall to the end" rule: without this a saved order
       would silently demote Games to the bottom of the sidebar, and someone who had *hidden* the
       Valorant tab would find it back. Dedupe in case a save already carries both keys. */
    state.tabOrder = state.tabOrder.map(k=> k==='valorant' ? 'games' : k).filter((k,i,a)=>a.indexOf(k)===i);
    state.hiddenTabs = state.hiddenTabs.map(k=> k==='valorant' ? 'games' : k).filter((k,i,a)=>a.indexOf(k)===i);
    /* Per-tab navbar overrides (name / icon / icon colour), applied by applyTabLooks(). Sparse by
       design — see core.js. Kept as plain objects rather than defaulted per tab so a tab that has
       never been customised carries nothing at all in the saved blob. */
    const plainObj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
    state.tabNames = plainObj(parsed.tabNames);
    state.tabIcons = plainObj(parsed.tabIcons);
    state.tabIconColors = plainObj(parsed.tabIconColors);
    // same valorant -> games rewrite as the two lists above: these are keyed by tab key too, so a
    // rename or a custom icon saved against the old key would otherwise be silently orphaned
    [state.tabNames, state.tabIcons, state.tabIconColors].forEach(map=>{
      if(map.valorant !== undefined && map.games === undefined) map.games = map.valorant;
      delete map.valorant;
    });
    state.mosaicColors = parsed.mosaicColors || { filled:'', today:'', empty:'', perfect:'', perfectGlow:true, perfectStyle:'color', perfectEmoji:'⭐' };
    ['filled','today','empty','perfect'].forEach(k=>{ if(state.mosaicColors[k]===undefined) state.mosaicColors[k] = ''; });
    if(state.mosaicColors.perfectGlow === undefined) state.mosaicColors.perfectGlow = true;
    if(state.mosaicColors.perfectStyle === undefined) state.mosaicColors.perfectStyle = 'color';
    if(state.mosaicColors.perfectEmoji === undefined) state.mosaicColors.perfectEmoji = '⭐';
    // anything saved before the Numbers style existed was the fill dot
    if(state.mosaicColors.dayStyle !== 'number') state.mosaicColors.dayStyle = 'fill';
    state.dailyActivity = parsed.dailyActivity || {};
    state.dayPictures = Array.isArray(parsed.dayPictures) ? parsed.dayPictures.filter(p=> p && p.id && p.url && p.from) : [];
    /* Engagement features (README, "Staying power"). xpFrom is stamped the first time this build
       opens the data, so years of old weigh-ins don't all pay out XP at once. */
    {
      const obj = v => (v && typeof v === 'object' && !Array.isArray(v)) ? v : {};
      const list = v => Array.isArray(v) ? v.filter(x=> x && x.id) : [];
      const isDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v);
      state.xpFrom = isDay(parsed.xpFrom) ? parsed.xpFrom : localDateStr(new Date());
      state.playTimes = list(parsed.playTimes);
      state.quests = parsed.quests && isDay(parsed.quests.day) && Array.isArray(parsed.quests.picks) ? parsed.quests : null;
      state.questDays = obj(parsed.questDays);
      state.trophiesSeen = obj(parsed.trophiesSeen);
      state.cosmetics = Object.assign({ accent:'', chime:'', confetti:'' }, obj(parsed.cosmetics));
      state.photoCards = list(parsed.photoCards);
      state.focusLog = list(parsed.focusLog);
      state.firstMove = parsed.firstMove && isDay(parsed.firstMove.day) ? parsed.firstMove : null;
      state.useLog = obj(parsed.useLog);
      state.recapSeen = isDay(parsed.recapSeen) ? parsed.recapSeen : '';
      // the levels got cheaper once; say so once, to someone who already had XP
      levelCurveNote = parsed.levelCurve !== 2 && (parsed.checklistExp||0) > 0;
      state.levelCurve = 2;
    }
    state.habitDayTasks = parsed.habitDayTasks || {};
    state.protectedDays = parsed.protectedDays || [];
    state.protectedDays.forEach(p=>{
      if(p.type === undefined) p.type = 'event';
      if(p.label === undefined) p.label = '';
      if(p.endDate === undefined) p.endDate = p.startDate;
    });
    state.protectedDayColor = parsed.protectedDayColor || '';
    /* Access log (Settings → Data, js/access.js). Both switches default to ON for saved data that
       predates the feature: the log is what makes an unauthenticated shared row auditable, so the
       useful default is the one that has something to show. `!== false` rather than a truthiness
       test, so an explicit off survives a reload. */
    state.access = parsed.access || { enabled:true, geo:true, log:[] };
    if(!Array.isArray(state.access.log)) state.access.log = [];
    state.access.enabled = state.access.enabled !== false;
    state.access.geo = state.access.geo !== false;
    /* Board of Advisers (js/board.js). The seed is keyed off the whole `board` object being
       ABSENT, never off advisers being empty — firing every adviser is a thing you're allowed to
       do, and re-seeding the five defaults on the next reload would silently undo it. */
    state.board = parsed.board || defaultBoardState();
    if(!Array.isArray(state.board.advisers)) state.board.advisers = [];
    state.board.advisers.forEach(a=>{
      if(a.id===undefined) a.id = uid();
      if(a.presetKey===undefined) a.presetKey = '';   // '' = hand-written, never offered in the hire sheet
      if(a.emoji===undefined) a.emoji = '💬';
      if(a.name===undefined) a.name = 'Adviser';
      if(a.lens===undefined) a.lens = '';
      if(a.color===undefined) a.color = '';
      if(a.hired===undefined) a.hired = true;
      if(a.createdAt===undefined) a.createdAt = Date.now();
    });
    // trimmed on the way IN as well as on save: a blob written by an older/looser build, or one
    // hand-edited in a backup, shouldn't be able to reintroduce an unbounded history
    state.board.sessions = (Array.isArray(state.board.sessions) ? state.board.sessions : []).slice(0, BOARD_SESSION_CAP);
    state.board.sessions.forEach(s=>{
      if(s.id===undefined) s.id = uid();
      if(s.createdAt===undefined) s.createdAt = Date.now();
      if(s.question===undefined) s.question = '';
      if(!Array.isArray(s.adviserIds)) s.adviserIds = [];
      if(!Array.isArray(s.attach)) s.attach = [];
      if(s.prompt===undefined) s.prompt = '';
      if(s.response===undefined) s.response = '';
    });
    if(!state.board.prefs || typeof state.board.prefs !== 'object') state.board.prefs = {};
    if(!state.board.prefs.attach || typeof state.board.prefs.attach !== 'object') state.board.prefs.attach = {};
    // an empty rules string means "never set" rather than "deliberately blank" — a board with no
    // output contract produces a wall of prose, so fall back to the default rather than honour it
    if(!state.board.prefs.rules) state.board.prefs.rules = BOARD_DEFAULT_RULES;
    if(!state.board.prefs.tool) state.board.prefs.tool = 'chatgpt';
    // NOTE: state.notes is deliberately NOT hydrated here — like Jobs, the Notes outliner has its
    // own dedicated storage resource. It's the app's other unbounded-growth key (free-text bodies,
    // and every keystroke debounce-saves), so keeping it in this blob would re-upload the whole
    // outline on every unrelated edit AND re-upload every other tab's data on every keystroke.
    // Its hydration + field defaults live in applyLoadedNotesState() in js/notes.js.
    {
      const m = parsed.motivation || {};
      const pin = (typeof m.pin === 'string') ? m.pin : '';
      const pinnedCategoryId = (typeof m.pinnedCategoryId === 'string') ? m.pinnedCategoryId : '';
      // Display order of the collections (the swipe/click-the-name cycle) — one of the ids in
      // MOTIVATION_ORDERS in js/motivation.js; anything unknown falls back to 'added'.
      // speakMantra = read each new mantra aloud (Web Speech API); see speakMantra() there.
      const catOrder = (typeof m.catOrder === 'string') ? m.catOrder : 'added';
      const speakMantra = m.speakMantra === true; // name kept local — the global speakMantra() is the reader in motivation.js
      // Saved video links (the tab's Videos sub-tab — YouTube / Instagram Reels / TikTok). Read
      // once up here because the three branches below each build state.motivation from named
      // locals: a key missing from any ONE of them is silently dropped on load for that shape.
      const videos = Array.isArray(m.videos) ? m.videos : [];
      if(Array.isArray(m.categories)){
        state.motivation = { categories: m.categories, videos, pin, pinnedCategoryId, catOrder, speakMantra };
      } else if(Array.isArray(m.images) && m.images.length){
        // upgrade from the old flat single-slideshow shape into one "General" category
        state.motivation = { categories: [ { id: uid(), name: 'General', images: m.images } ], videos, pin, pinnedCategoryId, catOrder, speakMantra };
      } else {
        state.motivation = { categories: [], videos, pin, pinnedCategoryId, catOrder, speakMantra };
      }
      if(!state.motivation.categories.some(c=>c.id===state.motivation.pinnedCategoryId)) state.motivation.pinnedCategoryId = '';
      state.motivation.categories.forEach(c=>{
        if(c.id===undefined) c.id = uid();
        if(c.name===undefined) c.name = '';
        if(!Array.isArray(c.images)) c.images = [];
        if(typeof c.pin !== 'string') c.pin = '';
        // source '' = an ordinary hand-uploaded category; 'pinterest' = auto-filled daily from
        // that profile's public pins (see syncPinterestCategory in js/motivation.js).
        // lastSync is a localDateStr() day key — it's what makes the refresh once-per-day.
        if(typeof c.source !== 'string') c.source = '';
        if(typeof c.pinterestUser !== 'string') c.pinterestUser = '';
        if(typeof c.lastSync !== 'string') c.lastSync = '';
        // Board slugs discovered on previous syncs, and the ids of the pins already shown. Both are
        // Pinterest-only bookkeeping: boardSlugs is what makes the pool reach past the boards you
        // pinned to lately, seenIds is what stops a day's pick repeating one the collection has
        // already shown. Filtered to strings and capped here as well as in motivation.js, since a
        // hand-edited or half-written record is what would otherwise put a non-string into a URL
        // path or grow the shared blob without bound.
        c.boardSlugs = (Array.isArray(c.boardSlugs) ? c.boardSlugs.filter(s=>typeof s === 'string') : []).slice(0, 30);
        c.seenIds = (Array.isArray(c.seenIds) ? c.seenIds.filter(s=>typeof s === 'string') : []).slice(-600);
        // Creator ids harvested from the pins on those boards — the people you save FROM, which is
        // the pool "Discover" draws pins you've never saved out of. Digits-only is re-checked
        // server-side before any of them is interpolated into a URL; the filter here is only about
        // keeping junk out of the shared blob.
        c.creatorIds = (Array.isArray(c.creatorIds) ? c.creatorIds.filter(s=>typeof s === 'string') : []).slice(0, 400);
        // Discover defaults ON, so it is stored as "not false" rather than "=== true": a Pinterest
        // collection that predates this key should start showing new pins without being switched
        // on, since a daily refresh of pins you already saved is the thing that wasn't wanted.
        c.discover = c.discover !== false;
        // The keyword filter: words the collection should show, and words it should never show.
        // Free text, so they are trimmed and capped here as well as re-validated server-side —
        // they ride the shared blob, and they are matched against every pin in the day's pool.
        const terms = (v)=> (Array.isArray(v) ? v : [])
          .filter(x=>typeof x === 'string').map(x=>x.trim().slice(0,40)).filter(Boolean).slice(0,20);
        c.keywords = terms(c.keywords);
        c.excludeWords = terms(c.excludeWords);
        c.hitCreators = (Array.isArray(c.hitCreators) ? c.hitCreators.filter(s=>typeof s === 'string') : []).slice(0, 400);
      });
      // A saved video link. `videoId` is the regex-validated id/shortcode parsed out of `url` by
      // parseMotivationVideoUrl() in js/motivation.js, and it is the ONLY thing the embed src is
      // built from — so a bad record here can't become a bad iframe. `vertical` picks the 9:16
      // player (Shorts / Reels / TikTok) over the 16:9 one.
      state.motivation.videos = state.motivation.videos.filter(v => v && typeof v === 'object');
      state.motivation.videos.forEach(v=>{
        if(v.id===undefined) v.id = uid();
        if(typeof v.platform !== 'string') v.platform = '';
        if(typeof v.videoId !== 'string') v.videoId = '';
        if(typeof v.url !== 'string') v.url = '';
        if(typeof v.title !== 'string') v.title = '';
        if(typeof v.note !== 'string') v.note = '';
        v.fav = v.fav === true;
        v.vertical = v.vertical === true;
        if(typeof v.createdAt !== 'number') v.createdAt = 0;
      });
    }
  }

  // Saves must run strictly one at a time: doSave() reads lastKnownUpdatedAt at the start and
  // only updates it at the end, so two overlapping calls (e.g. two clicks in quick succession,
  // or a debounced save landing mid-flight) would both read the same stale value — the second
  // to finish would then fail its own conditional update and falsely report a conflict with
  // "another device", when really it only raced itself. Chaining every call onto savePromise
  // guarantees each save sees the previous one's result before it starts.
  let levelCurveNote = false; // this visit only: the level strip says once that levels cost less now
  let savePromise = Promise.resolve();
  let savesQueued = 0;
  function save(force){
    rollDayOver(); // before anything below is filed under today's date
    recomputeDailyActivity();
    if(typeof recordHabitDayTasks === 'function') recordHabitDayTasks();
    if(typeof recordQuestDay === 'function') recordQuestDay();
    if(typeof stampUseLog === 'function') stampUseLog();
    if(typeof rewardCheckSoon === 'function') rewardCheckSoon();
    snapshotNetWorth();
    // Behind a save that is still being sent, doSave() can't mirror this edit until that one ends,
    // and the page may be closed first. An idle queue gets there within this tick on its own.
    if(savesQueued && loadedOk && appCanWrite()){
      localUnsaved = true;
      mirrorUnsynced(SHARED_ROW_ID, OFFLINE_CACHE_KEY, JSON.parse(liveOutgoing(SHARED_ROW_ID).text), lastKnownUpdatedAt);
    }
    savesQueued++;
    savePromise = savePromise.then(()=> doSave(force)).finally(()=>{ savesQueued--; });
    return savePromise;
  }
  /* Everything the shared row holds. Jobs, Notes and the scratch page each live in their own storage
     resource (see saveJobs() in js/jobs.js, saveNotes() in js/notes.js and saveScratch() in
     js/scratch.js), so none of the three may be part of it. Rest-destructuring rather than a
     hand-maintained key list is deliberate: every OTHER top-level key of state carries forward
     automatically, including any added later, with nothing to remember to update here. A write
     REPLACES the whole jsonb column (it isn't a merge), so anything accidentally omitted from this
     object is destroyed on the next save of any tab — jobSiteAccounts in particular looks
     Jobs-adjacent but must stay included. */
  function sharedDoc(){
    const { jobs, notes, scratch, ...mainState } = state;
    return mainState;
  }
  // force=true skips the conflict check and overwrites unconditionally — only used when the user
  // explicitly chooses to (the conflict banner's "keep my changes" button, or restoring a backup).
  async function doSave(force){
    /* READ-ONLY SESSION (js/pin.js). The first line of the app's whole write surface: this
       function is what every mutation in every tab eventually reaches, so refusing here is what
       makes "a guest can't change data" true rather than merely unlikely — no key list to keep in
       sync, no per-tab guard to forget on the next feature.
       Note it returns BEFORE cacheStateLocally() too, and that isn't tidiness: the local mirror is
       read back by fallbackToLocalCache() on a later load, so writing it would make a guest's edits
       reappear on their own device and quietly contradict everything the banner just told them.
       `force` deliberately does NOT get past this — the flag means "the user chose to overwrite a
       conflict", never "the rules are off". */
    if(!appCanWrite()){ noteBlockedWrite(); return; }
    if(!loadedOk) return; // never overwrite remote data before we've confirmed what it actually contains
    localUnsaved = true;
    try{
      if(usingClaudeStorage){
        const rev = mirrorUnsynced(SHARED_ROW_ID, OFFLINE_CACHE_KEY, state, null);
        await setWithRetry('app-data', JSON.stringify(sharedDoc()));
        localUnsaved = false; confirmSynced(SHARED_ROW_ID, rev); hideOfflineBanner(); return;
      }
      // mirrors to this device first, so the edit survives even if the send fails; merges with
      // whatever someone else saved in between (js/live.js)
      const res = await liveSave(SHARED_ROW_ID, force);
      if(!supa) return;
      if(res.conflict){ showConflictBanner(); return; } // nothing to merge from
      localUnsaved = ownsUnsynced(SHARED_ROW_ID); // still true if another edit queued up meanwhile
      hideConflictBanner();
      hideOfflineBanner();
    }catch(e){
      console.error('save failed', e);
      showOfflineBanner('Couldn’t reach the server to save your latest change — it’s saved on this device '
        + 'and will sync automatically once you’re back online.');
    }
  }
  // Debounced save — collapses rapid-fire writes (e.g. typing in a number field) into a single
  // network/storage write after the user pauses, instead of one write per keystroke. This keeps
  // usage well within free-tier request limits (Supabase or otherwise) for fields that fire on
  // every 'input' event. Discrete actions (clicks, checkboxes, blur/change) still call save()
  // directly since those are already naturally infrequent.
  let saveDebounceTimer = null;
  function debouncedSave(delay){
    clearTimeout(saveDebounceTimer);
    saveDebounceTimer = setTimeout(()=>{ saveDebounceTimer = null; save(); }, delay || 700);
  }
  // best-effort flush of any pending debounced save when the user navigates away or hides the tab
  function flushPendingSave(){
    if(saveDebounceTimer){ clearTimeout(saveDebounceTimer); saveDebounceTimer = null; save(); }
  }
  window.addEventListener('beforeunload', flushPendingSave);
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState === 'hidden') flushPendingSave(); });
  async function setWithRetry(key, value, attempts){
    attempts = attempts || 2;
    let lastErr = null;
    for(let i=0; i<attempts; i++){
      try{ return await window.storage.set(key, value, false); }
      catch(e){ lastErr = e; if(i < attempts-1) await new Promise(r=>setTimeout(r, 400)); }
    }
    throw lastErr;
  }
  /* Adopts the shared row if something else has written it since this page last read it, under any
     edit made here (js/live.js). For a slow job that is about to put its result into a page that may
     have been open for hours; coming back to the app calls it too (catchUp() below). Returns true
     when `state` was replaced, so the caller must look its records up again. While something is
     being typed or a dialog is open it returns false and the screen follows a moment later: a save
     made meanwhile is merged all the same. Reads updated_at alone first, because the row itself is
     ~650KB. */
  async function pullIfRemoteNewer(){
    if(usingClaudeStorage || !supa || !loadedOk || !appCanWrite()) return false;
    flushPendingSave();
    await savePromise;
    try{
      const head = await supa.from('app_data').select('updated_at').eq('id', SHARED_ROW_ID).maybeSingle();
      if(head.error || !head.data) return false;
      servedFromMirror = false;
      if(!localUnsaved) hideOfflineBanner(); // the server answered, and nothing here is waiting to be sent
      if(sameStamp(head.data.updated_at, lastKnownUpdatedAt)) return false;
      return await liveCatchUp(SHARED_ROW_ID);
    }catch(e){
      console.error('refresh from the shared row failed', e);
      return false;
    }
  }
  // Any open dialog except the two boot popups, which only read.
  function dialogOpen(){
    return Array.from(document.querySelectorAll('[role="dialog"],[role="alertdialog"],.struggle-overlay,.play-overlay'))
      .some(d => !d.closest('.pop-card') && d.id !== 'scratchOverlay' && d.id !== 'focusOverlay' && d.getClientRects().length > 0);
  }

  /* ---------- a page that stays open ----------
     An installed app is resumed far more often than it is loaded, and it used to come back exactly
     as it was left: yesterday's ticks still on the checklists (so one tap could record today as a
     perfect day and credit its habit), and a copy of the data that the laptop or the widgets had
     moved on from (so the next tap was refused as a conflict). */
  let appDayKey = localDateStr(new Date());
  let dayRepaintDue = false;
  // The date-dependent half of the data. Synchronous and called first by save() and setItemDone(),
  // so nothing can be filed under a new day while the lists still hold the old one.
  function rollDayOver(){
    const today = localDateStr(new Date());
    if(today === appDayKey) return false;
    appDayKey = today;
    if(!loadedOk) return false; // load() renders against the current date by itself
    dayRepaintDue = true;
    applyChecklistResets();
    clearExpiredFailedFlags();
    return true;
  }
  function repaintForNewDay(){
    if(!dayRepaintDue) return;
    const a = document.activeElement;
    if(a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return; // next tick
    dayRepaintDue = false;
    renderGoals(); renderHabits(); renderCountdowns(); renderChecklists(); renderFinance(); renderFitness(); renderInsights();
    if(playTimerHandle) renderPlayOverlay();
  }
  /* Adopt what changed elsewhere FIRST, then roll the day over: the other way round, this device
     would save its own rollover on top of a row another one had already rolled. Only ever for a
     page somebody is looking at, or a tab forgotten on the laptop would write at midnight and hand
     the phone a conflict. */
  let catchingUp = false;
  async function catchUp(wasAway){
    if(catchingUp || !loadedOk || document.visibilityState !== 'visible') return;
    catchingUp = true;
    try{
      if(wasAway || localDateStr(new Date()) !== appDayKey){
        await Promise.all([ pullIfRemoteNewer(), refreshSplitRows() ]);
      }
      rollDayOver();
      repaintForNewDay();
    }finally{ catchingUp = false; }
  }
  // Same for the three rows with their own storage.
  async function refreshSplitRows(){
    if(usingClaudeStorage || !supa || !appCanWrite()) return;
    const stale = [
      { row: JOBS_ROW_ID,    known: ()=> lastKnownJobsUpdatedAt },
      { row: NOTES_ROW_ID,   known: ()=> lastKnownNotesUpdatedAt },
      { row: SCRATCH_ROW_ID, known: ()=> lastKnownScratchUpdatedAt }
    ];
    try{
      const { data, error } = await supa.from('app_data').select('id, updated_at').in('id', stale.map(s=> s.row));
      if(error || !data) return;
      if(!ownsUnsynced(JOBS_ROW_ID)) hideJobsOfflineBanner();
      if(!ownsUnsynced(NOTES_ROW_ID)) hideNotesOfflineBanner();
      if(!ownsUnsynced(SCRATCH_ROW_ID) && !scratchOpen) hideScratchOfflineBanner();
      for(const s of stale){
        const remote = data.find(r=> r.id === s.row);
        if(remote && !sameStamp(remote.updated_at, s.known())) await liveCatchUp(s.row);
      }
    }catch(e){ console.error('refresh failed', e); }
  }
  let hiddenSince = 0;
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState === 'hidden'){ hiddenSince = Date.now(); return; }
    catchUp(hiddenSince > 0 && Date.now() - hiddenSince > 10000);
  });
  setInterval(()=>{
    catchUp(servedFromMirror && navigator.onLine !== false);
    // 'online' only fires when the device itself drops off. A save that failed for any other reason
    // had nothing to send it again until the next edit.
    if(!loadedOk || !supa || navigator.onLine === false) return;
    if(localUnsaved && !savesQueued && !conflictShown && !saveDebounceTimer) save();
    if(ownsUnsynced(JOBS_ROW_ID) && !jobsSavesQueued && !jobsConflictShown) saveJobs();
    if(ownsUnsynced(NOTES_ROW_ID) && !notesSavesQueued && !notesConflictShown) saveNotes();
    if(ownsUnsynced(SCRATCH_ROW_ID) && !scratchSavesQueued && !scratchConflictShown) saveScratch();
  }, 30000);

  async function load(){
    try{
      if(usingClaudeStorage){
        try{
          const res = await getWithRetry('app-data');
          let parsedMain = null;
          if(res && res.value){ parsedMain = JSON.parse(res.value); applyLoadedState(parsedMain); }
          await loadJobsData(parsedMain);
          await loadNotesData(parsedMain);
          await loadScratchData();
          loadedOk = true;
          cacheStateLocally();
          hideOfflineBanner();
        }catch(e){
          // A missing key on first-ever run is expected and not a real error — only warn on genuine failures.
          const msg = (e && e.message) || String(e);
          if(/not found|no such key|does not exist/i.test(msg)){
            await loadJobsData(null);
            await loadNotesData(null);
            await loadScratchData();
            loadedOk = true;
          } else {
            console.error('load failed', e);
            fallbackToLocalCache();
            await loadJobsData(null);
            await loadNotesData(null);
            await loadScratchData();
          }
        }
      } else {
        const ready = await initSupabaseIfNeeded();
        if(!ready && supabaseConfigured){
          // supabase-js itself didn't load, which is what a first visit offline looks like
          fallbackToLocalCache();
          await loadJobsData(null);
          await loadNotesData(null);
          await loadScratchData();
        }
        if(ready){
          // maybeSingle() already returns { data: null, error: null } when the row simply doesn't
          // exist yet — it does NOT throw for that case. So any error here is a genuine failure
          // (network, permissions, missing table, ...) and must never be treated as "nothing saved yet".
          prefetchRows([SHARED_ROW_ID, JOBS_ROW_ID, NOTES_ROW_ID].concat(scratchAllowed() ? SCRATCH_ROW_ID : [])); // a guest never fetches that one
          const { data, error } = await fetchRow(SHARED_ROW_ID);
          if(error){
            console.error('load failed', error);
            fallbackToLocalCache();
            await loadJobsData(null);
            await loadNotesData(null);
            await loadScratchData();
          } else {
            let parsedMain = null;
            if(data && data.data) parsedMain = data.data;
            const serverText = parsedMain ? JSON.stringify(parsedMain) : null; // before anything hydrates it
            const mine = takeUnsynced(SHARED_ROW_ID, OFFLINE_CACHE_KEY, data ? data.updated_at : null, serverText);
            if(mine || parsedMain) applyLoadedState(mine || parsedMain);
            lastKnownUpdatedAt = data ? data.updated_at : null;
            localUnsaved = !!mine;
            liveLoaded(SHARED_ROW_ID, serverText, !!mine);
            // parsedMain, never `mine`: these two look for a pre-split copy in the SERVER's row
            await loadJobsData(parsedMain);
            await loadNotesData(parsedMain);
            await loadScratchData();
            loadedOk = true;
            if(mine) save(); else cacheStateLocally();
            hideOfflineBanner();
            offerUnsyncedCopy(SHARED_ROW_ID, 'conflictBanner', 'your dashboard', data=>{ applyLoadedState(data); applyTheme(); renderAll(); save(true); });
          }
        }
      }
    }catch(e){
      console.error('load failed', e);
      fallbackToLocalCache();
      await loadJobsData(null);
      await loadNotesData(null);
      await loadScratchData();
    }
    fillSettingsFields();
    applyTheme();
    renderAll();
    Object.keys(liveRows).forEach(drawClash); // one left unanswered on an earlier visit
    startLive();
    resumePlaySessionIfAny();
    if(typeof resumeFocusIfAny === 'function') resumeFocusIfAny();
    hideLoadScreen();
  }

  // the fields that sit in the page itself rather than being drawn by a tab
  function fillSettingsFields(){
    el('pfName').value = state.profile.name || '';
    el('pfAge').value = state.profile.age || '';
    el('valApiKey').value = state.valorant.apiKey || '';
    el('valLocalToken').value = state.valorant.localServerToken || '';
    renderValVpSettings(); // VP package prices — typed in once, same as the two fields above
  }

  function hideLoadScreen(){
    const s = el('loadScreen');
    if(!s) return;
    s.classList.add('load-screen-hidden');
    setTimeout(()=>{ s.style.display = 'none'; }, 250);
  }

  function showLoadWarning(){
    const b = el('loadWarningBanner');
    b.style.display = 'block';
    b.innerHTML = 'Couldn\u2019t load your saved data just now, so this page may be showing an empty or out-of-date state. Your existing data likely hasn\u2019t been lost — '
      + '<button id="loadRetryBtn" style="background:none;border:none;text-decoration:underline;cursor:pointer;color:inherit;font:inherit;padding:0;">try reloading</button>.';
    const btn = document.getElementById('loadRetryBtn');
    if(btn) btn.addEventListener('click', ()=> window.location.reload());
  }

  // window.storage can occasionally fail transiently — retry once after a short delay before giving up
  async function getWithRetry(key, attempts){
    attempts = attempts || 2;
    let lastErr = null;
    for(let i=0; i<attempts; i++){
      try{ return await window.storage.get(key, false); }
      catch(e){ lastErr = e; if(i < attempts-1) await new Promise(r=>setTimeout(r, 400)); }
    }
    throw lastErr;
  }


  ['pfName','pfAge'].forEach(id=>{
    el(id).addEventListener('change', ()=>{
      state.profile.name = el('pfName').value;
      state.profile.age = el('pfAge').value;
      save();
      renderGoals();
    });
  });

