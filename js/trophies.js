  /* ================= TROPHIES, AND WHAT YOU JUST EARNED =================
     The shelf leads with the three trophies closest to being won, so something is always nearly there.
     Each one is worked out from records the app already keeps; state.trophiesSeen holds only the day it
     was won ('earlier' for one nobody saw happen), which is also what keeps it: a trophy never leaves the shelf. README, "Staying power".

     THE REVEAL BELONGS TO THE TAP THAT EARNED IT. rewardCheck() runs after a save made on this device and
     compares with rewardSeen, the picture taken when the data was last read. A render, a load or another
     device's edit only re-takes that picture (renderEngagement()), so nothing they bring in celebrates. */

  // finished weeks that beat every week before them, once there were three to beat
  function recordWeeks(){
    const keys = Object.keys(state.dailyActivity || {}).filter(k=> dailyCompletionFraction(k) !== null).sort();
    if(!keys.length) return 0;
    const today = localDateStr(new Date()), monday = resetKeyFor('weekly');
    let wk = resetKeyFor('weekly', parseLocalDateStr(keys[0])), best = -1, seen = 0, n = 0;
    if(wk < keys[0]) wk = wbAddDays(wk, 7);
    for(; wk < monday; wk = wbAddDays(wk, 7)){
      const days = Array.from({ length: 7 }, (_, i)=> wbDayScore(wbAddDays(wk, i), today));
      if(days.filter(v=> v !== null).length < WB_MIN_DAYS) continue;
      const score = wbAverage(days, 7);
      if(seen >= 3 && score > best + WB_EPS) n++;
      best = Math.max(best, score); seen++;
    }
    return n;
  }
  const TROPHY_COUNTS = {
    perfect: ()=> Object.keys(state.dailyActivity||{}).filter(k=> k < localDateStr(new Date()) && dailyCompletionFraction(k) >= 1).length + (dayPicTodayPerfect() ? 1 : 0),
    streak: ()=> state.habits.reduce((m,h)=> Math.max(m, habitBestStreak(h)), 0),
    record: recordWeeks,
    level: ()=> currentLevelInfo().level,
    goals: ()=> state.goals.filter(g=> goalProgress(g) === 100).length,
    top: ()=> state.goals.filter(g=> TIER_LEVELS[g.tier||''] && goalProgress(g) === 100).length,
    saved: ()=> state.finance.moneyGoals.filter(m=> parseFloat(m.target) > 0 && moneyGoalSaved(m) >= parseFloat(m.target)).length,
    debt: ()=> state.finance.debts.filter(d=> parseFloat(d.amount) > 0 && debtRemaining(d) <= 0).length,
    jobs: ()=> (state.jobs||[]).filter(j=> j.status !== 'prospect').length,
    focus: ()=> Math.floor(focusMinutes()/60),
    picture: ()=> dayPicFinished().length,
    quests: ()=> Object.keys(state.questDays||{}).length,
    weigh: ()=> (state.fitness.weightLog||[]).length
  };
  // [count, target, name, what the number is]
  const TROPHIES = [
    ['perfect',1,'First perfect day','perfect day'],['perfect',10,'Ten for ten','perfect days'],['perfect',50,'Half a hundred','perfect days'],['perfect',100,'Century','perfect days'],['perfect',250,'Unstoppable','perfect days'],
    ['streak',7,'One full week','days in a row on a habit'],['streak',30,'A month straight','days in a row on a habit'],['streak',100,'Hundred-day habit','days in a row on a habit'],
    ['record',1,'Best week yet','record week'],['record',3,'Three records','record weeks'],
    ['level',5,'Silver tier','level'],['level',10,'Gold tier','level'],['level',20,'Platinum tier','level'],
    ['goals',1,'First goal','goal finished'],['goals',10,'Ten goals','goals finished'],['goals',25,'Twenty-five goals','goals finished'],['top',1,'Top tier','S-tier goal finished'],
    ['focus',1,'First hour','hour of focus'],['focus',10,'Deep end','hours of focus'],['focus',50,'Fifty hours in','hours of focus'],
    ['picture',1,'Whole picture','picture uncovered'],['picture',3,'Gallery','pictures uncovered'],
    ['quests',7,'Quest week','days with all three quests'],['quests',30,'Quest month','days with all three quests'],
    ['saved',1,'Saved up','money goal filled'],['debt',1,'Settled','debt cleared'],
    ['jobs',10,'Ten sent','applications sent'],['jobs',50,'Fifty sent','applications sent'],['weigh',30,'On the scale','weigh-ins']
  ].map(([count, target, name, unit])=> ({ id: count + '-' + target, count, target, name, unit }));

  const trophyUnit = t => t.count === 'level' ? 'level ' + t.target : t.target + ' ' + t.unit;

  function trophyStates(){
    const have = {};
    Object.keys(TROPHY_COUNTS).forEach(k=>{ try{ have[k] = TROPHY_COUNTS[k](); }catch(e){ have[k] = 0; } });
    return TROPHIES.map(t=> Object.assign({ n: Math.min(have[t.count], t.target), won: have[t.count] >= t.target || !!(state.trophiesSeen||{})[t.id] }, t));
  }

  function trophyShelfHtml(){
    const all = trophyStates(), won = all.filter(t=> t.won);
    // one per kind, so the top isn't three perfect-day trophies; never one that hasn't been started
    const near = [];
    all.filter(t=> !t.won && t.n > 0).sort((a,b)=> b.n/b.target - a.n/a.target)
      .forEach(t=>{ if(near.length < 3 && !near.some(x=> x.count === t.count)) near.push(t); });
    if(!won.length && !near.length) return '';
    const date = t =>{ const d = (state.trophiesSeen||{})[t.id]; return /^\d{4}-/.test(d||'') ? fmtDate(parseLocalDateStr(d).getTime()) : ''; };
    return '<div class="trophies"><div class="trophies-head"><b>' + won.length + ' of ' + all.length + ' won</b>'
        + '<button type="button" class="wb-link" data-recap-open>Week recap</button></div>'
      + near.map(t=> '<div class="trophy-near"><span><b>' + t.name + '</b>' + (t.target - t.n) + ' more to go: ' + trophyUnit(t) + '</span>'
        + '<i aria-hidden="true"><i style="width:' + Math.round(t.n/t.target*100) + '%"></i></i></div>').join('')
      + (won.length ? '<div class="trophy-grid">' + won.slice().reverse().map(t=> '<div class="trophy"><span aria-hidden="true">🏆</span><b>' + t.name + '</b><small>'
          + trophyUnit(t) + '</small>' + (date(t) ? '<small>' + date(t) + '</small>' : '') + '</div>').join('') + '</div>' : '')
      + '</div>';
  }

  /* ---------- after a save made here ---------- */
  let rewardSeen = null, rewardTimer = null;
  function rewardSnapshot(){
    const q = state.quests && state.quests.day === localDateStr(new Date()) ? state.quests : null;
    return { day: localDateStr(new Date()), won: new Set(trophyStates().filter(t=> t.won).map(t=> t.id)),
      quests: new Set(q ? q.picks.filter(questIsDone).map(p=> p.kind) : []) };
  }
  // from save() and saveJobs(): once, after the change and the redraw that follows it
  function rewardCheckSoon(){
    if(rewardTimer || !rewardSeen || !appCanWrite()) return;
    rewardTimer = setTimeout(()=>{ rewardTimer = null; try{ rewardCheck(); }catch(e){ console.error('reward check failed', e); } }, 0);
  }
  function rewardCheck(){
    const was = rewardSeen, now = rewardSnapshot();
    rewardSeen = now; // first: everything below may save again
    updateExpUI();
    if(was.day !== now.day) return renderEngagement(); // the day rolled over, possibly with nobody here: nothing to cheer
    const fresh = [...now.quests].filter(k=> !was.quests.has(k)), all = now.quests.size === 3;
    if(fresh.length) showEarned(all ? { icon:'🎯', title:'All three quests done', sub:'+' + LOG_EXP.quests + ' XP', loud:true }
      : { icon:'🎯', title:'Quest done', sub: now.quests.size + ' of ' + state.quests.picks.length + ' today' });
    const won = TROPHIES.filter(t=> now.won.has(t.id) && !was.won.has(t.id));
    if(won.length){
      won.forEach(t=>{ state.trophiesSeen[t.id] = localDateStr(new Date()); showEarned({ icon:'🏆', title:t.name, sub:'New trophy: ' + trophyUnit(t), loud:true }); });
      save();
    }
    renderQuests(); renderNextUps(); renderFocusEntry(); checkNextUpChain(); syncAppBadge();
  }
  /* The part of renderAll() and drawSharedLive() these files own. Never saves: a trophy won on another
     device, or before the shelf existed, is put on it quietly and rides the next ordinary save. */
  function renderEngagement(){
    renderQuests(); renderNextUps(); renderFocusEntry();
    rewardSeen = rewardSnapshot();
    if(!state.trophiesSeen) state.trophiesSeen = {};
    rewardSeen.won.forEach(id=>{ if(!state.trophiesSeen[id]) state.trophiesSeen[id] = 'earlier'; }); // no date: it wasn't today
    applyAccentReward(); syncAppBadge(); renderReminders();
  }

  /* ---------- the small card ----------
     One at a time, over anything but the level-up popup. { icon, title, sub, act, go, loud } */
  const earnQueue = [];
  let earnTimer = null;
  function showEarned(o){ earnQueue.push(o); if(!earnTimer) nextEarned(); }
  function nextEarned(){
    if(earnQueue.length && levelUpOpen){ earnTimer = setTimeout(nextEarned, 400); return; } // it would be hidden behind it
    const stack = el('earnStack'), o = earnQueue.shift();
    stack.innerHTML = ''; earnTimer = null;
    if(!o) return;
    const card = document.createElement('div');
    card.className = 'earn-card';
    card.innerHTML = '<span class="earn-ico" aria-hidden="true"></span><span class="earn-txt"><b></b><small></small></span>'
      + (o.act ? '<button type="button" class="btn btn-primary btn-sm"></button>' : '');
    card.querySelector('.earn-ico').textContent = o.icon;
    card.querySelector('b').textContent = o.title;       // set, not interpolated: may be user text
    card.querySelector('small').textContent = o.sub || '';
    card.addEventListener('click', e=>{
      clearTimeout(earnTimer);
      if(o.go && e.target.closest('button')) o.go();
      nextEarned();
    });
    if(o.act) card.querySelector('button').textContent = o.act;
    stack.appendChild(card);
    if(o.loud){ fireConfettiBurst(); playCelebrateChime(); }
    earnTimer = setTimeout(nextEarned, o.act ? 9000 : 3800);
  }
