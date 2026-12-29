  /* ================= SUNDAY RECAP =================
     The cards that close the week: where it finished, its best day, the hours, what was won, one goal
     you may have forgotten (js/wall.js), and what to beat next. README, "Staying power". Opens by itself once, on Sunday from RECAP_FROM_HOUR, after
     the Momentum popup and before the calendar (holdPopups() in js/goals.js); any time from Insights.
     Every figure is derived. Closing it marks the week as seen; that and answering about the goal are
     its only writes. */
  const RECAP_FROM_HOUR = 17;
  let recapChecked = '', recapWeek = '';

  const recapIsTime = ()=>{ const d = new Date(); return d.getDay() === 0 && d.getHours() >= RECAP_FROM_HOUR; };
  function recapData(wk){
    const today = localDateStr(new Date());
    const daysOf = k => Array.from({ length: 7 }, (_, i)=>{ const key = wbAddDays(k, i); return key > today ? null : wbDayScore(key, today); });
    const days = daysOf(wk);
    if(days.filter(v=> v !== null).length < 3) return null;
    const score = wbAverage(days, 7);
    const tracked = Object.keys(state.dailyActivity||{}).filter(k=> dailyCompletionFraction(k) !== null).sort();
    if(!tracked.length) return null;
    let from = resetKeyFor('weekly', parseLocalDateStr(tracked[0]));
    if(from < tracked[0]) from = wbAddDays(from, 7);
    const past = [];
    for(let k = from; k < wk; k = wbAddDays(k, 7)){
      const d = daysOf(k);
      if(d.filter(v=> v !== null).length >= WB_MIN_DAYS) past.push({ key: k, score: wbAverage(d, 7) });
    }
    const left = wbAddDays(wk, 6) === today ? buildDailiesQueue().length : 0; // the last day may still move it
    const inWeek = k => k >= wk && k <= wbAddDays(wk, 6);
    const best = days.reduce((b, v, i)=> v !== null && (b < 0 || v > days[b]) ? i : b, -1);
    const ahead = past.filter(p=> p.score > score + WB_EPS).sort((a,b)=> a.score - b.score)[0];
    let ticks = 0;
    for(let i = 0; i < 7; i++) ticks += ((state.dailyActivity||{})[wbAddDays(wk, i)] || {}).done || 0;
    const logs = activityByDay();
    return { wk, left, days, score, past, best, ahead, ticks, rank: wbRankAmong(score, past.map(p=> p.score)),
      perfect: days.filter(v=> v !== null && v >= 1).length, focus: focusMinutes(b=> inWeek(b.day)),
      quests: Object.keys(state.questDays||{}).filter(inWeek).length,
      xp: ticks*CHECKLIST_ITEM_EXP + Object.keys(logs).filter(inWeek).reduce((s,k)=> s + activityDayExp(logs[k]), 0),
      trophies: TROPHIES.filter(t=> inWeek((state.trophiesSeen||{})[t.id] || '')) };
  }

  function recapCards(d){
    const card = (lbl, big, txt, extra)=> '<section class="recap-card"><div class="recap-lbl">' + lbl + '</div><div class="recap-big">' + big + '</div><p>' + txt + '</p>' + (extra||'') + '</section>';
    const n = (v, w)=> v + ' ' + w + (v === 1 ? '' : 's');
    const of = d.past.length + 1;
    return [
      card(d.left ? 'Standing so far' : 'Final standing', d.past.length ? '#' + d.rank : wbPct(d.score), d.past.length ? 'of ' + of + ' weeks, at ' + wbPct(d.score) + (d.left ? '. ' + (d.left === 1 ? '1 daily' : d.left + ' dailies') + ' left today can still move it.' : d.rank === 1 ? '. Your best week yet.' : '') : 'Your first full week. Every week after races this one.'),
      card('Best day', WB_DAYS[d.best], d.days[d.best] >= 1 ? n(d.perfect, 'perfect day') + ' this week' : wbPct(d.days[d.best]) + ' of your dailies',
        '<div class="recap-days" aria-hidden="true">' + d.days.map((v, i)=> '<span><i style="height:' + Math.max(4, (v||0)*100) + '%"' + (v >= 1 ? ' class="is-full"' : '') + '></i>' + WB_DAYS[i][0] + '</span>').join('') + '</div>'),
      d.focus ? card('Focus', fmtFocusMin(d.focus), 'in the Focus room, and ' + n(d.ticks, 'daily').replace('dailys','dailies') + ' done')
              : card('Work done', String(d.ticks), (d.ticks === 1 ? 'daily' : 'dailies') + ' done. The Focus room is still waiting for its first block.'),
      card('Won this week', '+' + d.xp + ' XP', [d.trophies.length ? n(d.trophies.length, 'trophy').replace('trophys','trophies') + ': ' + d.trophies.map(t=> t.name).join(', ') : '', d.quests ? n(d.quests, 'day') + ' with all three quests' : ''].filter(Boolean).join('. ') || 'No trophies this time. The closest ones are in Insights.'),
      card('Next week', d.ahead ? 'Beat ' + wbPct(d.ahead.score) : d.score >= 1 - WB_EPS ? 'Match it' : 'Beat ' + wbPct(d.score), d.ahead ? 'That was ' + wbWeekLabel(d.ahead.key) + ', the week just ahead of this one.' : 'This week is the one to chase now.', '<div class="next-up" data-next-up="recap"></div>')
    ];
  }

  function openRecap(){
    recapDue = false;
    const monday = resetKeyFor('weekly');
    recapWeek = recapIsTime() ? monday : wbAddDays(monday, -7);
    const d = recapData(recapWeek), pop = el('recapPopup');
    if(!d){ releasePopups('recap'); if(!recapIsTime()) showEarned({ icon:'📅', title:'No recap yet', sub:'It needs a week with three tracked days' }); return; }
    const cards = recapCards(d), ask = nudgePick();
    if(ask) cards.splice(-1, 0, nudgeCardHtml(ask)); // the last card stays the one with the next thing to do
    pop.innerHTML = '<div class="pop-card recap" role="dialog" aria-modal="true" aria-labelledby="recapTitle"><div class="pop-head"><div class="pop-title" id="recapTitle">Your week, ' + wbWeekLabel(recapWeek) + '</div>'
      + '<button type="button" class="pop-close" aria-label="Close">' + POP_CLOSE_ICON + '</button></div>'
      + '<div class="recap-strip" id="recapStrip" tabindex="0" aria-label="' + cards.length + ' cards, scroll sideways">' + cards.join('') + '</div>'
      + '<div class="recap-foot"><span class="recap-dots" aria-hidden="true">' + cards.map((_, i)=> '<i' + (i ? '' : ' class="is-on"') + '></i>').join('') + '</span><button type="button" class="btn btn-primary btn-sm" id="recapNext">Next</button></div></div>';
    pop.style.display = '';
    el('calBubbleScrim').classList.add('is-on');
    const strip = el('recapStrip');
    strip.addEventListener('scroll', ()=>{
      const at = Math.round(strip.scrollLeft/strip.clientWidth);
      pop.querySelectorAll('.recap-dots i').forEach((x, i)=> x.classList.toggle('is-on', i === at));
      el('recapNext').style.visibility = at === cards.length-1 ? 'hidden' : '';
    }, { passive:true });
    renderNextUps();
    document.addEventListener('keydown', onRecapKey);
  }
  function closeRecap(){
    const pop = el('recapPopup');
    if(pop.style.display === 'none') return;
    pop.style.display = 'none'; pop.innerHTML = '';
    el('calBubbleScrim').classList.remove('is-on');
    document.removeEventListener('keydown', onRecapKey);
    if(state.recapSeen < recapWeek){ state.recapSeen = recapWeek; save(); }
    releasePopups('recap');
  }
  function onRecapKey(e){ if(e.key === 'Escape') closeRecap(); }
  el('recapPopup').addEventListener('click', e=>{
    const nudge = e.target.closest('[data-nudge]');
    if(e.target.closest('.pop-close')) closeRecap();
    else if(nudge) nudgeAnswer(nudge);
    else if(e.target.closest('#recapNext')){ const s = el('recapStrip'); s.scrollBy({ left: s.clientWidth, behavior: wcReducedMotion ? 'auto' : 'smooth' }); }
  });

  // From renderAll(), before the Momentum popup: says whether the recap goes after it.
  function maybeShowRecap(){
    const wk = resetKeyFor('weekly');
    if(recapChecked === wk || !recapIsTime()) return false;
    recapChecked = wk;
    if(!appCanWrite() || state.playSession || state.recapSeen >= wk || !recapData(wk)) return false;
    recapDue = true; holdPopups('recap');
    return true;
  }
  // an installed app is resumed far more often than it is loaded
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState === 'visible' && loadedOk && !momPopupOpen && !dialogOpen() && !focusNow && maybeShowRecap()) openRecap();
  });
