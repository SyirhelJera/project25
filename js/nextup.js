  /* ================= WHAT'S NEXT =================
     Every ending offers one good next thing instead of a Close button: the finish screen of a Play
     session, today's card once the dailies are done, the day picture when a piece opens, and the end
     of a focus block. README, "Staying power".

     A card is any element with data-next-up; renderNextUps() fills them all. nextUpFind() decides what
     to offer, first match wins. "Done for today" ends it for the rest of the day and asks for
     tomorrow's first task instead, which the morning's popup then opens with. Past the bedtime goal
     (Fitness > Sleep) that question is the only thing offered: nothing here may keep you up. */

  const NEXT_REST_KEY = 'p25-next-rest'; // this device: the day "Done for today" was pressed
  const NIGHT_ENDS = 5; // hours before this belong to the night before
  function nextUpResting(){ try{ return localStorage.getItem(NEXT_REST_KEY) === firstMoveDay(); }catch(e){ return false; } }

  function pastBedtime(d){
    const goal = (state.fitness || {}).sleepBedGoal;
    if(!/^\d{2}:\d{2}$/.test(goal || '')) return false;
    d = d || new Date();
    const mins = d.getHours()*60 + d.getMinutes(), bed = Number(goal.slice(0,2))*60 + Number(goal.slice(3));
    const night = NIGHT_ENDS*60;
    return bed >= 720 ? mins >= bed || mins < night : mins >= bed && mins < night;
  }

  /* ---------- the candidates ---------- */
  function nextUpFind(){
    const today = localDateStr(new Date());
    const queue = buildDailiesQueue();
    if(queue.length){
      const c = state.checklists.find(x=> x.id === queue[0].checklistId), it = c.items.find(i=> i.id === queue[0].itemId);
      return { title: it.text, sub: (queue.length === 1 ? 'Your last daily' : queue.length + ' dailies left') + ' · ' + (it.durationMin||5) + ' min', act:'Start',
        go: ()=>{
          holdPopups('next'); nextUpLeave(''); holdPopups('play'); popupHolds.delete('next'); // the calendar still waits its turn
          startDailiesPlaySession();
        } };
    }
    const openSubs = g => g.subtasks.filter(s=> !s.done);
    const goalCard = (g, sub)=>{
      const next = openSubs(g)[0];
      return { title: next ? next.title : g.title, sub: next ? g.title + ' · ' + sub : sub, act:'Open goal',
        go: ()=> nextUpLeave('goals', ()=> openGoalModal(g)),
        done: ()=>{ const now = state.goals.find(x=> x.id === g.id); return !now || (next ? !now.subtasks.some(s=> s.id === next.id && !s.done) : localDateStr(new Date(now.updatedAt||0)) === today); } };
    };
    if(!insTabHidden('goals')){
      const untouched = goalsNeedingAttention().sort((a,b)=> (a.updatedAt||0) - (b.updatedAt||0))[0];
      if(untouched) return goalCard(untouched, 'not touched today');
      const nearly = state.goals.find(g=> goalProgress(g) < 100 && !isGoalLocked(g) && g.subtasks.length && openSubs(g).length === 1);
      if(nearly) return goalCard(nearly, 'one step from finished');
    }
    const fit = state.fitness || {};
    if(!insTabHidden('fitness')){
      if((fit.weightLog||[]).length && !fit.weightLog.some(e=> e.date === today))
        return { title:'Log today’s weight', sub:'Takes a tap or two', act:'Log it', go: ()=> nextUpLeave('fitness'), done: ()=> state.fitness.weightLog.some(e=> e.date === today) };
      if((fit.foodLog||[]).length && new Date().getHours() >= 11 && !fit.foodLog.some(e=> e.date === today))
        return { title:'Log what you ate today', sub:'Nothing logged yet', act:'Log it', go: ()=> nextUpLeave('fitness', ()=> showFitnessSubTab('food')), done: ()=> state.fitness.foodLog.some(e=> e.date === today) };
    }
    const waiting = (state.jobs||[]).filter(j=> j.status === 'prospect');
    if(!insTabHidden('jobs') && waiting.length){
      const j = waiting.slice().sort((a,b)=> (a.createdAt||0) - (b.createdAt||0))[0];
      return { title:'Apply to ' + j.company, sub: waiting.length === 1 ? 'Your one waiting prospect' : 'The longest waiting of ' + waiting.length, act:'Open it',
        go: ()=> nextUpLeave('jobs', ()=> openJobDetail(j.id)), done: ()=>{ const n = state.jobs.find(x=> x.id === j.id); return !n || n.status !== 'prospect'; } };
    }
    const g = focusGoalPick();
    if(g && focusMinutes(b=> b.day === today) < 25)
      return { title:'25 minutes on ' + g.title, sub:'In the Focus room, worth 5 XP', act:'Set it up', go: ()=>{ nextUpLeave(''); openFocusRoom(g.id); } };
    return null;
  }

  // closes whatever the card was in, then goes to a tab the way nav.js does it
  function nextUpLeave(tab, after){
    if(tab) releasePopups('play', true); // you're going somewhere, so nothing should open on top of it
    if(el('playOverlay').style.display !== 'none') stopPlaySession();
    closeDayPicSheet(); closeGoalModal();
    if(!focusNow) closeFocusRoom();
    if(tab || popupHolds.has('next')) closeRecap();
    if(tab) insGoTo(tab);
    if(tab && after) afterNavPaint(after);
  }

  /* ---------- the chain ----------
     A suggestion you took is watched until it is done (js/trophies.js checks after every save); then
     the next one is offered where you are, so one thing leads to another without going back. */
  let nextUpTaken = null;
  function checkNextUpChain(){
    if(!nextUpTaken || !nextUpTaken.done()) return;
    nextUpTaken = null;
    if(nextUpResting() || pastBedtime()) return;
    const n = nextUpFind();
    if(n) showEarned({ icon:'✓', title:'Done. Next: ' + n.title, sub:n.sub, act:n.act, go: ()=> takeNextUp(n) });
  }
  function takeNextUp(n){ nextUpTaken = n.done ? n : null; n.go(); }

  /* ---------- tomorrow's first move ---------- */
  // the day being picked for: after midnight and before NIGHT_ENDS, the one you are about to wake up to
  function firstMoveDay(){
    const d = new Date();
    if(d.getHours() >= NIGHT_ENDS) d.setDate(d.getDate()+1);
    return localDateStr(d);
  }
  // { itemId, text } while today's pick is still there to be done
  function firstMoveToday(){
    const f = state.firstMove;
    if(!f || f.day !== localDateStr(new Date())) return null;
    const c = state.checklists.find(x=> x.items.some(i=> i.id === f.itemId));
    const it = c && c.items.find(i=> i.id === f.itemId);
    return it && !it.done && !isItemLocked(it) ? { itemId: it.id, text: it.text } : null;
  }
  // the first of each daily list, then the ones that keep slipping: four is a choice, twelve is a list
  function firstMoveChoices(){
    const lists = state.checklists.filter(c=> (c.group||'').trim().toLowerCase() === 'dailies' && c.items.length);
    const slipping = lists.flatMap(c=> c.items).filter(i=> i.missStreak > 0).sort((a,b)=> b.missStreak - a.missStreak);
    return [...new Set(lists.map(c=> c.items[0]).slice(0, 2).concat(slipping, lists.flatMap(c=> c.items)))].slice(0, 4);
  }
  function pickFirstMove(itemId){
    const it = state.checklists.flatMap(c=> c.items).find(i=> i.id === itemId);
    if(!it) return;
    state.firstMove = { day: firstMoveDay(), itemId, text: it.text };
    save(); renderNextUps();
  }

  /* ---------- the card ---------- */
  let nextUpShown = null; // what the cards on screen are offering
  function nextUpHtml(where){
    const close = where === 'today' ? '' : '<button type="button" class="btn btn-ghost" data-next="close">Close</button>';
    if(!nextUpResting() && !pastBedtime()){
      nextUpShown = nextUpFind();
      if(nextUpShown) return '<div class="next-up-lbl">What’s next</div><b class="next-up-title">' + escapeHtml(nextUpShown.title) + '</b>'
        + '<div class="next-up-sub">' + escapeHtml(nextUpShown.sub) + '</div>'
        + '<div class="next-up-acts"><button type="button" class="btn btn-primary" data-next="go">' + nextUpShown.act + '</button>'
        + '<button type="button" class="btn btn-ghost" data-next="rest">Done for today</button></div>';
    }
    nextUpShown = null;
    const picked = state.firstMove && state.firstMove.day === firstMoveDay() ? state.firstMove : null;
    const soon = new Date().getHours() < NIGHT_ENDS;
    if(picked) return '<div class="next-up-lbl">' + (soon ? 'When you wake up' : 'Tomorrow') + '</div><b class="next-up-title">' + escapeHtml(picked.text) + ' comes first</b>'
      + '<div class="next-up-acts">' + close + '<button type="button" class="btn btn-ghost" data-next="repick">Change it</button></div>';
    const choices = firstMoveChoices();
    if(!choices.length) return close ? '<div class="next-up-acts">' + close + '</div>' : '';
    return '<b class="next-up-title">What’s first ' + (soon ? 'when you wake up' : 'tomorrow') + '?</b>'
      + '<div class="next-up-choices">' + choices.map(i=> '<button type="button" class="btn btn-ghost" data-first-move="' + i.id + '">' + escapeHtml(i.text) + '</button>').join('') + '</div>'
      + (close ? '<div class="next-up-acts">' + close + '</div>' : '');
  }
  function renderNextUps(){
    const guest = !appCanWrite();
    el('playCompleteCloseBtn').style.display = guest ? '' : 'none';
    document.querySelectorAll('[data-next-up]').forEach(box=>{
      const where = box.dataset.nextUp;
      // today's card has its own Start button until there is nothing left to start
      const show = !guest && (where !== 'today' || (dailiesOverallProgress().total && !buildDailiesQueue().length));
      const html = show ? nextUpHtml(where) : '';
      if(box._html === html) return; // drawn after every tick, and a rebuild would drop focus
      box._html = html; box.innerHTML = html;
    });
  }
  document.addEventListener('click', e=>{
    const pick = e.target.closest('[data-first-move]');
    if(pick) return pickFirstMove(pick.dataset.firstMove);
    const b = e.target.closest('[data-next]');
    if(!b) return;
    const act = b.dataset.next;
    if(act === 'go'){ const n = nextUpFind(); if(n) takeNextUp(n); return; } // asked again: it may have been done since
    if(act === 'rest'){
      nextUpTaken = null;
      try{ localStorage.setItem(NEXT_REST_KEY, firstMoveDay()); }catch(err){}
      return renderNextUps();
    }
    if(act === 'repick'){ state.firstMove = null; return renderNextUps(); }
    if(b.closest('#focusOverlay')) closeFocusRoom();
    else if(b.closest('#recapPopup')) closeRecap();
    else nextUpLeave('');
  });

  /* ---------- the opening popup's button ----------
     Opening the app used to be a scoreboard with nothing to press. This starts the dailies, says what
     that is worth, and begins with the task picked last night. */
  function openStartHtml(){
    if(!appCanWrite() || state.playSession) return '';
    const queue = buildDailiesQueue();
    if(!queue.length) return '';
    const first = firstMoveToday(), b = weekBoard(), next = b && b.today.next;
    // a far-off rank is a reason to close the app; the first task never is
    const at = queue[0], task = state.checklists.find(c=> c.id === at.checklistId).items.find(i=> i.id === at.itemId).text;
    const label = next && next.need <= 4 ? 'Do ' + next.need + ' now, take #' + next.rank
      : next && !first ? 'Start with ' + escapeHtml(task)
      : (dailiesOverallProgress().done ? 'Do the next one' : 'Start today’s dailies');
    return (first ? '<p class="open-first">You said: <b>' + escapeHtml(first.text) + '</b></p>' : '')
      + '<button type="button" class="btn btn-primary open-start" data-open-start>' + label + '</button>';
  }
