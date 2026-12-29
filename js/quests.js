  /* ================= DAILY QUESTS =================
     Three small things a day drawn from your own data, ticked by DOING them: nothing here has a
     checkbox. README, "Staying power".

     The picks are seeded by the date, so two devices that have the same data choose the same three.
     state.quests is filled in on the first draw of a day without a save of its own; the next ordinary
     save carries it. Finishing all three files the day in state.questDays (recordQuestDay(), from
     save()), which is what the 10 XP is counted from. A quest that can't be done any more, because its
     goal was deleted, say, is quietly replaced. */

  const questToday = ()=> localDateStr(new Date());
  const questOnDay = ts => !!ts && localDateStr(new Date(ts)) === questToday();
  const questGoal = ref => state.goals.find(g=> g.id === ref);
  const questList = ref => state.checklists.find(c=> c.id === ref);
  /* can(ref) — still possible today; refs() — what it could be about; done(ref); text(ref); go(ref).
     `group` keeps the three from being three of the same. */
  const QUESTS = {
    weigh: { group:'body', tab:'fitness', refs: ()=> (state.fitness.weightLog||[]).length ? [''] : [], can: ()=> true,
      done: ()=> state.fitness.weightLog.some(e=> e.date === questToday()), text: ()=> 'Log your weight', go: ()=> insGoTo('fitness') },
    meals: { group:'body', tab:'fitness', refs: ()=> (state.fitness.foodLog||[]).length ? [''] : [], can: ()=> true,
      done: ()=> state.fitness.foodLog.filter(e=> e.date === questToday()).length >= 2, text: ()=> 'Log two foods',
      go: ()=>{ insGoTo('fitness'); afterNavPaint(()=> showFitnessSubTab('food')); } },
    save: { group:'work', tab:'finance', refs: ()=> state.finance.moneyGoals.filter(m=> moneyGoalSaved(m) < (parseFloat(m.target)||0)).map(m=> m.id),
      can: ref => state.finance.moneyGoals.some(m=> m.id === ref),
      done: ()=> state.finance.moneyGoals.some(m=> (m.contributions||[]).some(c=> questOnDay(c.createdAt))),
      text: ref => 'Add something to ' + (state.finance.moneyGoals.find(m=> m.id === ref)||{}).name, go: ()=> insGoTo('finance', 'moneygoals') },
    job: { group:'work', tab:'jobs', refs: ()=> state.jobs.some(j=> j.status === 'prospect') ? [''] : [],
      can: ()=> state.jobs.some(j=> j.status === 'prospect'), done: ()=> state.jobs.some(j=> j.status !== 'prospect' && questOnDay(j.appliedAt)),
      text: ()=> 'Send one job application', go: ()=> insGoTo('jobs') },
    subtask: { group:'goal', tab:'goals',
      refs: ()=> state.goals.filter(g=> goalProgress(g) < 100 && !isGoalParked(g) && g.subtasks.some(s=> !s.done)).sort((a,b)=> (a.updatedAt||0) - (b.updatedAt||0)).slice(0, 1).map(g=> g.id),
      can: ref =>{ const g = questGoal(ref); return !!g && g.subtasks.some(s=> !s.done); },
      done: ref =>{ const g = questGoal(ref); return !!g && g.subtasks.some(s=> s.done && questOnDay(s.doneAt)); },
      text: ref => 'Finish one step of ' + questGoal(ref).title, go: ref =>{ insGoTo('goals'); afterNavPaint(()=>{ const g = questGoal(ref); if(g) openGoalModal(g); }); } },
    focus: { group:'goal', tab:'goals', refs: ()=> focusGoalPick() ? [''] : [], can: ()=> true,
      done: ()=> focusMinutes(b=> b.day === questToday()) >= 25, text: ()=> 'Focus for 25 minutes', go: ()=> openFocusRoom() },
    list: { group:'daily', tab:'checklists', refs: ()=> state.checklists.filter(c=> (c.group||'').trim().toLowerCase() === 'dailies' && c.items.length).map(c=> c.id),
      can: ref =>{ const c = questList(ref); return !!c && c.items.length > 0 && !c.items.some(isItemLocked); },
      done: ref =>{ const c = questList(ref); return !!c && c.items.length > 0 && c.items.every(i=> i.done); },
      text: ref => 'Finish everything in ' + questList(ref).name, go: ref =>{ insGoTo('checklists'); const c = questList(ref); afterNavPaint(()=>{ if(c.items.some(i=> !i.done && !isItemLocked(i))) startPlaySession(c); }); } },
    habit: { group:'daily', tab:'habits', refs: ()=> state.habits.filter(h=> !state.checklists.some(c=> c.linkedHabitId === h.id)).map(h=> h.id),
      can: ref => state.habits.some(h=> h.id === ref), done: ref =>{ const h = state.habits.find(x=> x.id === ref); return !!h && !!(h.completions||{})[questToday()]; },
      text: ref => 'Keep ' + state.habits.find(h=> h.id === ref).name + ' going', go: ()=> insGoTo('habits') }
  };

  function questRandom(seed){
    let h = 2166136261;
    for(const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    return n =>{ h = Math.imul(h ^ (h >>> 15), 2246822507) + 1 | 0; return (h >>> 0) % n; };
  }
  // everything on offer today that isn't already done, in the day's order
  function questPool(seed){
    const rnd = questRandom(seed), pool = [];
    Object.keys(QUESTS).forEach(kind=>{
      const q = QUESTS[kind];
      if(insTabHidden(q.tab)) return;
      const refs = q.refs().filter(r=> q.can(r) && !q.done(r));
      if(refs.length) pool.push({ kind, ref: refs[rnd(refs.length)] });
    });
    for(let i = pool.length-1; i > 0; i--){ const j = rnd(i+1); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    return pool;
  }
  // tops `picks` up to three, a new group first and then whatever there is
  function questFill(picks, seed, avoid){
    const pool = questPool(seed).filter(p=> !picks.some(x=> x.kind === p.kind) && p.kind !== avoid);
    while(picks.length < 3 && pool.length){
      const groups = picks.map(p=> QUESTS[p.kind].group);
      const at = Math.max(0, pool.findIndex(p=> !groups.includes(QUESTS[p.kind].group)));
      picks.push(pool.splice(at, 1)[0]);
    }
    return picks;
  }
  function todaysQuests(){
    const day = questToday(), q = state.quests;
    if(!q || q.day !== day) state.quests = { day, picks: questFill([], day), swapped: false };
    else {
      const ok = q.picks.filter(p=> p && QUESTS[p.kind] && (questIsDone(p) || QUESTS[p.kind].can(p.ref)));
      if(ok.length !== q.picks.length) q.picks = questFill(ok, day + ':again');
    }
    return state.quests;
  }
  function questIsDone(p){ try{ return !!QUESTS[p.kind].done(p.ref); }catch(e){ return false; } }

  // from save(). Only today's key, and it comes off again if one of the three is undone.
  function recordQuestDay(){
    const q = state.quests;
    if(!q || q.day !== questToday()) return; // not drawn yet today
    if(!state.questDays) state.questDays = {};
    if(q.picks.length === 3 && q.picks.every(questIsDone)) state.questDays[q.day] = 1;
    else delete state.questDays[q.day];
  }

  function renderQuests(){
    const box = el('questCard');
    if(!loadedOk || !appCanWrite()){ box.style.display = 'none'; return; }
    const q = todaysQuests(), done = q.picks.filter(questIsDone).length;
    box.style.display = q.picks.length ? '' : 'none';
    const html = '<div class="quests-head"><b>Today’s quests</b><span>' + (q.picks.length < 3 ? done + ' of ' + q.picks.length
        : done === 3 ? 'All three done, +' + LOG_EXP.quests + ' XP' : done + ' of 3 · all three pay ' + LOG_EXP.quests + ' XP') + '</span></div>'
      + '<ul>' + q.picks.map((p, i)=>{
        const d = questIsDone(p);
        return '<li class="' + (d ? 'is-done' : '') + '"><button type="button" class="quest-go" data-quest="' + i + '"' + (d ? ' disabled' : '') + '>'
          + checklistRingHtml(d ? 1 : 0, 1) + '<span>' + escapeHtml(QUESTS[p.kind].text(p.ref)) + '</span></button>'
          + (d || q.swapped ? '' : '<button type="button" class="quest-swap" data-quest-swap="' + i + '">Swap</button>') + '</li>';
      }).join('') + '</ul>';
    if(box._html === html) return;
    box._html = html; box.innerHTML = html;
  }
  el('questCard').addEventListener('click', e=>{
    const swap = e.target.closest('[data-quest-swap]'), go = e.target.closest('[data-quest]'), q = state.quests;
    if(swap){
      const i = Number(swap.dataset.questSwap), old = q.picks[i].kind;
      const picks = questFill(q.picks.filter((_, k)=> k !== i), q.day + ':swap', old);
      if(picks.length < q.picks.length){ swap.textContent = 'No others today'; swap.disabled = true; return; }
      const fresh = picks.pop(); picks.splice(i, 0, fresh);
      q.picks = picks; q.swapped = true; save(); renderQuests();
    } else if(go){ const p = q.picks[Number(go.dataset.quest)]; QUESTS[p.kind].go(p.ref); }
  });
