  /* ================= FOCUS ROOM =================
     One goal, one timer, your music, full screen, for as long as the work takes. README, "Staying
     power": this is where time in the app is supposed to come from.

     The goal's photo starts blurred and sharpens as the minutes pass. Each finished block goes into
     state.focusLog ({ id, goalId, day, min }); stopping early keeps the minutes you did. XP is counted
     from that log (activityByDay(), js/goals.js), 1 for every 5 minutes.

     A RUNNING BLOCK LIVES IN THIS DEVICE'S localStorage, not in state: it is one device's timer, and a
     block that ends must be filed once, not by every device that is open. The time left comes from the
     clock, so closing the app doesn't stop it, and a block that ran out while the app was shut is filed
     on the next open. The record's id is the block's, which is what stops it being filed twice.

     Hide shrinks the room to a pill and leaves the app usable. #playMusic, the session music strip, is
     MOVED in here while a block runs, always before the player starts: moving an iframe reloads it.
     focusHoldsMusic() keeps a Play session from starting or stopping it meanwhile. */
  const FOCUS_KEY = 'p25-focus', FOCUS_LENGTHS = [25, 50, 90], FOCUS_BREAK_MS = 5*60*1000;
  let focusNow = null;       // { id, goalId, min, ran, at, phase:'work'|'break' } — at: 0 while paused
  let focusSetup = { goalId: '', min: 25 };
  let focusTimer = null, focusMin = false, focusLast = null, focusWake = null, focusReturn = null, focusMusicHome = null;

  /* ---------- the numbers ---------- */
  const focusMinutes = test => (state.focusLog||[]).reduce((s,b)=> s + (!test || test(b) ? b.min||0 : 0), 0);
  const fmtFocusMin = m => m < 60 ? Math.round(m) + 'm' : Math.floor(m/60) + 'h ' + String(Math.round(m%60)).padStart(2,'0') + 'm';
  const focusOpenGoals = ()=> state.goals.filter(g=> goalProgress(g) < 100 && !isGoalLocked(g));
  // the goal in progress that has waited longest, or null with none
  function focusGoalPick(){
    return focusOpenGoals().filter(g=> g.workingOn).sort((a,b)=> (a.updatedAt||0) - (b.updatedAt||0))[0] || null;
  }
  const focusRunning = ()=> !!focusNow && focusNow.phase === 'work' && focusNow.at > 0;
  const focusHoldsMusic = ()=> !!focusNow;
  const focusTotal = ()=> focusNow.phase === 'break' ? FOCUS_BREAK_MS : focusNow.min*60000;
  const focusElapsed = ()=> Math.min(focusTotal(), focusNow.ran + (focusNow.at ? Date.now() - focusNow.at : 0));
  function fmtFocusClock(ms){ const s = Math.ceil(ms/1000); return String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0'); }
  function keepFocus(){
    try{ if(focusNow) localStorage.setItem(FOCUS_KEY, JSON.stringify(focusNow)); else localStorage.removeItem(FOCUS_KEY); }catch(e){}
  }

  /* ---------- opening ---------- */
  function openFocusRoom(goalId){
    if(!appCanWrite()) return;
    if(!focusNow){
      const pick = goalId ? state.goals.find(g=> g.id === goalId) : focusGoalPick();
      focusSetup.goalId = pick ? pick.id : '';
      focusLast = null;
    }
    const overlay = el('focusOverlay');
    if(!overlay.firstChild){
      overlay.innerHTML = '<div class="focus-bg" aria-hidden="true"><img alt=""></div>'
        + '<div class="focus-in"><div class="focus-top"><b>Focus room</b><button type="button" class="btn btn-ghost btn-sm" data-focus="hide"></button></div>'
        + '<div class="focus-body" id="focusBody"></div><div id="focusMusicSlot"></div></div>';
      overlay.querySelector('img').addEventListener('error', e=>{ e.target.style.display = 'none'; });
    }
    if(overlay.style.display === 'none'){ focusReturn = document.activeElement; overlay.style.display = ''; }
    setFocusMin(false);
    drawFocus();
    const first = el('focusBody').querySelector('button, select');
    if(first) first.focus({ preventScroll:true });
  }
  function setFocusMin(on){
    focusMin = on;
    const o = el('focusOverlay');
    o.classList.toggle('is-min', on);
    o.setAttribute('aria-modal', String(!on));
    document.body.classList.toggle('focus-open', !on && o.style.display !== 'none');
  }
  // out of the room. A running block is only hidden; nothing but Stop ends it.
  function closeFocusRoom(){
    if(focusNow){ setFocusMin(true); drawFocus(); return; }
    el('focusOverlay').style.display = 'none';
    setFocusMin(false);
    renderFocusEntry();
    if(focusReturn && document.contains(focusReturn)) focusReturn.focus({ preventScroll:true });
    focusReturn = null;
  }

  /* ---------- running ---------- */
  function startFocus(){
    focusNow = { id: uid(), goalId: focusSetup.goalId, min: focusSetup.min, ran: 0, at: Date.now(), phase: 'work' };
    focusLast = null;
    keepFocus(); takeFocusMusic(true); runFocusTimer(); drawFocus();
  }
  function takeFocusMusic(fromGesture){
    const strip = el('playMusic');
    if(strip.closest('#focusOverlay') || state.playSession) return; // a Play session has it, and keeps it
    focusMusicHome = strip.nextSibling;
    el('focusMusicSlot').appendChild(strip);
    startSessionMusic(fromGesture);
  }
  function returnFocusMusic(){
    const strip = el('playMusic');
    if(!strip.closest('#focusOverlay')) return;
    stopSessionMusic();
    el('playCard').insertBefore(strip, focusMusicHome && focusMusicHome.parentNode === el('playCard') ? focusMusicHome : null);
  }
  function runFocusTimer(){
    clearInterval(focusTimer);
    focusTimer = setInterval(tickFocus, 1000);
    holdFocusAwake();
  }
  // so the phone doesn't sleep in the middle of a block, where the browser offers it
  function holdFocusAwake(){
    if(!focusRunning() || focusWake || !navigator.wakeLock || document.visibilityState !== 'visible') return;
    navigator.wakeLock.request('screen').then(w=>{
      if(!focusRunning()){ w.release(); return; }
      focusWake = w; w.addEventListener('release', ()=>{ focusWake = null; });
    }).catch(()=>{});
  }
  function letFocusSleep(){ if(focusWake){ focusWake.release().catch(()=>{}); focusWake = null; } }
  document.addEventListener('visibilitychange', ()=>{ if(document.visibilityState === 'visible' && focusNow){ tickFocus(); holdFocusAwake(); } });

  function tickFocus(){
    if(!focusNow) return;
    if(focusElapsed() < focusTotal()) return paintFocus();
    if(focusNow.phase === 'break'){ endFocusBreak(); return; }
    const endedAt = focusNow.at + (focusTotal() - focusNow.ran), late = Date.now() - endedAt;
    fileFocus(focusNow.min, endedAt);
    fireConfettiBurst(); playCelebrateChime();
    // back long after it ran out: the break is over too
    if(late > FOCUS_BREAK_MS){ endFocusBreak(); return; }
    focusNow = Object.assign({}, focusNow, { phase:'break', ran: 0, at: endedAt });
    keepFocus(); letFocusSleep(); drawFocus();
  }
  function fileFocus(min, endedAt){
    if(min < 1 || (state.focusLog||[]).some(b=> b.id === focusNow.id)) return;
    if(!Array.isArray(state.focusLog)) state.focusLog = [];
    state.focusLog.push({ id: focusNow.id, goalId: focusNow.goalId, day: localDateStr(new Date(endedAt)), min });
    focusLast = { goalId: focusNow.goalId, min };
    const g = state.goals.find(x=> x.id === focusNow.goalId);
    if(g) touchGoal(g); // time on a goal is what "nothing logged today" was asking for
    save(); renderGoals();
  }
  function stopFocus(){
    const min = Math.floor(focusElapsed()/60000);
    if(focusNow.phase === 'work') fileFocus(min, Date.now());
    endFocusBreak();
  }
  function endFocusBreak(){
    clearInterval(focusTimer); letFocusSleep();
    returnFocusMusic();
    focusNow = null; keepFocus();
    if(!focusLast){ closeFocusRoom(); return; }  // stopped inside the first minute: nothing to show
    drawFocus();
  }
  function pauseFocus(){
    if(focusNow.at){ focusNow.ran = focusElapsed(); focusNow.at = 0; letFocusSleep(); }
    else { focusNow.at = Date.now(); holdFocusAwake(); }
    keepFocus(); drawFocus();
  }
  // from load(), after the first render
  function resumeFocusIfAny(){
    if(!appCanWrite()) return;
    let kept = null;
    try{ kept = JSON.parse(localStorage.getItem(FOCUS_KEY)); }catch(e){}
    if(!kept || !kept.id || !(kept.min > 0) || (state.focusLog||[]).some(b=> b.id === kept.id && kept.phase === 'work')){ focusNow = null; keepFocus(); return; }
    focusNow = kept;
    openFocusRoom();
    takeFocusMusic(false);
    if(focusElapsed() < focusTotal()) closeFocusRoom(); // still going: a pill, not a takeover on open
    runFocusTimer(); tickFocus();
  }

  /* ---------- drawing ---------- */
  function focusPhoto(){
    if(focusNow && focusNow.phase === 'break' && !state.motivation.pin){
      const pool = state.motivation.categories.filter(c=> !c.pin).flatMap(c=> c.images).filter(i=> i.url && !i.videoUrl);
      if(pool.length) return pool[parseInt(focusNow.id, 36) % pool.length].url;
    }
    const id = focusNow ? focusNow.goalId : focusLast ? focusLast.goalId : focusSetup.goalId;
    const g = state.goals.find(x=> x.id === id), pic = dayPicCurrent();
    // the day picture is only used once it is whole: a look at it here would give away its covers
    return g && g.imageUrl ? g.imageUrl : pic && dayPicOpenCount(pic) >= DAY_PIC_PIECES ? pic.url : '';
  }
  function drawFocus(){
    const o = el('focusOverlay'), body = el('focusBody');
    if(!body) return;
    const img = o.querySelector('.focus-bg img'), url = focusPhoto();
    img.style.display = url ? '' : 'none';
    if(url && img.getAttribute('src') !== url) img.src = url;
    o.querySelector('[data-focus="hide"]').textContent = focusNow ? 'Hide' : 'Close';
    o.classList.toggle('is-running', !!focusNow);
    const goal = id => state.goals.find(g=> g.id === id);
    if(focusNow && focusNow.phase === 'work'){
      const g = goal(focusNow.goalId), step = g && g.subtasks.find(s=> !s.done);
      body.innerHTML = '<div class="focus-goal">' + escapeHtml(g ? g.title : 'Focus') + '</div>'
        + (step ? '<div class="focus-step">Next step: ' + escapeHtml(step.title) + '</div>' : '')
        + '<div class="focus-time" id="focusTime" role="timer"></div>'
        + '<div class="focus-bar"><i id="focusFill"></i></div><div class="focus-xp" id="focusXp"></div>'
        + '<div class="focus-acts"><button type="button" class="btn btn-ghost" data-focus="pause">' + (focusNow.at ? 'Pause' : 'Resume') + '</button>'
        + '<button type="button" class="btn btn-ghost" data-focus="stop">Stop and keep the time</button></div>';
    } else if(focusNow){
      const q = buildDailiesQueue().map(x=>{ const c = state.checklists.find(k=> k.id === x.checklistId); return { c, it: c.items.find(i=> i.id === x.itemId) }; })
        .find(x=> (x.it.durationMin||5) <= 5 && playItemOpen(x.c, x.it));
      const m = state.mantras.length ? state.mantras[parseInt(focusNow.id, 36) % state.mantras.length].text : '';
      body.innerHTML = '<div class="focus-goal">Break</div><div class="focus-step">' + fmtFocusMin(focusLast ? focusLast.min : focusNow.min) + ' done</div>'
        + '<div class="focus-time" id="focusTime" role="timer"></div>'
        + (q ? '<div class="focus-daily"><span>A quick daily: <b>' + escapeHtml(q.it.text) + '</b></span><button type="button" class="btn btn-primary btn-sm" data-focus-tick="' + q.it.id + '">Done</button></div>'
             : m ? '<p class="focus-mantra">' + escapeHtml(m) + '</p>' : '')
        + '<div class="focus-acts"><button type="button" class="btn btn-primary" data-focus="again">Go again</button>'
        + '<button type="button" class="btn btn-ghost" data-focus="stop">Finish</button></div>';
    } else if(focusLast){
      const g = goal(focusLast.goalId);
      body.innerHTML = '<div class="focus-goal">' + fmtFocusMin(focusLast.min) + ' of focus</div>'
        + '<div class="focus-step">' + (g ? fmtFocusMin(focusMinutes(b=> b.goalId === g.id)) + ' on ' + escapeHtml(g.title) + ' so far' : fmtFocusMin(focusMinutes()) + ' so far') + '</div>'
        + '<div class="lvl-strip" data-level-strip></div>'
        + '<div class="focus-acts"><button type="button" class="btn btn-ghost" data-focus="setup">Another block</button></div>'
        + '<div class="next-up" data-next-up="focus"></div>';
      renderLevelStrips(); renderNextUps();
    } else {
      const goals = focusOpenGoals().sort((a,b)=> (b.workingOn?1:0) - (a.workingOn?1:0));
      body.innerHTML = '<label class="focus-pick"><span>What are you working on?</span><select id="focusGoal"><option value="">No goal, just the timer</option>'
        + goals.map(g=> '<option value="' + g.id + '"' + (g.id === focusSetup.goalId ? ' selected' : '') + '>' + escapeHtml(g.title) + '</option>').join('') + '</select></label>'
        + '<div class="focus-lens" role="group" aria-label="How long">' + FOCUS_LENGTHS.map(n=> '<button type="button" data-focus-len="' + n + '" aria-pressed="' + (n === focusSetup.min) + '"><b>' + n + '</b> min</button>').join('') + '</div>'
        + (state.playSession ? '<p class="focus-step">Finish or exit your Play session first.</p>' : '')
        + '<div class="focus-acts"><button type="button" class="btn btn-primary focus-start" data-focus="start"' + (state.playSession ? ' disabled' : '') + '>Start</button></div>'
        + (state.focusLog.length ? '<div class="focus-xp">' + fmtFocusMin(focusMinutes(b=> b.day === localDateStr(new Date()))) + ' today · ' + fmtFocusMin(focusMinutes()) + ' in all</div>' : '');
    }
    el('playMusic').style.visibility = '';
    paintFocus();
    renderFocusEntry();
  }
  // every second: numbers and the photo only, never the markup
  function paintFocus(){
    const o = el('focusOverlay'), img = o.querySelector('.focus-bg img');
    if(!img) return;
    if(!focusNow){ img.style.filter = focusLast ? 'none' : 'blur(26px)'; return; }
    const at = focusElapsed(), total = focusTotal(), left = fmtFocusClock(total - at);
    if(el('focusTime')) el('focusTime').textContent = left;
    renderFocusEntry(left);
    if(focusNow.phase === 'break'){ img.style.filter = 'none'; return; }
    img.style.filter = 'blur(' + (26*(1 - at/total)).toFixed(1) + 'px)';
    el('focusFill').style.width = (at/total*100).toFixed(2) + '%';
    const before = focusMinutes(b=> b.day === localDateStr(new Date())), step = m => Math.min(LOG_EXP_CAP.focus, Math.floor(m/5));
    const xp = step(before + at/60000) - step(before);
    el('focusXp').textContent = !focusNow.at ? 'Paused' : step(before) >= LOG_EXP_CAP.focus ? 'Today’s focus XP is all earned' : xp ? '+' + xp + ' XP' : 'First XP at 5 minutes';
  }
  // the ways in: the phone's top bar once Play has nothing left to play, and the button on Goals
  function renderFocusEntry(left){
    const b = el('focusTopBtn'), can = appCanWrite();
    const show = can && (focusNow ? !focusMin : !buildDailiesQueue().length); // hidden, the pill has the time
    b.style.display = show ? '' : 'none';
    b.textContent = focusNow ? (left || fmtFocusClock(focusTotal() - focusElapsed())) : 'Focus';
    el('focusEnterBtn').style.display = can ? '' : 'none';
  }
  function focusGoalRow(g){
    if(!appCanWrite() || goalProgress(g) === 100) return null;
    const min = focusMinutes(b=> b.goalId === g.id), row = document.createElement('div');
    row.className = 'focus-row';
    row.innerHTML = '<span>' + (min ? '<b>' + fmtFocusMin(min) + '</b> of focus so far' : 'No focus time yet') + '</span><button type="button" class="btn btn-ghost btn-sm">Focus on this</button>';
    row.querySelector('button').addEventListener('click', ()=>{ closeGoalModal(); openFocusRoom(g.id); });
    return row;
  }

  el('focusTopBtn').addEventListener('click', ()=> openFocusRoom());
  el('focusEnterBtn').addEventListener('click', ()=> openFocusRoom());
  el('focusOverlay').addEventListener('change', e=>{ if(e.target.id === 'focusGoal'){ focusSetup.goalId = e.target.value; drawFocus(); el('focusGoal').focus({ preventScroll:true }); } });
  el('focusOverlay').addEventListener('click', e=>{
    if(focusMin){ setFocusMin(false); drawFocus(); return; } // the pill: any tap opens it again
    const len = e.target.closest('[data-focus-len]'), tick = e.target.closest('[data-focus-tick]'), b = e.target.closest('[data-focus]');
    if(len){ focusSetup.min = Number(len.dataset.focusLen); drawFocus(); el('focusBody').querySelector('[data-focus-len="' + focusSetup.min + '"]').focus({ preventScroll:true }); return; }
    if(tick){
      const c = state.checklists.find(x=> x.items.some(i=> i.id === tick.dataset.focusTick)), it = c && c.items.find(i=> i.id === tick.dataset.focusTick);
      if(it) setItemDone(c, it, true);
      renderChecklists(); renderHabits(); updateExpUI(); drawFocus(); return;
    }
    if(!b) return;
    const act = b.dataset.focus;
    if(act === 'hide') closeFocusRoom();
    else if(act === 'start') startFocus();
    else if(act === 'pause') pauseFocus();
    else if(act === 'stop') stopFocus();
    else if(act === 'setup'){ focusLast = null; drawFocus(); }
    else if(act === 'again'){ // the music carries straight on
      focusNow = { id: uid(), goalId: focusNow.goalId, min: focusNow.min, ran: 0, at: Date.now(), phase: 'work' };
      keepFocus(); holdFocusAwake(); drawFocus();
    }
  });
  document.addEventListener('keydown', e=>{
    if(e.key !== 'Escape' || focusMin || el('focusOverlay').style.display === 'none' || dialogOpen()) return;
    closeFocusRoom();
  });
