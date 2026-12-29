  /* ================= CHECKLISTS ================= */

  /* ---------- completion celebration: confetti burst + chime ----------
     Fires the instant a checklist becomes fully checked off — whether that happens inside a Play
     session (showPlayComplete / showPlayCheckpoint) or by hand in the regular checklist list.
     Both effects are self-contained (canvas particles, synthesized Web Audio tones) so there's
     no image/audio asset or external library dependency, and either can silently no-op if the
     browser blocks it (e.g. AudioContext before a user gesture) without breaking anything else. */
  let sfxCtx = null;
  let sfxBus = null;
  // One AudioContext and one output bus for every sound in here, built on first use (which is
  // always inside a click, so it starts unsuspended). The compressor is what lets the loud
  // variant below overlap three notes plus their octaves without clipping into a buzz.
  function sfxOutput(){
    try{
      if(!sfxCtx){
        sfxCtx = new (window.AudioContext || window.webkitAudioContext)();
        sfxBus = sfxCtx.createDynamicsCompressor();
        sfxBus.connect(sfxCtx.destination);
      }
      if(sfxCtx.state === 'suspended') sfxCtx.resume();
      return sfxBus;
    }catch(e){ return null; } // Web Audio unavailable/blocked — confetti still carries the celebration
  }

  // one decaying note; every sound here is a handful of these
  function sfxTone(freq, startAt, peak, decay, type){
    const out = sfxOutput();
    if(!out) return;
    const osc = sfxCtx.createOscillator();
    const gain = sfxCtx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, startAt);
    gain.gain.setValueAtTime(0, startAt);
    gain.gain.linearRampToValueAtTime(peak, startAt + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, startAt + decay);
    osc.connect(gain); gain.connect(out);
    osc.start(startAt); osc.stop(startAt + decay + 0.01);
  }

  /* Three ascending notes (C5-E5-G5) — a bright "success" arpeggio rather than a flat beep.
     It has to be heard over whatever is playing, and how much room it gets depends on the music
     mode (js/music.js):
       embed     the in-app player is ours, so duckSessionMusic() dips it under the chime and the
                 quiet version is plenty.
       external  playback is in YouTube Music's own tab/app. No web page can turn that down — it
                 isn't our audio stream — so the chime instead plays LOUD: roughly double the gain,
                 each note doubled an octave up (a bright partial cuts through a dense mix far
                 better than raw volume at the same pitch), and a longer tail so it isn't lost in
                 a busy bar. Same when there's no session music at all, which costs nothing since
                 then there's nothing to compete with.
     Both variants are level-controlled by the compressor on the bus, not by luck. */
  function playCelebrateChime(){
    if(!sfxOutput()) return;
    // duckSessionMusic() reports false when there's no reachable player to dip
    const ducked = (typeof duckSessionMusic === 'function') ? duckSessionMusic(900) : false;
    const now = sfxCtx.currentTime;
    const peak = ducked ? 0.22 : 0.42;
    const decay = ducked ? 0.35 : 0.55;
    const own = typeof cosmeticInUse === 'function' ? cosmeticInUse('chime') : null; // js/daypicture.js
    (own ? own.notes : [523.25, 659.25, 783.99]).forEach((freq, i)=>{
      const t = now + i*0.09;
      sfxTone(freq, t, peak, decay, own && own.wave);
      if(!ducked) sfxTone(freq*2, t, peak*0.4, decay*0.8, 'triangle');
    });
    // A final octave-up C6 to land on, only in the loud variant — an unmistakable "done" marker
    // for when the ear is picking it out of a song rather than out of silence.
    if(!ducked && !own) sfxTone(1046.5, now + 0.30, 0.34, 0.75);
  }

  // Checking off a single item. Deliberately short and quiet — a keystroke, not an event — so
  // completing the whole checklist still clearly outranks it. Never ducks the music.
  function playItemTick(step){
    if(!sfxOutput()) return;
    const f = COMBO_SCALE[Math.min(COMBO_SCALE.length, Math.max(1, step||1)) - 1];
    sfxTone(f, sfxCtx.currentTime, 0.12, 0.16, 'triangle');
  }

  /* ---------- the combo ----------
     Each tick plays one note higher than the last, so working through a list climbs like a scale and
     the chime that ends it lands as the end of a tune. Skipping a task doesn't reset it, and inside a
     Play session time doesn't either: those tasks are meant to take minutes. By hand, five quiet
     minutes start it again.
     It is SOUND AND MOTION ONLY. Never pay XP for it: js/merge.js (mergeExp) and the iPhone widget's
     SQL both count exactly CHECKLIST_ITEM_EXP per tick. */
  const COMBO_SCALE = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.51, 1567.98, 1760]; // C major pentatonic
  const COMBO_IDLE_MS = 5*60*1000;
  let tickCombo = 0, tickComboAt = 0;
  function stepCombo(done){
    if(!done){ tickCombo = Math.max(0, tickCombo-1); return tickCombo; }
    if(!state.playSession && Date.now() - tickComboAt > COMBO_IDLE_MS) tickCombo = 0;
    tickComboAt = Date.now();
    return ++tickCombo;
  }

  function fireConfettiBurst(){
    const canvas = document.createElement('canvas');
    canvas.className = 'confetti-canvas';
    canvas.width = window.innerWidth; canvas.height = window.innerHeight;
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d');
    const own = typeof cosmeticInUse === 'function' ? cosmeticInUse('confetti') : null; // js/daypicture.js
    const colors = own ? own.colors : ['#8B5CF6','#F97316','#22C55E','#EF4444','#F5A524','#38BDF8'];
    const originX = canvas.width/2, originY = canvas.height*0.35;
    const particles = Array.from({length:90}, ()=>{
      const angle = Math.random()*Math.PI*2;
      const speed = 4 + Math.random()*7;
      return {
        x: originX, y: originY,
        vx: Math.cos(angle)*speed, vy: Math.sin(angle)*speed - 3,
        size: 5 + Math.random()*5,
        color: colors[Math.floor(Math.random()*colors.length)],
        rotation: Math.random()*Math.PI*2,
        spin: (Math.random()-0.5)*0.3,
        life: 1
      };
    });
    const gravity = 0.18;
    let raf = null;
    function tick(){
      ctx.clearRect(0,0,canvas.width,canvas.height);
      let alive = false;
      particles.forEach(p=>{
        if(p.life <= 0) return;
        p.vy += gravity;
        p.x += p.vx; p.y += p.vy;
        p.rotation += p.spin;
        p.life -= 0.012;
        if(p.life > 0){
          alive = true;
          ctx.save();
          ctx.globalAlpha = Math.max(0, p.life);
          ctx.translate(p.x, p.y);
          ctx.rotate(p.rotation);
          ctx.fillStyle = p.color;
          if(own) drawConfettiShape(ctx, own.shape, p.size); else ctx.fillRect(-p.size/2, -p.size/2, p.size, p.size*0.6);
          ctx.restore();
        }
      });
      if(alive) raf = requestAnimationFrame(tick);
      else canvas.remove();
    }
    raf = requestAnimationFrame(tick);
    // hard stop as a backstop in case a particle's life value never quite reaches 0
    setTimeout(()=>{ if(raf) cancelAnimationFrame(raf); canvas.remove(); }, 2500);
  }

  function celebrateChecklistComplete(){
    fireConfettiBurst();
    playCelebrateChime();
  }

  function resetKeyFor(freq, d){
    d = d || new Date();
    if(freq === 'daily') return localDateStr(d);
    if(freq === 'weekly'){ const day=(d.getDay()+6)%7; const monday=new Date(d); monday.setDate(d.getDate()-day); return localDateStr(monday); }
    if(freq === 'monthly') return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0');
    if(freq === 'yearly') return String(d.getFullYear());
    return null;
  }
  // Inverse of resetKeyFor(): maps a (freq, key) pair back to the concrete [start,end] YYYY-MM-DD
  // range it identifies, so an outgoing period can be checked against protected days
  // (js/protecteddays.js) before a miss is counted against it. Must stay in sync with
  // resetKeyFor()'s key formats.
  function resetPeriodRange(freq, key){
    if(freq === 'daily') return [key, key];
    if(freq === 'weekly'){
      const monday = parseLocalDateStr(key);
      const sunday = new Date(monday); sunday.setDate(monday.getDate()+6);
      return [key, localDateStr(sunday)];
    }
    if(freq === 'monthly'){
      const [y,m] = key.split('-').map(Number);
      return [key+'-01', localDateStr(new Date(y, m, 0))]; // day 0 of next month = last day of this one
    }
    if(freq === 'yearly') return [key+'-01-01', key+'-12-31'];
    return null;
  }
  /* The day's record is written by save(), so a day finished from the iPhone widget with the app
     shut was left at whatever the app last saw. The lists still hold that day's ticks until the
     reset below, which makes this the last chance to file them. It only ever raises a record. */
  function settleOutgoingDailies(){
    const lists = state.checklists.filter(c=> (c.group||'').trim().toLowerCase() === 'dailies' && c.items.length);
    const keys = new Set(lists.filter(c=> c.resetFreq === 'daily').map(c=> c.lastResetKey));
    const key = [...keys][0];
    if(keys.size !== 1 || !key || key >= resetKeyFor('daily')) return; // lists from different days say nothing about one
    const items = lists.flatMap(c=> c.items), done = items.filter(i=> i.done).length;
    if(!state.dailyActivity) state.dailyActivity = {};
    const rec = state.dailyActivity[key];
    if(!rec || !rec.total || done/items.length > rec.done/rec.total) state.dailyActivity[key] = { done, total: items.length };
  }
  function applyChecklistResets(){
    let changed = false;
    settleOutgoingDailies();
    state.checklists.forEach(c=>{
      if(!c.resetFreq || c.resetFreq === 'none') return;
      const key = resetKeyFor(c.resetFreq);
      if(c.lastResetKey == null){
        // never synced before (freq just turned on, older saved data, etc.) — just record the
        // current period without wiping anything the user has already checked off. Previously
        // this fell through to the wipe branch below, which could clear a checklist's progress
        // even though its reset day/week/month hadn't actually arrived yet.
        c.lastResetKey = key;
        changed = true;
        return;
      }
      if(c.lastResetKey !== key){
        // record whether each item was completed by the end of the outgoing period before
        // wiping it — this is the only point where a "miss" for that period is knowable, and
        // feeds the struggling-tasks panel (see getStrugglingItems()). Skip the miss penalty
        // entirely when the outgoing period overlapped a protected day (js/protecteddays.js).
        const outgoingRange = resetPeriodRange(c.resetFreq, c.lastResetKey);
        const periodExcused = !!(outgoingRange && dateRangeOverlapsProtected(outgoingRange[0], outgoingRange[1]));
        c.items.forEach(it=>{
          easeUndoCount(it);
          if(it.done) it.missStreak = 0;
          else if(!periodExcused) it.missStreak = (it.missStreak||0) + 1;
          it.done = false;
          it.failed = false;
        });
        c.lastResetKey = key;
        changed = true;
      }
    });
    if(changed) save();
  }
  const FREQ_LABELS = {none:'No reset', daily:'Reset daily', weekly:'Reset weekly', monthly:'Reset monthly', yearly:'Reset yearly'};

  // Tallies today's "dailies"-group completion into state.dailyActivity, keyed by the current
  // calendar day only — called from save() so it's always fresh at persist time, and because it
  // only ever writes *today's* key, past days are structurally frozen once the date rolls over.
  // Feeds the pinned-countdown mosaic's GitHub-style intensity coloring (see mosaicDots()).
  function recomputeDailyActivity(){
    const todayKey = localDateStr(new Date());
    let done = 0, total = 0;
    state.checklists.forEach(c=>{
      if((c.group||'').trim().toLowerCase() !== 'dailies') return;
      total += c.items.length;
      done += c.items.filter(it=>it.done).length;
    });
    if(!state.dailyActivity) state.dailyActivity = {};
    state.dailyActivity[todayKey] = { done, total };
  }

  // if a checklist is linked to a habit and completion meets the checklist's leniency
  // threshold (default 100%), mark that habit done for today too
  function syncChecklistHabitLink(c){
    if(!c.linkedHabitId || !c.items.length) return;
    const doneCt = c.items.filter(it=>it.done).length;
    const pct = (doneCt / c.items.length) * 100;
    const threshold = c.linkedHabitThreshold || 100;
    if(pct + 1e-9 < threshold) return;
    const h = state.habits.find(x=>x.id===c.linkedHabitId);
    if(h){ if(!h.completions) h.completions={}; h.completions[localDateStr(new Date())] = true; }
  }

  /* drag-to-reorder checklists — registered once, delegated over #checklistList */
  let draggedChecklistId = null;
  let draggedChecklistItemId = null;
  const checklistListEl = el('checklistList');
  checklistListEl.addEventListener('dragstart', e=>{
    const handle = e.target.closest('.drag-handle');
    if(!handle) return;
    const card = handle.closest('.checklist-card');
    draggedChecklistId = card ? card.dataset.checklistId : null;
    e.dataTransfer.effectAllowed = 'move';
  });
  checklistListEl.addEventListener('dragover', e=>{
    if(!draggedChecklistId) return;
    e.preventDefault();
    const overCard = e.target.closest('.checklist-card');
    checklistListEl.querySelectorAll('.checklist-card.drag-over').forEach(c=>c.classList.remove('drag-over'));
    if(overCard && overCard.dataset.checklistId !== draggedChecklistId) overCard.classList.add('drag-over');
  });
  checklistListEl.addEventListener('drop', e=>{
    if(!draggedChecklistId) return;
    e.preventDefault();
    checklistListEl.querySelectorAll('.checklist-card.drag-over').forEach(c=>c.classList.remove('drag-over'));
    const overCard = e.target.closest('.checklist-card');
    const toId = overCard ? overCard.dataset.checklistId : null;
    const fromId = draggedChecklistId; draggedChecklistId = null;
    if(!toId || toId === fromId) return;
    const fromIdx = state.checklists.findIndex(x=>x.id===fromId);
    const toIdx = state.checklists.findIndex(x=>x.id===toId);
    if(fromIdx<0 || toIdx<0) return;
    const [moved] = state.checklists.splice(fromIdx,1);
    state.checklists.splice(toIdx,0,moved);
    save(); renderChecklists();
  });
  checklistListEl.addEventListener('dragend', ()=>{ draggedChecklistId = null; checklistListEl.querySelectorAll('.checklist-card.drag-over').forEach(c=>c.classList.remove('drag-over')); });

  /* which subgroup the sub-nav is filtered to — 'all', or a group key ('' being Ungrouped).
     Not persisted; resets to All on each page load. renderChecklists() falls back to 'all'
     whenever the selected group no longer exists (last checklist in it renamed or deleted). */
  let checklistGroupFilter = 'all';

  // an item that's been skipped (Play's ⏭) or manually unchecked after being checked, GATE_STRIKES+
  // times, gates the rest of its checklist — every other still-open item refuses to be checked off
  // until this one is done, so the easy tasks stop being a way to avoid the annoying one.
  const GATE_STRIKES = 3;
  function isItemStruggling(it){
    return ((it.skipCount||0) + (it.undoCount||0)) >= GATE_STRIKES;
  }
  // Every reset an item reaches while still done takes one off undoCount, so a gate can be worked
  // off. Not done in setItemDone(), where skipCount is: an undo can only follow a tick, so a tick
  // that cancelled one would keep the count from ever reaching GATE_STRIKES.
  function easeUndoCount(it){
    if(it.done && it.undoCount) it.undoCount = Math.max(0, it.undoCount - 1);
  }
  // the item (if any) currently blocking the rest of its checklist. Locked (failed-today) items
  // are excluded — they can't be resolved except by a reset, which clears every other item too,
  // so letting one gate the checklist would just be a permanent deadlock.
  function getGateItem(c){
    return c.items.find(it => isItemStruggling(it) && !it.done && !isItemLocked(it)) || null;
  }

  /* shared done/undone toggle so the normal checklist row and the Play overlay's ✓ button
     apply the same XP + habit-link side effects instead of duplicating them.
     Returns false (and does nothing) if a gated item is blocking this checklist and `it` isn't it. */
  function setItemDone(c, it, done){
    rollDayOver(); // a tick after midnight belongs to the new day's list, not on top of yesterday's
    if(it.done === done) return true;
    if(done){
      const gate = getGateItem(c);
      if(gate && gate.id !== it.id) return false;
    } else {
      it.undoCount = (it.undoCount||0) + 1;
    }
    it.done = done;
    state.checklistExp = done
      ? (state.checklistExp||0) + CHECKLIST_ITEM_EXP
      : Math.max(0, (state.checklistExp||0) - CHECKLIST_ITEM_EXP);
    // Completing a task chips away at its struggle score, so the struggling-tasks panel doesn't
    // stay permanently crowded with old skips/fails once you start succeeding at it again —
    // missStreak already zeroes out at reset time (see applyChecklistResets()); this covers the
    // other two inputs to getStrugglingItems()'s score.
    if(done){
      if(it.skipCount) it.skipCount = Math.max(0, it.skipCount - 1);
      if(it.failCount) it.failCount = Math.max(0, it.failCount - 1);
    }
    // Tick for this one item — but not when it was the item that finished the checklist, since
    // the caller fires celebrateChecklistComplete() for that and the chime should own the moment.
    // Only on check: un-ticking a box is a correction, not an achievement.
    const step = stepCombo(done);
    if(done) noteFirstTick(); // js/uselog.js
    if(done && !c.items.every(i=>i.done)) playItemTick(step);
    syncChecklistHabitLink(c);
    save();
    return true;
  }

  /* "Failed" (Play overlay only) — unlike Skip, a failed item locks as undone until the
     checklist's own reset (scheduled rollover or manual "Reset all items now") or, for
     checklists with no reset schedule, until the calendar day changes — whichever comes first.
     See applyChecklistResets(), the manual reset button handler, and clearExpiredFailedFlags()
     for where the lock gets cleared. */
  function isItemLocked(it){
    return !!it.failed && it.failedDate === localDateStr(new Date());
  }
  function setItemFailed(c, it){
    it.failed = true;
    it.failedDate = localDateStr(new Date());
    it.failCount = (it.failCount||0) + 1;
    save();
  }
  // failed locks are date-based, independent of any checklist reset schedule, so they need their
  // own daily sweep — applyChecklistResets() only fires for checklists with a resetFreq set
  function clearExpiredFailedFlags(){
    const todayStr = localDateStr(new Date());
    let changed = false;
    state.checklists.forEach(c=>{
      c.items.forEach(it=>{
        if(it.failed && it.failedDate !== todayStr){ it.failed = false; changed = true; }
      });
    });
    if(changed) save();
  }

  /* ---------- Play Checklist (pomodoro-style task runner) ----------
     The session itself (state.playSession = {checklistId, itemId, startedAt, durationSec})
     lives in the persisted state, not a local variable, so it survives reloads and shows up
     on any device that loads this data — remaining time is always derived from startedAt vs.
     Date.now() rather than decremented by the interval, so it reflects real elapsed time even
     if the tab/browser was closed for a while. Only the setInterval handle stays local. */
  let playTimerHandle = null;
  // Minimize is a local, non-persisted view preference — every fresh open/resume starts expanded
  // so the user always lands in full focus mode by default and opts into minimizing explicitly.
  let playMinimized = false;

  function setPlayMinimized(min){
    playMinimized = min;
    el('playOverlay').classList.toggle('minimized', min);
  }

  function resolvePlaySessionRefs(){
    if(!state.playSession) return null;
    const c = state.checklists.find(x=>x.id===state.playSession.checklistId);
    const it = c && c.items.find(x=>x.id===state.playSession.itemId);
    return (c && it) ? {c, it} : null;
  }

  // `fromGesture` is true when a click opened this session (the Play buttons) and false when it's
  // being restored on page load — session music can only start on its own in the first case, see
  // startSessionMusic() in js/music.js.
  function openPlayOverlay(fromGesture){
    if(playTimerHandle) clearInterval(playTimerHandle);
    setPlayMinimized(false);
    if(fromGesture) tickCombo = 0;
    setPlayFlash('');
    el('playBody').style.display = '';
    el('playComplete').style.display = 'none';
    el('playCheckpoint').style.display = 'none';
    el('playMusicSettings').style.display = 'none';
    el('playOverlay').style.display = 'flex';
    renderPlayOverlay();
    if(!focusHoldsMusic()) startSessionMusic(fromGesture); // js/focusroom.js has the player
    playTimerHandle = setInterval(tickPlayTimer, 1000);
  }

  function startPlaySession(c){
    const first = c.items.find(i=>!i.done && !isItemLocked(i));
    if(!first) return;
    state.playSession = { checklistId: c.id, itemId: first.id, startedAt: Date.now(), durationSec: (first.durationMin||5)*60, sessionStartedAt: Date.now(), log: [], skippedIds: [] };
    save();
    openPlayOverlay(true);
  }

  /* ---------- Combined "Dailies" Play Session (Habits tab) ----------
     Same overlay/timer/log mechanics as a single-checklist Play session above, but the queue
     spans every checklist tagged with the "Dailies" subgroup instead of one checklist's items.
     state.playSession gains `combined:true`, a `queue` of the remaining {checklistId,itemId}
     pairs, and a `totalCt` snapshot of the starting count (progress = log.length+1 of totalCt,
     since log grows by one entry per item handled regardless of check vs skip). */
  function buildDailiesQueue(){
    const queue = [];
    state.checklists.forEach(c=>{
      if((c.group||'').trim().toLowerCase() !== 'dailies') return;
      c.items.forEach(it=>{ if(!it.done && !isItemLocked(it)) queue.push({ checklistId: c.id, itemId: it.id }); });
    });
    // the task picked last night goes first (js/nextup.js)
    const first = typeof firstMoveToday === 'function' ? firstMoveToday() : null;
    const at = first ? queue.findIndex(q=> q.itemId === first.itemId) : -1;
    if(at > 0) queue.unshift(queue.splice(at, 1)[0]);
    return queue;
  }

  // live done/total across every "Dailies" checklist (not just this session's starting queue) —
  // so the combined Play overlay's overall bar reflects items that were already done before the
  // session started, not just what's been handled since pressing Play
  function dailiesOverallProgress(){
    let done = 0, total = 0;
    state.checklists.forEach(c=>{
      if((c.group||'').trim().toLowerCase() !== 'dailies') return;
      total += c.items.length;
      done += c.items.filter(i=>i.done).length;
    });
    return { done, total };
  }

  function startDailiesPlaySession(){
    const queue = buildDailiesQueue();
    if(!queue.length) return;
    const first = queue.shift();
    const c = state.checklists.find(x=>x.id===first.checklistId);
    const it = c && c.items.find(x=>x.id===first.itemId);
    if(!it) return;
    const now = Date.now();
    state.playSession = { combined: true, checklistId: c.id, itemId: it.id, startedAt: now, durationSec: (it.durationMin||5)*60, sessionStartedAt: now, checklistStartedAt: now, log: [], skippedIds: [], queue, totalCt: queue.length+1 };
    save();
    openPlayOverlay(true);
  }

  // pulls the next still-undone item off a combined session's queue, skipping over any entries
  // whose checklist/item vanished or got completed elsewhere (another device, direct checkbox
  // click) since the queue was built. Returns null once nothing valid remains.
  function advanceCombinedQueue(session){
    while(session.queue.length){
      const next = session.queue.shift();
      const c = state.checklists.find(x=>x.id===next.checklistId);
      const it = c && c.items.find(x=>x.id===next.itemId);
      if(c && it && !it.done && !isItemLocked(it)) return { c, it };
    }
    return null;
  }

  // "12m 34s" / "1h 05m" / "42s" — used for the completion screen's total + per-task times
  function fmtPlayDuration(sec){
    sec = Math.max(0, Math.round(sec||0));
    const h = Math.floor(sec/3600), m = Math.floor((sec%3600)/60), s = sec%60;
    if(h>0) return h+'h '+String(m).padStart(2,'0')+'m';
    if(m>0) return m+'m '+String(s).padStart(2,'0')+'s';
    return s+'s';
  }

  function getRemainingSec(){
    if(!state.playSession) return 0;
    return Math.max(0, state.playSession.durationSec - Math.floor((Date.now()-state.playSession.startedAt)/1000));
  }

  function tickPlayTimer(){
    if(!resolvePlaySessionRefs()){ stopPlaySession(); return; }
    updatePlayTimerDisplay();
  }

  function updatePlayTimerDisplay(){
    const remainingSec = getRemainingSec();
    const m = Math.floor(remainingSec/60), s = remainingSec%60;
    const timerEl = el('playTimer');
    timerEl.textContent = String(m).padStart(2,'0')+':'+String(s).padStart(2,'0');
    timerEl.classList.toggle('play-timer-zero', remainingSec===0);
  }

  function renderPlayOverlay(){
    el('playCard').classList.remove('is-complete');
    const refs = resolvePlaySessionRefs();
    if(!refs) return;
    const { c, it } = refs;
    const sourceEl = el('playTaskSource');
    const combined = !!state.playSession.combined;
    if(combined){
      el('playChecklistName').textContent = '📋 Dailies Backlog';
      el('playProgress').textContent = 'Task '+((state.playSession.log||[]).length+1)+' of '+state.playSession.totalCt;
      sourceEl.textContent = c.name;
      sourceEl.style.display = '';
    } else {
      const doneCt = c.items.filter(i=>i.done).length;
      el('playChecklistName').textContent = c.name;
      el('playProgress').textContent = 'Task '+(doneCt+1)+' of '+c.items.length;
      sourceEl.style.display = 'none';
    }
    // say why a gate item is up, or being moved onto one looks like the ✓ went missing
    const gate = getGateItem(c);
    if(gate && gate.id === it.id && c.items.some(i=>i.id!==it.id && !i.done && !isItemLocked(i))){
      sourceEl.textContent = (combined ? c.name+' · ' : '')+'🔒 Do this first, it unlocks the rest';
      sourceEl.style.display = '';
    }
    el('playTaskText').textContent = it.text;
    const shuffleCt = playShuffleCandidates().length;
    const shuffleBtn = el('playShuffleBtn');
    shuffleBtn.style.display = shuffleCt ? '' : 'none';
    shuffleBtn.title = 'Random task — this one goes back in the pool for later ('+shuffleCt+' other'+(shuffleCt===1?'':'s')+' to pick from)';

    renderPlayBest(it);
    el('playCombo').textContent = tickCombo > 1 ? '×'+tickCombo : '';

    // "checkpoint" bar — how far along the checklist the *current* task belongs to is, so a
    // combined Dailies session shows progress within that sub-checklist as you jump between them
    const clDoneCt = c.items.filter(i=>i.done).length;
    const clPct = c.items.length ? Math.round((clDoneCt/c.items.length)*100) : 0;
    el('playChecklistProgressFill').style.width = clPct+'%';
    el('playChecklistProgressPct').textContent = clPct+'%';

    // overall bar only means something distinct from the checklist bar in a combined session —
    // for a single-checklist Play session it would just duplicate the bar above. Counts every
    // Dailies item that's actually done right now, not just what's been handled this session, so
    // items finished before the session started (or checked off elsewhere mid-session) count too.
    el('playOverallProgressRow').style.display = combined ? 'flex' : 'none';
    if(combined){
      const { done, total } = dailiesOverallProgress();
      const pct = total ? Math.round((done/total)*100) : 0;
      el('playOverallProgressFill').style.width = pct+'%';
      el('playOverallProgressPct').textContent = pct+'%';
    }
    updatePlayTimerDisplay();
  }

  function handlePlayCheck(){
    const refs = resolvePlaySessionRefs();
    if(!refs) return;
    const { c, it } = refs;
    const elapsedSec = Math.round((Date.now() - state.playSession.startedAt)/1000);
    if(!setItemDone(c, it, true)){
      // another item gates this one (it was skipped, or sits later in the list) — switch to it.
      const gate = getGateItem(c);
      if(gate) switchPlayToGate(c, it, gate);
      return;
    }
    const record = notePlayTime(it, elapsedSec);
    renderChecklists(); renderHabits(); updateExpUI();
    advancePlaySession(c, it, { text: it.text, elapsedSec, record, checklistId: c.id });
    setPlayFlash(record ? '⚡ New best: '+fmtPlayDuration(elapsedSec) : '');
    const combo = el('playCombo');
    combo.classList.remove('is-pop'); void combo.offsetWidth; combo.classList.add('is-pop');
  }

  /* ---------- your best time ----------
     Every finished Play task is timed, and the fastest one is shown beside the timer to race. The
     entries are kept (not just the best) so that opting a task out and back in loses nothing. Under
     PLAY_TIME_MIN_SEC is tapping through a list, not doing it, and would set a record nobody could
     beat. `it.untimed` opts one task out: reading and stretching shouldn't be rushed. */
  const PLAY_TIME_MIN_SEC = 10, PLAY_TIMES_CAP = 500;
  function bestPlayTime(it){
    const secs = (state.playTimes||[]).filter(t=> t.itemId === it.id && t.sec >= PLAY_TIME_MIN_SEC).map(t=> t.sec);
    return secs.length ? Math.min(...secs) : null;
  }
  // files the time; true when it beat an earlier one. The save is the caller's next one.
  function notePlayTime(it, sec){
    if(it.untimed || sec < PLAY_TIME_MIN_SEC) return false;
    const best = bestPlayTime(it);
    if(!Array.isArray(state.playTimes)) state.playTimes = [];
    state.playTimes.push({ id: uid(), itemId: it.id, day: localDateStr(new Date()), sec });
    if(state.playTimes.length > PLAY_TIMES_CAP) state.playTimes = state.playTimes.slice(-PLAY_TIMES_CAP);
    return best !== null && sec < best;
  }
  function renderPlayBest(it){
    const best = bestPlayTime(it), box = el('playBest');
    box.innerHTML = it.untimed ? '<span>Not timed</span><button type="button">Time it</button>'
      : best === null ? '' : '<span>Best '+fmtPlayDuration(best)+'</span><button type="button">Don’t time this</button>';
  }
  el('playBest').addEventListener('click', e=>{
    const refs = resolvePlaySessionRefs();
    if(!refs || !e.target.closest('button')) return;
    if(refs.it.untimed) delete refs.it.untimed; else refs.it.untimed = true;
    save(); renderPlayBest(refs.it);
  });
  let playFlashTimer = null;
  function setPlayFlash(text){
    clearTimeout(playFlashTimer);
    el('playFlash').textContent = text;
    if(text) playFlashTimer = setTimeout(()=>{ el('playFlash').textContent = ''; }, 3200);
  }

  // Moves the session onto the gate item, with its own fresh timer, and redraws the card: without
  // the redraw the next ✓ would land on the gate while the old task was still on screen. A combined
  // session puts the refused task back at the front of its queue, since it was already shifted off;
  // a single checklist finds it again by list order.
  function switchPlayToGate(c, it, gate){
    const s = state.playSession;
    if(s.combined){
      const queue = s.queue || [];
      const rest = queue.filter(q=>!(q.checklistId===c.id && q.itemId===gate.id));
      // a gate that was already skipped this session is an extra task on top of the original count
      if(rest.length === queue.length) s.totalCt++;
      s.queue = [{ checklistId: c.id, itemId: it.id }].concat(rest);
    }
    s.itemId = gate.id;
    s.startedAt = Date.now();
    s.durationSec = (gate.durationMin||5)*60;
    save();
    renderPlayOverlay();
  }

  // "come back to this later" — leaves the item undone (no XP, no habit-link change) but
  // tallies it as a skip for the struggling-tasks panel, and moves on to the next task that
  // hasn't already been skipped this session (so skipping doesn't just re-show the same task).
  function handlePlaySkip(){
    const refs = resolvePlaySessionRefs();
    if(!refs) return;
    const { c, it } = refs;
    const elapsedSec = Math.round((Date.now() - state.playSession.startedAt)/1000);
    it.skipCount = (it.skipCount||0) + 1;
    save();
    renderChecklists();
    advancePlaySession(c, it, { text: it.text, elapsedSec, skipped: true, checklistId: c.id }, it.id);
  }

  // "attempted and not accomplished" — unlike Skip, this locks the item (see setItemFailed /
  // isItemLocked) so it can't be redone until the checklist resets or the day rolls over, then
  // advances the same way Skip does.
  function handlePlayFailed(){
    const refs = resolvePlaySessionRefs();
    if(!refs) return;
    const { c, it } = refs;
    const elapsedSec = Math.round((Date.now() - state.playSession.startedAt)/1000);
    setItemFailed(c, it);
    // failing changes what a linked habit shows (😞 mark, and it stops counting as unresolved),
    // so the habits tab has to be rebuilt too, not just the checklist
    renderChecklists(); renderHabits();
    advancePlaySession(c, it, { text: it.text, elapsedSec, failed: true, checklistId: c.id });
  }

  /* 🎲 Shuffle — "I'm stuck on this, give me something else". Unlike Skip it costs nothing: no
     skipCount (so it can't build a gate), no log entry (it isn't a task handled), and the task
     you leave stays in the session — a single checklist puts it on `deferredIds`, which the
     next-task picker reaches only after everything else; a combined session moves it to the
     back of the queue. Gates still hold: an item behind another item's gate is never offered,
     because ✓ on it would just bounce back to the gate. */
  function playItemOpen(c, it){
    if(!c || !it || it.done || isItemLocked(it)) return false;
    const gate = getGateItem(c);
    return !gate || gate.id === it.id;
  }
  // first open, un-skipped item in list order, but anything shuffled away from comes last (in the
  // order it was shuffled away), or finishing the random task would land you straight back on it
  function nextSinglePlayItem(c, skippedIds, deferredIds){
    const open = c.items.filter(i=>!i.done && !isItemLocked(i) && !skippedIds.includes(i.id));
    return open.find(i=>!deferredIds.includes(i.id))
      || deferredIds.map(id=>open.find(i=>i.id===id)).find(Boolean)
      || null;
  }
  function playShuffleCandidates(){
    const refs = resolvePlaySessionRefs();
    if(!refs) return [];
    const s = state.playSession;
    if(s.combined){
      return (s.queue||[]).filter(q=>{
        const c = state.checklists.find(x=>x.id===q.checklistId);
        return playItemOpen(c, c && c.items.find(x=>x.id===q.itemId));
      });
    }
    const skippedIds = s.skippedIds || [];
    return refs.c.items
      .filter(i=>i.id!==refs.it.id && !skippedIds.includes(i.id) && playItemOpen(refs.c, i))
      .map(i=>({ checklistId: refs.c.id, itemId: i.id }));
  }
  function handlePlayShuffle(){
    const refs = resolvePlaySessionRefs();
    if(!refs) return;
    const pool = playShuffleCandidates();
    if(!pool.length) return;
    const pick = pool[Math.floor(Math.random()*pool.length)];
    const c = state.checklists.find(x=>x.id===pick.checklistId);
    const it = c.items.find(x=>x.id===pick.itemId);
    const s = state.playSession;
    if(s.combined){
      const queue = (s.queue||[]).filter(q=>!(q.checklistId===pick.checklistId && q.itemId===pick.itemId));
      queue.push({ checklistId: refs.c.id, itemId: refs.it.id });
      s.queue = queue;
      s.checklistId = c.id;
    } else {
      s.deferredIds = (s.deferredIds||[]).filter(id=>id!==refs.it.id && id!==it.id).concat([refs.it.id]);
    }
    s.itemId = it.id;
    s.startedAt = Date.now();
    s.durationSec = (it.durationMin||5)*60;
    save();
    renderPlayOverlay();
  }

  // shared tail of handlePlayCheck/Skip/Failed — appends the log entry, figures out what's next
  // (another task in the same checklist, the first task of a different checklist in a combined
  // session, or nothing left), and either ends the whole session, pauses on a per-checklist
  // checkpoint recap, or moves straight on to the next task. `skipId`, when given, is recorded in
  // skippedIds so a skipped task isn't immediately re-offered within the same checklist.
  function advancePlaySession(c, it, logEntry, skipId){
    const s = state.playSession;
    const combined = !!s.combined;
    const log = (s.log||[]).concat([logEntry]);
    const sessionStartedAt = s.sessionStartedAt || s.startedAt;
    const skippedIds = skipId ? (s.skippedIds||[]).concat([skipId]) : (s.skippedIds||[]);
    const queue = s.queue;
    const totalCt = s.totalCt;
    const deferredIds = s.deferredIds || [];
    const next = combined
      ? advanceCombinedQueue({ queue })
      : nextSinglePlayItem(c, skippedIds, deferredIds);
    if(!next){
      const totalSec = Math.round((Date.now() - sessionStartedAt)/1000);
      state.playSession = null; save();
      showPlayComplete({ log, totalSec });
      return;
    }
    const nextC = combined ? next.c : c;
    const nextIt = combined ? next.it : next;
    // the recap means "this checklist is finished for this session", so it fires only once none of
    // its items are left in the queue — not merely because the next task is from another checklist,
    // which 🎲 shuffle makes an ordinary thing (it interleaves the queue)
    const movingToNewChecklist = combined && nextC.id !== c.id && !queue.some(q=>q.checklistId === c.id);
    const checklistStartedAt = movingToNewChecklist ? Date.now() : (s.checklistStartedAt || sessionStartedAt);
    state.playSession = combined
      ? { combined: true, checklistId: nextC.id, itemId: nextIt.id, startedAt: Date.now(), durationSec: (nextIt.durationMin||5)*60, sessionStartedAt, checklistStartedAt, log, skippedIds, queue, totalCt }
      : { checklistId: c.id, itemId: nextIt.id, startedAt: Date.now(), durationSec: (nextIt.durationMin||5)*60, sessionStartedAt, log, skippedIds, deferredIds: deferredIds.filter(id=>id!==nextIt.id) };
    save();
    if(movingToNewChecklist){
      // the "This checklist" mini-bar stays visible behind the checkpoint recap, but
      // renderPlayOverlay() (which recomputes it) isn't called again until Continue is
      // pressed — and by then playSession already points at the *next* checklist. Without
      // this, the bar sits at whatever % it was on before the just-finished item, so a
      // checklist that just hit 100% never visibly shows it until the following checklist
      // is already underway.
      const clDoneCt = c.items.filter(i=>i.done).length;
      const clPct = c.items.length ? Math.round((clDoneCt/c.items.length)*100) : 0;
      el('playChecklistProgressFill').style.width = clPct+'%';
      el('playChecklistProgressPct').textContent = clPct+'%';
      const finishedElapsedSec = Math.round((Date.now() - (s.checklistStartedAt || sessionStartedAt))/1000);
      showPlayCheckpoint(c, log, finishedElapsedSec);
    }
    else renderPlayOverlay();
  }

  function showPlayComplete(summary){
    if(playTimerHandle){ clearInterval(playTimerHandle); playTimerHandle = null; }
    el('playBody').style.display = 'none';
    el('playCheckpoint').style.display = 'none';
    el('playProgress').textContent = '';
    el('playComplete').style.display = 'block';
    el('playCard').classList.add('is-complete');
    celebrateChecklistComplete();
    renderPlayCompleteDay();
    if(typeof renderNextUps === 'function') renderNextUps();
    const log = (summary && summary.log) || [];
    const totalSec = (summary && summary.totalSec) || 0;
    const insights = el('playCompleteInsights');
    if(!log.length){ insights.innerHTML = ''; return; }
    insights.innerHTML = '<div class="play-insight-total">Finished in '+fmtPlayDuration(totalSec)+'</div>'
      + '<div class="play-insight-list">'
      + log.map(entry=>'<div class="play-insight-row"><span class="play-insight-task">'+escapeHtml(entry.text)+'</span><span class="play-insight-time'+(entry.failed?' play-insight-failed':entry.skipped?' play-insight-skipped':'')+'">'+(entry.failed?'🚫 Failed':entry.skipped?'⏭ Skipped':(entry.record?'⚡ ':'')+fmtPlayDuration(entry.elapsedSec))+'</span></div>').join('')
      + '</div>';
  }

  // pit-stop recap between checklists in a combined Dailies session — pauses the timer/interval
  // just like showPlayComplete does, but only for the entries logged against the checklist that
  // just finished (matched via the checklistId stamped on each log entry in advancePlaySession)
  function showPlayCheckpoint(finishedChecklist, log, totalSec){
    if(playTimerHandle){ clearInterval(playTimerHandle); playTimerHandle = null; }
    el('playBody').style.display = 'none';
    el('playComplete').style.display = 'none';
    el('playCheckpoint').style.display = 'block';
    celebrateChecklistComplete();
    const entries = log.filter(e=>e.checklistId === finishedChecklist.id);
    const doneCt = entries.filter(e=>!e.skipped && !e.failed).length;
    el('playCheckpointMsg').textContent = '🎉 "'+finishedChecklist.name+'" done!';
    const insights = el('playCheckpointInsights');
    insights.innerHTML = '<div class="play-insight-total">'+doneCt+' of '+entries.length+' tasks done · '+fmtPlayDuration(totalSec||0)+'</div>'
      + '<div class="play-insight-list">'
      + entries.map(entry=>'<div class="play-insight-row"><span class="play-insight-task">'+escapeHtml(entry.text)+'</span><span class="play-insight-time'+(entry.failed?' play-insight-failed':entry.skipped?' play-insight-skipped':'')+'">'+(entry.failed?'🚫 Failed':entry.skipped?'⏭ Skipped':(entry.record?'⚡ ':'')+fmtPlayDuration(entry.elapsedSec))+'</span></div>').join('')
      + '</div>';
  }

  // give the next checklist's first task a fresh timer window starting now, rather than counting
  // down in the background while the checkpoint recap was on screen
  function continueFromPlayCheckpoint(){
    if(!state.playSession) return;
    el('playCheckpoint').style.display = 'none';
    el('playBody').style.display = '';
    const now = Date.now();
    state.playSession.startedAt = now;
    state.playSession.checklistStartedAt = now;
    save();
    renderPlayOverlay();
    if(playTimerHandle) clearInterval(playTimerHandle);
    playTimerHandle = setInterval(tickPlayTimer, 1000);
  }
  el('playCheckpointContinueBtn').addEventListener('click', continueFromPlayCheckpoint);
  el('playCheckpointExitBtn').addEventListener('click', stopPlaySession);

  function stopPlaySession(){
    if(playTimerHandle){ clearInterval(playTimerHandle); playTimerHandle = null; }
    state.playSession = null;
    save();
    setPlayMinimized(false);
    // the music belongs to the session, not the page — it must not outlive the overlay
    if(!focusHoldsMusic()) stopSessionMusic();
    el('playOverlay').style.display = 'none';
    releasePopups('play', dialogOpen()); // the calendar popup a session was started ahead of
  }

  // On startup, reopen the overlay on whatever task was in progress when the app was last
  // closed — the timer picks up from real elapsed time via getRemainingSec(), not a fresh 05:00.
  function resumePlaySessionIfAny(){
    if(!state.playSession) return;
    let refs = resolvePlaySessionRefs();
    if(!refs){
      // checklist gone entirely, or the item was already completed/removed elsewhere (e.g.
      // another device) — fall through to the next undone item (queue, if combined; else the
      // same checklist) if any
      const sessionStartedAt = state.playSession.sessionStartedAt || state.playSession.startedAt;
      const log = state.playSession.log || [];
      if(state.playSession.combined){
        const next = advanceCombinedQueue({ queue: state.playSession.queue });
        if(!next){ state.playSession = null; save(); return; }
        const skippedIds = state.playSession.skippedIds || [];
        state.playSession = { combined: true, checklistId: next.c.id, itemId: next.it.id, startedAt: Date.now(), durationSec: (next.it.durationMin||5)*60, sessionStartedAt, log, skippedIds, queue: state.playSession.queue, totalCt: state.playSession.totalCt };
        save();
      } else {
        const c = state.checklists.find(x=>x.id===state.playSession.checklistId);
        if(!c){ state.playSession = null; save(); return; }
        const skippedIds = state.playSession.skippedIds || [];
        const deferredIds = state.playSession.deferredIds || [];
        const next = nextSinglePlayItem(c, skippedIds, deferredIds);
        if(!next){ state.playSession = null; save(); return; }
        state.playSession = { checklistId: c.id, itemId: next.id, startedAt: Date.now(), durationSec: (next.durationMin||5)*60, sessionStartedAt, log, skippedIds, deferredIds: deferredIds.filter(id=>id!==next.id) };
        save();
      }
    }
    openPlayOverlay(false);
  }

  // Refresh the countdown the instant the tab regains focus, instead of waiting up to 1s for
  // the next interval tick — reinforces that the timer kept running while the tab was hidden.
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState==='visible' && state.playSession) updatePlayTimerDisplay(); });

  el('playXBtn').addEventListener('click', stopPlaySession);
  el('playSkipBtn').addEventListener('click', handlePlaySkip);
  el('playShuffleBtn').addEventListener('click', handlePlayShuffle);
  el('playFailedBtn').addEventListener('click', handlePlayFailed);
  el('playCheckBtn').addEventListener('click', handlePlayCheck);
  el('playCompleteCloseBtn').addEventListener('click', stopPlaySession);
  el('playCard').addEventListener('click', ()=>{ if(playMinimized) setPlayMinimized(false); });
  // clicking the backdrop (outside the card) minimizes instead of doing nothing — only while a
  // session is actually in progress (not on the completion screen, where there's nothing to pin)
  el('playOverlay').addEventListener('click', e=>{
    if(e.target !== el('playOverlay')) return;
    if(!state.playSession || playMinimized) return;
    setPlayMinimized(true);
  });

  // top items across all checklists ranked by "struggle score" — how many times an item has been
  // marked failed in a Play Session (failCount). Skips deliberately don't count — "come back to
  // this later" isn't struggling, it's just deferring. Only items with a nonzero score are
  // included, so a freshly added item never shows up here just for existing.
  function getStrugglingItems(){
    const rows = [];
    state.checklists.forEach(c=>{
      c.items.forEach(it=>{
        const skipCount = it.skipCount||0, failCount = it.failCount||0;
        const score = failCount*2;
        if(score > 0) rows.push({ checklistName: c.name, text: it.text, skipCount, failCount, score });
      });
    });
    rows.sort((a,b)=> b.score - a.score);
    return rows;
  }

  function struggleRowsHtml(rows){
    return rows.map(r=>{
      const reasons = [];
      if(r.failCount>0) reasons.push('failed '+r.failCount+'×');
      return '<div class="struggle-row">'
        + '<span class="struggle-row-task">'+escapeHtml(r.text)+' <span class="struggle-row-checklist">— '+escapeHtml(r.checklistName)+'</span></span>'
        + '<span class="struggle-row-reason">'+escapeHtml(reasons.join(', '))+'</span>'
        + '</div>';
    }).join('');
  }

  function renderStrugglingTasks(){
    const panel = el('strugglingTasksPanel');
    const rows = getStrugglingItems();
    if(!rows.length){ panel.style.display = 'none'; closeStruggleOverlay(); return; }
    panel.style.display = 'flex';
    el('strugglingTasksCount').textContent = rows.length === 1 ? '1 task you’re struggling with' : rows.length+' tasks you’re struggling with';
    el('strugglingTasksOverlayList').innerHTML = struggleRowsHtml(rows);
  }
  function openStruggleOverlay(){
    if(!getStrugglingItems().length) return;
    el('strugglingTasksOverlay').style.display = 'flex';
  }
  function closeStruggleOverlay(){ el('strugglingTasksOverlay').style.display = 'none'; }
  el('strugglingTasksPanel').addEventListener('click', openStruggleOverlay);
  el('strugglingTasksOverlay').addEventListener('click', e=>{ if(e.target === el('strugglingTasksOverlay')) closeStruggleOverlay(); });
  // clears every item's missStreak/skipCount/failCount — the only way to wipe struggle history
  // short of completing/reset-cycling each item individually
  el('struggleResetBtn').addEventListener('click', ()=>{
    if(!window.confirm('Clear struggle history for every task? This resets miss/skip/fail counts to zero.')) return;
    state.checklists.forEach(c=>{
      c.items.forEach(it=>{ it.missStreak = 0; it.skipCount = 0; it.failCount = 0; it.undoCount = 0; });
    });
    save(); renderChecklists();
  });

  // Expanding centers the card on screen (scrollCardIntoCenter, js/core.js). renderChecklists()
  // throws away every card node, so the element has to be re-queried by id — rAF lets the new
  // layout settle before it's measured. Collapsing never scrolls.
  function setChecklistCollapsed(c, collapsed){
    // only one checklist stays open at a time — expanding one minimizes the rest
    if(collapsed) c.collapsed = true;
    else state.checklists.forEach(x=>{ x.collapsed = (x.id !== c.id); });
    save(); renderChecklists();
    if(collapsed) return;
    requestAnimationFrame(()=> scrollCardIntoCenter(checklistListEl.querySelector('.checklist-card[data-checklist-id="'+c.id+'"]')));
  }

  /* The top of the tab: how today's dailies stand, and the one button that works through them. It
     is the top bar's Play (startDailiesPlaySession) under a name that says what it will do, and
     that button is hidden while this one is on screen (styles.css). */
  function renderChecklistToday(){
    const { done, total } = dailiesOverallProgress();
    const box = el('checklistToday');
    box.style.display = total ? '' : 'none';
    if(!total) return;
    const queue = buildDailiesQueue(), next = queue[0];
    let nextTxt = done < total ? 'Nothing left to do today' : 'See you tomorrow'; // the rest were marked failed
    if(next){
      const c = state.checklists.find(x=>x.id===next.checklistId);
      nextTxt = 'Next: '+c.items.find(i=>i.id===next.itemId).text+' · '+c.name;
    }
    // with a day picture chosen the headline is the next piece, and the count goes under it
    const pic = renderDayPicCard(done, total, !!next);
    if(!next) nextTxt = ''; // js/nextup.js says what's next, under the picture
    if(pic && done===total) nextTxt = ''; // "See you tomorrow" is what made a finished day feel gone
    el('checklistTodayCount').textContent = pic ? pic.title : done===total ? 'All '+total+' dailies done' : done+' of '+total+' dailies done';
    el('checklistTodaySub').textContent = pic ? pic.count : '';
    el('checklistTodayNext').textContent = nextTxt;
    el('checklistTodayFill').style.width = Math.round(done/total*100)+'%';
    box.classList.toggle('is-done', done===total);
    const btn = el('checklistStartBtn');
    btn.style.display = next ? '' : 'none';
    btn.textContent = done ? 'Continue' : 'Start';
    if(typeof renderNextUps === 'function') renderNextUps();
  }
  el('checklistStartBtn').addEventListener('click', ()=> startDailiesPlaySession());

  // how much of a list is done, drawn: it took the place of an arrow that read as a second Play
  function checklistRingHtml(done, total){
    if(total && done===total) return '<svg class="chk-ring is-done" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="10"/><path d="M6.700 11.300l3 3 5.600-6.200"/></svg>';
    const len = 2*Math.PI*9;
    return '<svg class="chk-ring" viewBox="0 0 22 22" aria-hidden="true"><circle cx="11" cy="11" r="9"/>'
      + (done ? '<circle class="chk-ring-fill" cx="11" cy="11" r="9" stroke-dasharray="'+(len*done/total).toFixed(1)+' '+len.toFixed(1)+'" transform="rotate(-90 11 11)"/>' : '')+'</svg>';
  }
  const checklistDoneOpen = {}; // subgroups whose finished lists are unfolded; this visit only

  function renderChecklists(){
    applyChecklistResets();
    clearExpiredFailedFlags();
    renderStrugglingTasks();
    renderChecklistToday();
    el('checklistAddRow').classList.toggle('is-needed', !state.checklists.length);
    const list = el('checklistList'); list.innerHTML = '';
    el('checklistEmpty').style.display = state.checklists.length===0 ? 'block' : 'none';

    // group checklists into subgroups (by c.group), preserving overall order; ungrouped items
    // (group === '') render without a header, above any named groups they appear alongside
    const groupOrder = [];
    const groupsMap = {};
    state.checklists.forEach(c=>{
      if(c.resetFreq === undefined) c.resetFreq = 'none';
      if(c.linkedHabitId === undefined) c.linkedHabitId = null;
      if(c.group === undefined) c.group = '';
      const gkey = c.group || '';
      if(!(gkey in groupsMap)){ groupsMap[gkey] = []; groupOrder.push(gkey); }
      groupsMap[gkey].push(c);
    });

    // sub-nav: All + one button per subgroup. Only worth showing once something is actually
    // grouped, so a single ungrouped bucket hides it entirely.
    const navEl = el('checklistGroupNav');
    const hasGroups = groupOrder.some(g=>g);
    if(checklistGroupFilter !== 'all' && !groupOrder.includes(checklistGroupFilter)) checklistGroupFilter = 'all';
    navEl.style.display = hasGroups ? 'flex' : 'none';
    navEl.innerHTML = '';
    if(hasGroups){
      const tabs = [{ key:'all', label:'All', count: state.checklists.length }]
        .concat(groupOrder.map(g=>({ key:g, label: g || 'Ungrouped', count: groupsMap[g].length })));
      tabs.forEach(t=>{
        const btn = document.createElement('button');
        btn.className = 'checklist-group-btn' + (checklistGroupFilter===t.key ? ' active' : '');
        btn.innerHTML = escapeHtml(t.label) + '<span class="checklist-group-btn-count">'+t.count+'</span>';
        btn.addEventListener('click', ()=>{ checklistGroupFilter = t.key; renderChecklists(); });
        navEl.appendChild(btn);
      });
    }

    const shownGroups = checklistGroupFilter === 'all' ? groupOrder : [checklistGroupFilter];
    shownGroups.forEach(gkey=>{
      // in All view the subgroup name still labels each run of cards; filtered views don't need
      // it, the active sub-nav button already says which group you're in
      if(gkey && checklistGroupFilter === 'all'){
        const lbl = document.createElement('div'); lbl.className='finance-group-lbl checklist-group-header';
        lbl.innerHTML = escapeHtml(gkey)+' <span class="checklist-group-count">('+groupsMap[gkey].length+')</span>';
        list.appendChild(lbl);
      }
      // one box per subgroup, a row per list. Finished lists fold away at the bottom of it, except
      // one you have open: ticking its last item mustn't take it out from under your finger.
      const box = document.createElement('div'); box.className = 'list-box'; list.appendChild(box);
      const finished = [];
      groupsMap[gkey].forEach(c=>{
      const card = document.createElement('div'); card.className='checklist-card'+(c.collapsed?' checklist-collapsed':'');
      card.dataset.checklistId = c.id;

      const top = document.createElement('div'); top.className='checklist-top';
      const doneCt = c.items.filter(i=>i.done).length;
      const allItemsDone = c.items.length>0 && doneCt === c.items.length;
      if(allItemsDone) card.classList.add('done');
      // A closed list stays status-only: ring, name, count, play. Subgroup, habit link, reset
      // frequency, rename, reset and delete are rendered solely when it is open.
      const playable = c.items.some(i=>!i.done && !isItemLocked(i));
      const playIco = '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M6.500 4.200v11.600a.7.7 0 001.070.6l9-5.800a.7.7 0 000-1.200l-9-5.800a.7.7 0 00-1.070.6z"/></svg>';
      top.innerHTML = '<span class="drag-handle" draggable="true" title="Drag to reorder">⠿</span>'
        + '<button class="chk-open" type="button" data-act="collapse" aria-expanded="'+(!c.collapsed)+'" title="'+(c.collapsed?'Open':'Close')+'">'+checklistRingHtml(doneCt, c.items.length)+'</button>'
        + '<div class="checklist-name">'+escapeHtml(c.name)+'</div>'
        + '<span class="checklist-count">'+(c.items.length ? doneCt+' of '+c.items.length : 'Empty')+'</span>'
        + (!playable ? '' : c.collapsed
            ? '<button class="chk-play" type="button" data-act="play" title="Play this checklist">'+playIco+'</button>'
            : '<button class="btn btn-primary btn-sm chk-play-open" data-act="play">'+playIco+'Play</button>')
        // everything that configures the list sits on its own line under the title (.checklist-opts)
        + (c.collapsed ? '' :
            '<div class="checklist-opts"><input type="text" class="mini-input checklist-group-input" placeholder="Subgroup…" maxlength="40" value="'+escapeHtml(c.group||'')+'" style="width:112px;flex:none;padding:5px 8px;font-size:13px;" title="Organize this checklist into a subgroup">'
          + '<select class="checklist-habit-link" title="Mark a habit done when this checklist reaches its completion threshold">'
            + '<option value="">🔗 Link a habit…</option>'
            + state.habits.map(h=>'<option value="'+h.id+'" '+(c.linkedHabitId===h.id?'selected':'')+'>🔗 '+escapeHtml(h.name)+'</option>').join('')
          + '</select>'
          + (c.linkedHabitId ? '<input type="number" class="mini-input checklist-habit-threshold" min="1" max="100" step="1" value="'+(c.linkedHabitThreshold||100)+'" style="width:58px;flex:none;padding:5px 6px;font-size:13px;" title="Percentage of items that must be checked off to count towards the linked habit\'s streak">%' : '')
          + '<select class="checklist-freq">' + Object.keys(FREQ_LABELS).map(f=>'<option value="'+f+'" '+(c.resetFreq===f?'selected':'')+'>'+FREQ_LABELS[f]+'</option>').join('') + '</select>'
          + '<span class="checklist-opts-end"><button class="reset-chk-btn" data-act="reset" title="Reset all items now">↺ Reset</button>'
          + '<button class="rename-btn" data-act="rename" title="Rename" aria-label="Rename checklist">✎</button>'
          + '<button class="del-goal">Delete</button></span></div>');
      // set, not interpolated: escapeHtml() leaves double quotes alone
      top.querySelector('.chk-open').setAttribute('aria-label', (c.collapsed?'Open ':'Close ')+c.name);
      if(top.querySelector('.chk-play')) top.querySelector('.chk-play').setAttribute('aria-label', 'Play '+c.name);
      const groupInput = top.querySelector('.checklist-group-input');
      if(groupInput) groupInput.addEventListener('change', e=>{
        c.group = e.target.value.trim(); save(); renderChecklists();
      });
      top.querySelector('[data-act="collapse"]').addEventListener('click', ()=>{ setChecklistCollapsed(c, !c.collapsed); });
      const renameBtn = top.querySelector('[data-act="rename"]');
      if(renameBtn) renameBtn.addEventListener('click', ()=>{
        const nameEl = top.querySelector('.checklist-name');
        if(!nameEl) return; // already renaming: tapping a button doesn't blur the field on an iPhone
        const input = document.createElement('input');
        input.type = 'text'; input.className = 'rename-input'; input.maxLength = 80; input.value = c.name;
        input.style.flex = '1'; input.style.minWidth = '120px';
        nameEl.replaceWith(input);
        input.focus(); input.select();
        const commit = () => {
          const v = input.value.trim();
          if(v) c.name = v;
          save(); renderChecklists();
        };
        input.addEventListener('keydown', e=>{ if(e.key==='Enter') commit(); if(e.key==='Escape') renderChecklists(); });
        input.addEventListener('blur', commit);
      });
      const habitLinkSel = top.querySelector('.checklist-habit-link');
      if(habitLinkSel) habitLinkSel.addEventListener('change', e=>{
        c.linkedHabitId = e.target.value || null;
        syncChecklistHabitLink(c);
        save(); renderChecklists(); renderHabits();
      });
      const habitThresholdInput = top.querySelector('.checklist-habit-threshold');
      if(habitThresholdInput) habitThresholdInput.addEventListener('change', e=>{
        const v = Math.max(1, Math.min(100, parseInt(e.target.value,10) || 100));
        c.linkedHabitThreshold = v;
        syncChecklistHabitLink(c);
        save(); renderChecklists(); renderHabits();
      });
      const freqSel = top.querySelector('.checklist-freq');
      if(freqSel) freqSel.addEventListener('change', e=>{
        c.resetFreq = e.target.value;
        c.lastResetKey = resetKeyFor(c.resetFreq);
        save(); renderChecklists();
      });
      const resetBtn = top.querySelector('[data-act="reset"]');
      if(resetBtn) resetBtn.addEventListener('click', ()=>{
        if(!window.confirm('Reset all items in "'+c.name+'"? This marks every item as not done.')) return;
        c.items.forEach(it=>{ easeUndoCount(it); it.done = false; it.failed = false; });
        save(); renderChecklists(); renderHabits(); updateExpUI();
      });
      const delBtn = top.querySelector('.del-goal');
      if(delBtn) delBtn.addEventListener('click', ()=>{
        if(!window.confirm('Delete checklist "'+c.name+'"? This can\'t be undone.')) return;
        state.checklists = state.checklists.filter(x=>x.id!==c.id); save(); renderChecklists();
      });
      const playBtn = top.querySelector('[data-act="play"]');
      if(playBtn) playBtn.addEventListener('click', ()=> startPlaySession(c));
      // clicking any non-interactive white space on the card (not a button/input/select/drag
      // handle/item-check) toggles minimize/maximize, same as the dedicated collapse button
      card.addEventListener('click', e=>{
        if(e.target.closest('button, input, select, .drag-handle, .sub-check')) return;
        setChecklistCollapsed(c, !c.collapsed);
      });
      card.appendChild(top);

      if(!c.collapsed){
        const itemsWrap = document.createElement('div');
        const gateItem = getGateItem(c);
        c.items.forEach(it=>{
          if(it.durationMin === undefined) it.durationMin = 5;
          const locked = isItemLocked(it);
          const isGate = !!gateItem && gateItem.id === it.id;
          const gated = !!gateItem && gateItem.id !== it.id && !it.done;
          const row = document.createElement('div'); row.className='sub-row'; row.dataset.itemId = it.id;
          if(locked) row.title = 'Failed today — locked until this checklist resets, or day\'s end';
          else if(isGate) row.title = 'Skipped or undone too many times — do this one before anything else in this checklist';
          else if(gated) row.title = 'Blocked until you finish "'+gateItem.text+'" above';
          row.innerHTML = '<span class="drag-handle sub-drag-handle" draggable="true" title="Drag to reorder">⠿</span>'
            + '<div class="sub-check '+(it.done?'checked':'')+(locked?' failed-locked':'')+'">'+(it.done?'✓':locked?'✗':'')+'</div><div class="sub-title '+(it.done?'done':'')+(locked?' failed-locked':'')+(isGate?' gate-item':'')+'">'+(isGate?'🔒 ':'')+escapeHtml(it.text)+'</div>'
            + '<input type="number" class="mini-input sub-duration" min="1" max="180" value="'+it.durationMin+'" title="Minutes for Play timer">'
            + '<button class="sub-del">✕</button>';
          if(gated) row.classList.add('sub-row-gated');
          row.querySelector('.sub-check').addEventListener('click', ()=>{
            if(locked) return;
            const wasAllDone = c.items.length>0 && c.items.every(i=>i.done);
            const ok = setItemDone(c, it, !it.done);
            if(!ok){
              row.classList.remove('gate-shake'); void row.offsetWidth; row.classList.add('gate-shake');
              const gateRow = itemsWrap.querySelector('.sub-row[data-item-id="'+gateItem.id+'"]');
              if(gateRow){ gateRow.classList.remove('gate-shake'); void gateRow.offsetWidth; gateRow.classList.add('gate-shake'); }
              return;
            }
            const isAllDoneNow = c.items.length>0 && c.items.every(i=>i.done);
            if(!wasAllDone && isAllDoneNow) celebrateChecklistComplete();
            renderChecklists(); renderHabits(); updateExpUI();
            // the card with the new piece is usually scrolled away by the time the last box is ticked
            if(it.done && (c.group||'').trim().toLowerCase() === 'dailies' && dayPicEarnedToday()) openDayPicSheet('view', true);
          });
          row.querySelector('.sub-duration').addEventListener('change', e=>{
            let v = parseInt(e.target.value, 10);
            if(!v || v<1) v = 1; if(v>180) v = 180;
            it.durationMin = v; e.target.value = v; save();
          });
          row.querySelector('.sub-del').addEventListener('click', ()=>{
            if(it.done) state.checklistExp = Math.max(0, (state.checklistExp||0) - CHECKLIST_ITEM_EXP);
            c.items=c.items.filter(x=>x.id!==it.id); save(); renderChecklists(); updateExpUI();
          });
          itemsWrap.appendChild(row);
        });
        // drag-to-reorder items within this checklist — delegated over this checklist's itemsWrap
        itemsWrap.addEventListener('dragstart', e=>{
          const handle = e.target.closest('.sub-drag-handle');
          if(!handle) return;
          const row = handle.closest('.sub-row');
          draggedChecklistItemId = row ? row.dataset.itemId : null;
          e.dataTransfer.effectAllowed = 'move';
        });
        itemsWrap.addEventListener('dragover', e=>{
          if(!draggedChecklistItemId) return;
          e.preventDefault();
          const overRow = e.target.closest('.sub-row');
          itemsWrap.querySelectorAll('.sub-row.drag-over').forEach(r=>r.classList.remove('drag-over'));
          if(overRow && overRow.dataset.itemId !== draggedChecklistItemId) overRow.classList.add('drag-over');
        });
        itemsWrap.addEventListener('drop', e=>{
          if(!draggedChecklistItemId) return;
          e.preventDefault();
          itemsWrap.querySelectorAll('.sub-row.drag-over').forEach(r=>r.classList.remove('drag-over'));
          const overRow = e.target.closest('.sub-row');
          const toId = overRow ? overRow.dataset.itemId : null;
          const fromId = draggedChecklistItemId; draggedChecklistItemId = null;
          if(!toId || toId === fromId) return;
          const fromIdx = c.items.findIndex(x=>x.id===fromId);
          const toIdx = c.items.findIndex(x=>x.id===toId);
          if(fromIdx<0 || toIdx<0) return;
          const [moved] = c.items.splice(fromIdx,1);
          c.items.splice(toIdx,0,moved);
          save(); renderChecklists();
        });
        itemsWrap.addEventListener('dragend', ()=>{
          draggedChecklistItemId = null;
          itemsWrap.querySelectorAll('.sub-row.drag-over').forEach(r=>r.classList.remove('drag-over'));
        });
        card.appendChild(itemsWrap);

        const addRow = document.createElement('div'); addRow.className='add-sub-row';
        addRow.innerHTML = '<input type="text" class="mini-input" placeholder="Add an item..." maxlength="100"><button>+</button>';
        const itemInput = addRow.querySelector('input');
        const doAddItem = () => {
          const v=itemInput.value.trim(); if(!v) return;
          c.items.push({id:uid(), text:v, done:false, durationMin:5});
          save(); renderChecklists();
          // renderChecklists() rebuilds the DOM, so re-find and re-focus this checklist's input
          // to let the user keep adding items just by pressing Enter
          const freshInput = list.querySelector('.checklist-card[data-checklist-id="'+c.id+'"] .mini-input');
          if(freshInput) freshInput.focus();
        };
        addRow.querySelector('button').addEventListener('click', doAddItem);
        itemInput.addEventListener('keydown', e=>{ if(e.key==='Enter'){ e.preventDefault(); doAddItem(); } });
        card.appendChild(addRow);
      }

      (allItemsDone && c.collapsed ? finished : { push: n=> box.appendChild(n) }).push(card);
      }); // end groupsMap[gkey].forEach
      if(finished.length){
        const open = !!checklistDoneOpen[gkey];
        const fold = document.createElement('button');
        fold.type = 'button'; fold.className = 'chk-finished'; fold.setAttribute('aria-expanded', open);
        fold.innerHTML = checklistRingHtml(1, 1)+'<span>'+finished.length+' finished</span>'
          + '<svg class="chk-finished-arrow" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 7.500l5 5 5-5"/></svg>';
        fold.addEventListener('click', ()=>{ checklistDoneOpen[gkey] = !open; renderChecklists(); });
        box.appendChild(fold);
        if(open) finished.forEach(n=> box.appendChild(n));
      }
    }); // end groupOrder.forEach
  }
  function addChecklist(){
    const input = el('newChecklistInput'); const v = input.value.trim();
    if(!v) return;
    const c = { id:uid(), name:v, resetFreq:'none', lastResetKey:null, group:'', items:[] };
    state.checklists.push(c);
    input.value='';
    setAddRowOpen('checklistAddToggle', 'checklistAddRow', false);
    checklistGroupFilter = 'all'; // it has no subgroup yet, so any other filter would hide it
    setChecklistCollapsed(c, false); // saves, redraws and brings it into view, ready for its items
  }
  wireAddRow('checklistAddToggle', 'checklistAddRow');
  el('addChecklistBtn').addEventListener('click', addChecklist);
  el('newChecklistInput').addEventListener('keydown', e=>{ if(e.key==='Enter') addChecklist(); });

