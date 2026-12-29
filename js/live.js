  /* ---------- live updates ----------
     A change made on one device shows up on the others while they are open, and two devices'
     edits are merged (js/merge.js) instead of one being refused. README, "Live updates".

     How a change travels: a trigger in the database (supabase/setup-live-sync.sql) announces every
     write to the four rows on the Realtime channel "p25-live", naming the parts that changed. Each
     open device then reads only those parts. No announcement (SQL not run, socket blocked) means
     no live updates, and everything else still works: catchUp() and save() both end up here.

     For each row liveDocs holds
         server  the row as the server has it at the row's lastKnown…UpdatedAt (JSON text)
         base    what this page's copy looked like when it last agreed with `server` (JSON text), so
                 "different from base" is exactly "edited here"
         due     `server` holds something the screen doesn't yet
     `due` is what lets a save go out while a dialog is open: the payload is then the merge, and the
     page keeps its own copy until nobody is in the middle of something (liveBusy()).

     Everything that moves a row's stamp runs on that row's save chain (queue), never beside it. */
  const LIVE_CHANNEL = 'p25-live';
  const LIVE_BASE_KEY = 'p25-base-';     // the server copy an undelivered edit was made on
  const LIVE_CLASH_KEY = 'p25-clash-';   // this device's side of a clash, until one is picked
  const LIVE_SAVE_TRIES = 5;
  const LIVE_TYPING_MS = 30000;          // a field left alone this long no longer holds updates back
  const liveDocs = {};
  const liveNews = {};                   // row -> announcements not acted on yet
  const liveSeen = {};                   // row -> stamps this page has already been at

  // Which pane you are on is saved with the data, but another device must not switch it for you.
  const LIVE_VIEW_KEYS = [['games','active'],['valorant','activeSubtab'],['valorant','selectedStoreLabel'],['valorant','storeMode']];

  // a save chain that rejects once never runs again, so nothing put on one may throw
  const liveSafe = fn => async ()=>{ try{ await fn(); }catch(e){ console.error('live update failed', e); } };

  const liveRows = {
    shared: {
      cacheKey: ()=> OFFLINE_CACHE_KEY, banner: 'conflictBanner',
      stamp: ()=> lastKnownUpdatedAt, setStamp: v=>{ lastKnownUpdatedAt = v; },
      ready: ()=> loadedOk, busy: ()=> false,
      doc: ()=> sharedDoc(),
      adopt: doc=>{
        const before = Object.assign({}, state);
        const view = LIVE_VIEW_KEYS.map(([a, b])=> state[a] && state[a][b]);
        applyLoadedState(doc);
        LIVE_VIEW_KEYS.forEach(([a, b], i)=>{ if(state[a] && view[i] !== undefined) state[a][b] = view[i]; });
        Object.keys(state).forEach(k=>{ state[k] = mergeGraft(before[k], state[k]); });
      },
      cache: ()=> cacheStateLocally(),
      draw: ()=> drawSharedLive(),
      queue: fn=> (savePromise = savePromise.then(liveSafe(fn))),
      save: ()=> save()
    },
    jobs: {
      cacheKey: ()=> OFFLINE_JOBS_CACHE_KEY, banner: 'jobConflictBanner',
      stamp: ()=> lastKnownJobsUpdatedAt, setStamp: v=>{ lastKnownJobsUpdatedAt = v; },
      ready: ()=> jobsLoadedOk, busy: ()=> false,
      doc: ()=> ({ jobs: state.jobs }),
      adopt: doc=>{ const old = state.jobs; applyLoadedJobsState(doc); state.jobs = mergeGraft(old, state.jobs); },
      cache: ()=> cacheJobsStateLocally(),
      draw: ()=>{ renderJobs(); renderInsights(); },
      queue: fn=> (jobsSavePromise = jobsSavePromise.then(liveSafe(fn))),
      save: ()=> saveJobs()
    },
    notes: {
      cacheKey: ()=> OFFLINE_NOTES_CACHE_KEY, banner: 'notesConflictBanner',
      stamp: ()=> lastKnownNotesUpdatedAt, setStamp: v=>{ lastKnownNotesUpdatedAt = v; },
      ready: ()=> notesLoadedOk, busy: ()=> !!notesSaveDebounceTimer,
      doc: ()=> ({ notes: serializeNotes() }),
      adopt: doc=>{ const old = state.notes; applyLoadedNotesState(doc); state.notes = mergeGraft(old, state.notes); },
      cache: ()=> cacheNotesStateLocally(),
      draw: ()=> renderNotes(),
      queue: fn=> (notesSavePromise = notesSavePromise.then(liveSafe(fn))),
      save: ()=> saveNotes()
    },
    // its adopt() draws the page itself; while the page is open the update waits until it is closed
    scratch: {
      cacheKey: ()=> OFFLINE_SCRATCH_CACHE_KEY, banner: 'scratchConflictBanner',
      stamp: ()=> lastKnownScratchUpdatedAt, setStamp: v=>{ lastKnownScratchUpdatedAt = v; },
      ready: ()=> scratchLoadedOk, busy: ()=> scratchOpen || !!scratchSaveDebounceTimer,
      doc: ()=> ({ scratch: serializeScratch() }),
      adopt: doc=> applyLoadedScratchState(doc),
      cache: ()=> cacheScratchStateLocally(),
      draw: ()=>{},
      queue: fn=> (scratchSavePromise = scratchSavePromise.then(liveSafe(fn))),
      save: ()=> saveScratch()
    }
  };

  // renderAll() without what belongs to opening the app: the popups, the access log, the day's
  // Pinterest refresh, and the reshuffle that would jump a slideshow somebody is watching.
  let liveMotivation = '';
  function drawSharedLive(){
    applyTabOrder(); applySubtabOrder(); applyTabIcons(); applyTabVisibility(); applyTabLooks(); applyTheme();
    renderGoals(); renderHabits(); renderCountdowns(); renderMantras(); renderChecklists();
    renderFinance(); renderFitness(); renderValorant(); renderTft(); renderClock(); renderWishlist(); renderBoard();
    renderJobs(); // its pill colours and site accounts live in this row
    const motivation = JSON.stringify(state.motivation);
    if(motivation !== liveMotivation){ liveMotivation = motivation; renderMotivation(); }
    fillSettingsFields();
    renderInsights();
    renderEngagement();
  }

  /* ---------- is somebody in the middle of something? ----------
     Drawing replaces a tab's HTML, so an update waits while that would cost the user something. */
  let liveTypedAt = 0, livePointerDown = false, liveDragging = false;
  const liveDrafts = new Set(); // fields typed into since the last save
  const liveIsTextField = a => !!a && (a.isContentEditable || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT'
    || (a.tagName === 'INPUT' && !/^(checkbox|radio|button|submit|range|color|file)$/.test(a.type)));
  document.addEventListener('input', e=>{ if(liveIsTextField(e.target)){ liveTypedAt = Date.now(); liveDrafts.add(e.target); } }, true);
  document.addEventListener('focusin', e=>{ if(liveIsTextField(e.target)) liveTypedAt = Date.now(); }, true);
  document.addEventListener('pointerdown', ()=>{ livePointerDown = true; }, true);
  ['pointerup','pointercancel'].forEach(t=> document.addEventListener(t, ()=>{ livePointerDown = false; }, true));
  document.addEventListener('dragstart', ()=>{ liveDragging = true; }, true);
  ['dragend','drop'].forEach(t=> document.addEventListener(t, ()=>{ liveDragging = false; }, true));
  function liveBusy(row){
    const typing = Date.now() - liveTypedAt < LIVE_TYPING_MS;
    if(typing && liveIsTextField(document.activeElement)) return true;
    // half a form filled in and the cursor somewhere else
    if(Date.now() - liveTypedAt < LIVE_TYPING_MS * 4
      && Array.from(liveDrafts).some(f=> f.isConnected && f.value && f.getClientRects().length)) return true;
    return livePointerDown || liveDragging || !!playTimerHandle || imageUploadsRunning > 0 || dialogOpen() || liveRows[row].busy();
  }

  /* ---------- the copies a merge needs ---------- */
  // After a load. `text` is the row as it was read, taken before anything hydrated it. `pending`:
  // what is on screen already holds an edit the server doesn't.
  function liveLoaded(row, text, pending){
    liveDocs[row] = { server: text || '{}', base: pending ? (text || '{}') : JSON.stringify(liveRows[row].doc()), due: false };
  }
  // After a load that was answered by this device's own mirror.
  function liveFromMirror(row, cached){
    if(!hasUnsynced(row)){ liveLoaded(row, JSON.stringify(liveRows[row].doc()), false); return; }
    const kept = readLocalJson(LIVE_BASE_KEY + row);
    if(kept && sameStamp(kept.at, cached.updatedAt)) liveLoaded(row, JSON.stringify(kept.data), true);
  }
  // Called when an edit couldn't be sent, so it can still be merged if this page is closed first.
  function liveKeepBase(row){
    const d = liveDocs[row], at = liveRows[row].stamp();
    if(!d || !at || !ownsUnsynced(row)) return;
    try{ localStorage.setItem(LIVE_BASE_KEY + row, '{"at":' + JSON.stringify(at) + ',"data":' + d.server + '}'); }
    catch(e){ try{ localStorage.removeItem(LIVE_BASE_KEY + row); }catch(e2){} } // quota: the banner decides instead
  }
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState === 'hidden') Object.keys(liveDocs).forEach(row=>{ if(ownsUnsynced(row)) liveKeepBase(row); });
  });

  function liveMerge(row, base, ours, theirs){
    const out = mergeDocs(base, ours, theirs);
    if(row === 'shared') liveSettle(out.doc, ours, theirs);
    return out;
  }
  /* What follows from the data rather than being data: today's tallies, today's net worth, and the
     habit of a checklist that only the two devices together finished. The functions that work these
     out read `state`, so it is pointed at the merged doc for the length of this call. */
  function liveSettle(doc, ours, theirs){
    const met = (d, id)=>{
      const c = (d.checklists || []).find(x=> x.id === id);
      if(!c || !c.items || !c.items.length) return false;
      return c.items.filter(i=> i.done).length / c.items.length * 100 + 1e-9 >= (c.linkedHabitThreshold || 100);
    };
    const live = state;
    state = Object.assign({}, live, doc);
    try{
      state.checklists.forEach(c=>{ if(c.linkedHabitId && !met(ours, c.id) && !met(theirs, c.id)) syncChecklistHabitLink(c); });
      recomputeDailyActivity();
      recordHabitDayTasks();
      snapshotNetWorth();
      ['dailyActivity','habitDayTasks'].forEach(k=>{ doc[k] = state[k]; });
    }catch(e){ console.error('settling a merge failed', e); } // the next save works these out again
    finally{ state = live; }
  }

  // What a save should write: this page's copy, or the merge while `server` is ahead of the screen.
  function liveOutgoing(row){
    const own = JSON.stringify(liveRows[row].doc()), d = liveDocs[row];
    if(!d || !d.due) return { text: own, own, clashes: [] };
    const m = liveMerge(row, JSON.parse(d.base), JSON.parse(own), JSON.parse(d.server));
    return { text: JSON.stringify(m.doc), own, clashes: m.clashes };
  }
  // The one write behind all four stores: mirror, send, and on "someone else saved" merge and retry.
  // { conflict:true } is left for when there is nothing to merge from. Throws when offline.
  async function liveSave(row, force){
    const r = liveRows[row];
    liveDrafts.clear();
    for(let tries = 1; ; tries++){
      const d = liveDocs[row];
      if(force && d) d.due = false; // this page's copy, whatever anyone else wrote
      const out = liveOutgoing(row);
      const payload = JSON.parse(out.text);
      const rev = mirrorUnsynced(row, r.cacheKey(), payload, r.stamp());
      if(!supa) return { conflict: false };
      try{
        const res = await pushRow(row, payload, r.stamp(), force, rev);
        if(!res.conflict){
          liveMoved(row, res.updatedAt);
          // base is this page's own copy even when the merge was sent: edits made since are measured from it
          liveDocs[row] = { server: out.text, base: out.own, due: !!(d && d.due) };
          confirmSynced(row, rev);
          liveClash(row, out.clashes);
          if(d && d.due) liveWait();
          return { conflict: false };
        }
        if(force || !d || tries >= LIVE_SAVE_TRIES || !(await livePull(row))) return { conflict: true };
        liveRebase(row);
      }catch(e){ liveKeepBase(row); throw e; }
    }
  }

  function liveMoved(row, at){
    const seen = liveSeen[row] || (liveSeen[row] = []);
    seen.push(liveRows[row].stamp(), at);
    if(seen.length > 60) seen.splice(0, seen.length - 60);
    liveRows[row].setStamp(at);
  }
  // Announcements this page hasn't caught up with. Its own writes, and ones already read, drop out.
  function liveUnread(row){
    const known = (liveSeen[row] || []).concat(liveRows[row].stamp(), sentStamps[row] || []);
    return (liveNews[row] = (liveNews[row] || []).filter(n=> !known.some(s=> sameStamp(s, n.at))));
  }
  /* The parts that changed between this page's copy and the newest announcement, but only if every
     step in between was announced. Followed by link (prev → at), never by comparing times: each
     device stamps its writes with its own clock. null = the announcements don't reach that far (yet),
     false = one of them says to read the whole row. */
  function liveChain(row){
    const news = liveUnread(row).slice(), paths = new Map(), steps = [];
    let at = liveRows[row].stamp(), found = false;
    for(;;){
      const i = news.findIndex(n=> sameStamp(n.prev, at));
      if(i < 0) break;
      const n = news.splice(i, 1)[0];
      if(!Array.isArray(n.paths)) return false;
      n.paths.forEach(p=> paths.set(JSON.stringify(p), p));
      at = n.at; found = true; steps.push(at);
    }
    return found && !news.length ? { at, steps, paths: Array.from(paths.values()) } : null;
  }

  /* Brings `server` up to date: just the changed parts when the announcements cover the gap, the
     whole row otherwise. True when it moved. Throws when the server can't be reached. */
  async function livePull(row){
    const r = liveRows[row], d = liveDocs[row];
    // In a burst (tick, tick, tick) the row has moved on again by the time it is asked for. The next
    // announcement is already on its way, and waiting for it is a few KB against the whole row.
    for(let tries = 0, blind = 0; d && liveChannel && tries < 12; tries++){
      const chain = liveChain(row);
      if(chain === false) break;
      if(!chain){
        if(++blind > 2) break;
        await new Promise(done=> setTimeout(done, 200));
        continue;
      }
      const { data, error } = await supa.rpc('p25_row_parts', { p_row: row, p_at: chain.at, p_paths: chain.paths });
      if(error || !data) break;
      if(data.parts){
        const doc = JSON.parse(d.server);
        data.parts.forEach(({ p, v, gone })=>{
          const into = p.length === 1 ? doc : (mergeIsObj(doc[p[0]]) ? doc[p[0]] : (doc[p[0]] = {}));
          if(gone) delete into[p[p.length - 1]]; else into[p[p.length - 1]] = v;
        });
        livePulled(row, JSON.stringify(doc), data.at);
        liveSeen[row].push(...chain.steps); // passed over, and never to be waited for
        return true;
      }
      await new Promise(done=> setTimeout(done, 200));
    }
    // Everything announced up to here is in what is read next. One left behind would break every
    // later chain, and each save on any device would cost this one the whole row.
    const told = (liveNews[row] || []).slice();
    const heard = ()=>{ liveNews[row] = (liveNews[row] || []).filter(n=> !told.includes(n)); };
    const head = await supa.from('app_data').select('updated_at').eq('id', row).maybeSingle();
    if(head.error) throw head.error;
    if(!head.data || sameStamp(head.data.updated_at, r.stamp())){ heard(); return false; }
    const { data, error } = await readRow(row);
    if(error) throw error;
    heard();
    if(!data || !data.data || sameStamp(data.updated_at, r.stamp())) return false;
    livePulled(row, JSON.stringify(data.data), data.updated_at);
    return true;
  }
  function livePulled(row, text, at){
    const d = liveDocs[row] || (liveDocs[row] = { base: JSON.stringify(liveRows[row].doc()) });
    d.server = text;
    d.due = true;
    liveMoved(row, at);
    // an undelivered edit is on top of this version now, and its copy on the device has to say so
    if(ownsUnsynced(row)) mirrorUnsynced(row, liveRows[row].cacheKey(), JSON.parse(liveOutgoing(row).text), at);
  }

  // Puts what was pulled on screen, under whatever was edited here. True when `state` changed.
  function liveRebase(row){
    const r = liveRows[row], d = liveDocs[row];
    if(!d || !d.due) return false;
    if(liveBusy(row)){ liveWait(); return false; }
    const own = JSON.stringify(r.doc()), edited = own !== d.base;
    const m = edited ? liveMerge(row, JSON.parse(d.base), JSON.parse(own), JSON.parse(d.server)) : { doc: JSON.parse(d.server), clashes: [] };
    r.adopt(m.doc);
    d.due = false;
    d.base = edited ? d.server : JSON.stringify(r.doc());
    if(!hasUnsynced(row)) r.cache();
    r.draw();
    liveClash(row, m.clashes);
    return true;
  }
  let liveTimer = null;
  function liveWait(){
    if(liveTimer) return;
    liveTimer = setInterval(()=>{
      const due = Object.keys(liveDocs).filter(row=> liveDocs[row].due);
      if(!due.length){ clearInterval(liveTimer); liveTimer = null; return; }
      if(document.visibilityState === 'visible') due.forEach(row=> liveRows[row].queue(()=>{ liveRebase(row); }));
    }, 1000);
  }

  // Pull and show, on the row's own chain. Resolves true when `state` changed.
  function liveCatchUp(row){
    let changed = false;
    return liveRows[row].queue(async ()=>{
      if(!liveRows[row].ready() || !appCanWrite()) return;
      try{ if(await livePull(row)) changed = liveRebase(row); }
      catch(e){ console.error('live update of ' + row + ' failed', e); }
    }).then(()=> changed);
  }

  /* ---------- the channel ----------
     Owner only. A guest's page is a snapshot whose edits go nowhere, so there is nothing to merge
     and no reason to open a socket. A hidden page collects announcements and reads nothing. */
  let liveChannel = null;
  const liveSoon = {};
  function liveHeard(msg){
    const n = msg && msg.payload;
    if(!n || !Object.prototype.hasOwnProperty.call(liveRows, n.row) || !n.at) return;
    const list = liveNews[n.row] || (liveNews[n.row] = []);
    list.push({ at: String(n.at), prev: n.prev ? String(n.prev) : null, paths: n.paths });
    if(list.length > 200) list.shift(); // a gap in the chain, so the whole row is read
    liveCheck(n.row);
  }
  function liveCheck(row){
    if(document.visibilityState !== 'visible') return;
    // a short wait, renewed for up to a second, folds a burst into one read
    const soon = liveSoon[row] || (liveSoon[row] = { since: Date.now() });
    if(soon.timer && Date.now() - soon.since > 850) return;
    clearTimeout(soon.timer);
    soon.timer = setTimeout(()=>{
      delete liveSoon[row];
      liveRows[row].queue(()=>{}).then(()=>{ if(liveUnread(row).length) liveCatchUp(row); });
    }, 150);
  }
  function startLive(){
    if(liveChannel || usingClaudeStorage || !supa || !supa.channel || !appCanWrite()) return;
    liveMotivation = JSON.stringify(state.motivation);
    liveChannel = supa.channel(LIVE_CHANNEL)
      .on('broadcast', { event: 'changed' }, liveHeard)
      .subscribe(status=>{
        // Whatever was written before this was never announced to this page. And joining comes well
        // before listening: Supabase starts relaying the database's messages up to half a minute
        // after the first device connects, and drops the ones sent until then.
        if(status === 'SUBSCRIBED') [0, 5000, 35000].forEach(ms=> setTimeout(()=> catchUp(true), ms));
      });
  }
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState !== 'visible') return;
    // a phone kills the socket of a page in the background and doesn't always say so
    if(liveChannel && liveChannel.state !== 'joined' && liveChannel.state !== 'joining'){
      supa.removeChannel(liveChannel); liveChannel = null; startLive();
    }
    Object.keys(liveNews).forEach(row=>{ if(liveUnread(row).length) liveCheck(row); });
  });

  /* ---------- the one case that needs a person ----------
     Both devices changed the same thing to something different. The other device's version is on
     screen and everything else is merged; ours is kept (across reloads) until a side is picked. */
  function liveClash(row, clashes){
    if(clashes && clashes.length){
      const kept = readLocalJson(LIVE_CLASH_KEY + row) || [];
      const list = kept.filter(k=> !clashes.some(c=> mergeSame(c.path, k.path)))
        .concat(clashes.map(c=> ({ path: c.path, mine: c.mine, label: c.label })));
      try{ localStorage.setItem(LIVE_CLASH_KEY + row, JSON.stringify(list.slice(-50))); }catch(e){}
      drawClash(row);
    }
  }
  function drawClash(row){
    const id = 'liveClash-' + row, old = el(id);
    if(old) old.remove();
    const list = appCanWrite() ? readLocalJson(LIVE_CLASH_KEY + row) : null;
    const host = el(liveRows[row].banner);
    if(!list || !list.length || !host) return;
    const names = Array.from(new Set(list.map(c=> c.label).filter(Boolean))).map(n=> n.length > 60 ? n.slice(0, 57) + '…' : n);
    const what = names.length ? names.slice(0, 3).map(n=> '<b>' + escapeHtml(n) + '</b>').join(', ') + (names.length > 3 ? ' and ' + (names.length - 3) + ' more' : '')
      : row === 'scratch' ? 'The same page' : 'The same setting';
    const b = document.createElement('div');
    b.id = id;
    b.className = host.className + ' unsynced-copy';
    b.setAttribute('role', 'status');
    b.innerHTML = '<span>' + what + (names.length > 1 ? ' were' : ' was') + ' changed here and on another device at the same time. '
      + 'You’re looking at the other device’s version. Everything else was kept from both.</span>'
      + '<div class="conflict-actions">'
      + '<button type="button" class="btn btn-sm btn-primary" data-keep="theirs">Keep this version</button>'
      + '<button type="button" class="btn btn-sm btn-ghost" data-keep="mine">Use this device’s version</button>'
      + '</div>';
    b.addEventListener('click', e=>{
      const pick = e.target.closest('[data-keep]');
      if(!pick) return;
      b.remove();
      if(pick.dataset.keep === 'mine'){
        const r = liveRows[row], doc = JSON.parse(JSON.stringify(r.doc()));
        list.forEach(c=> mergeSetAt(doc, c.path, c.mine));
        r.adopt(doc); r.draw(); r.save();
      }
      try{ localStorage.removeItem(LIVE_CLASH_KEY + row); }catch(err){}
    });
    host.parentNode.insertBefore(b, host);
  }
