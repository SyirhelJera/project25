  /* ================= WEEK BOARD — you vs. your past weeks =================
     A leaderboard whose only players are the weeks you have already lived. Two surfaces draw it:
     the opening popup (maybeShowMomentumPopup() in js/goals.js) and the top of the Insights tab.
     Both go through weekBoard(), so they can't show different ranks.

     READ-ONLY, the js/insights.js contract: it never mutates `state` and never calls save(). Every
     figure is derived from state.dailyActivity, which recomputeDailyActivity() (js/checklists.js)
     already writes, so the board is full of history the first time it is ever drawn.

     HOW A WEEK SCORES: the average of its days' dailies completion, Monday to Sunday. A share
     rather than a count of ticks, so adding dailies later doesn't make old weeks unbeatable or
     easy. Four rules decide which days count:
       · A day with no record is 0. mosaicDayKind() reads the same gap as "unknown" and skips it,
         which is right for a tally and wrong for a race: skipping would let a week you opened the
         app once, on a good day, sit at 100%. A day the app was opened always has a record (the
         daily rollover saves), and the iPhone widget can't tick before that rollover either.
       · A day that had no dailies at all (total 0) is left out: there was nothing to do.
       · A protected day is left out unless it was perfect, so it can lift a week and never drag
         one down.
       · A past week needs WB_MIN_DAYS counted days to be on the board, or one good day in a
         holiday week would win. The week tracking began in is left out if it began part-way.

     HOW THIS WEEK RANKS: against every past week AS IT STOOD ON THE SAME WEEKDAY. On a Thursday,
     everyone's Monday-to-Thursday. Racing a half-finished week against finished ones would be
     meaningless, and this way today counts from the first tick, so finishing today's dailies is
     always what moves you. By Sunday the two are the same thing: the final standing. */

  const WB_MIN_DAYS = 4;
  const WB_EPS = 1e-9;
  const WB_TOP = 3;        // always listed when the board is folded, plus the rows either side of you
  let wbShowAll = false;   // session-only: a way of reading the board, not a fact worth saving

  function wbAddDays(key, n){
    const d = parseLocalDateStr(key);
    d.setDate(d.getDate() + n);
    return localDateStr(d);
  }

  // One day's score, 0..1, or null for a day that doesn't count. Today is read from the live
  // checklists rather than the record, which is only as fresh as the last save().
  function wbDayScore(key, todayKey){
    let f;
    if(key === todayKey){
      const p = dailiesOverallProgress();
      f = p.total ? p.done / p.total : null;
    } else {
      f = (state.dailyActivity || {})[key] ? dailyCompletionFraction(key) : 0;
    }
    if(f !== null && f < 1 && isDateProtected(key)) return null;
    return f;
  }

  // average over the first `count` days, or null when none of them count
  function wbAverage(days, count){
    const c = days.slice(0, count).filter(v=> v !== null);
    return c.length ? c.reduce((s,v)=> s + v, 0) / c.length : null;
  }

  // 1 + how many past weeks are strictly ahead, so equal scores share a rank
  function wbRankAmong(score, others){
    return 1 + others.filter(o=> o > score + WB_EPS).length;
  }

  /* Everything either surface shows, or null when there is no race to show: no dailies tracked, no
     full past week yet, or nothing countable so far this week. */
  function weekBoard(){
    const todayKey = localDateStr(new Date());
    const tracked = Object.keys(state.dailyActivity || {})
      .filter(k=> k <= todayKey && dailyCompletionFraction(k) !== null).sort();
    if(!tracked.length) return null;

    const monday = resetKeyFor('weekly');          // the app's own Monday-start week
    const first = tracked[0];
    let start = resetKeyFor('weekly', parseLocalDateStr(first));
    if(start < first) start = wbAddDays(start, 7); // tracking began part-way through that week

    let dayIdx = 0;
    while(dayIdx < 6 && wbAddDays(monday, dayIdx) < todayKey) dayIdx++;
    const upTo = dayIdx + 1;

    const past = [];
    for(let wk = start; wk < monday; wk = wbAddDays(wk, 7)){
      const days = [];
      for(let i = 0; i < 7; i++) days.push(wbDayScore(wbAddDays(wk, i), todayKey));
      if(days.filter(v=> v !== null).length < WB_MIN_DAYS) continue;
      const score = wbAverage(days, upTo);
      // a week whose first days were all protected has no standing to race against yet
      if(score === null) continue;
      past.push({ key: wk, score, final: wbAverage(days, 7) });
    }
    if(!past.length) return null;

    const mine = [];
    for(let i = 0; i < upTo; i++) mine.push(wbDayScore(wbAddDays(monday, i), todayKey));
    const score = wbAverage(mine, upTo);
    if(score === null) return null;

    const others = past.map(p=> p.score);
    const rank = wbRankAmong(score, others);
    const tied = others.filter(o=> Math.abs(o - score) <= WB_EPS).length;

    // what today's remaining dailies are worth. buildDailiesQueue() is what can still be ticked, so
    // a task marked Failed today is never counted as a way up.
    const today = { counts: mine[dayIdx] !== null, left: 0, next: null, ifDone: rank };
    const p = dailiesOverallProgress();
    if(p.total && mine[dayIdx] !== null){
      today.left = buildDailiesQueue().length;
      const rankWith = done => {
        const d = mine.slice(); d[dayIdx] = done / p.total;
        return wbRankAmong(wbAverage(d, upTo), others);
      };
      for(let n = 1; n <= today.left; n++){
        const r = rankWith(p.done + n);
        if(r < rank){ today.next = { need: n, rank: r }; break; }
      }
      if(today.left) today.ifDone = rankWith(p.done + today.left);
    }

    // the best final standing still open: everything left today done, then perfect to Sunday
    const best = mine.slice();
    if(today.counts && p.total) best[dayIdx] = (p.done + today.left) / p.total;
    for(let i = upTo; i < 7; i++) best.push(isDateProtected(wbAddDays(monday, i)) ? null : 1);
    const bestFinish = wbRankAmong(wbAverage(best, 7), past.map(x=> x.final));

    // you lead your ties, then the newer week does
    const rows = past.map(x=> ({ key: x.key, score: x.score, me: false }))
      .concat([{ key: monday, score, me: true }])
      .sort((a,b)=> Math.abs(a.score - b.score) > WB_EPS ? b.score - a.score
        : a.me ? -1 : b.me ? 1 : b.key.localeCompare(a.key));
    rows.forEach(r=>{ r.rank = wbRankAmong(r.score, rows.map(x=> x.score)); });

    return { rows, rank, tied, score, total: rows.length, dayIdx, today, bestFinish };
  }

  /* ---------- wording ---------- */

  const WB_DAYS = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];

  function wbPct(v){
    const n = Math.round(v * 1000) / 10;
    return (n % 1 ? n.toFixed(1) : String(n)) + '%';
  }
  function wbWeekLabel(key){
    const a = parseLocalDateStr(key), b = parseLocalDateStr(wbAddDays(key, 6));
    const o = { month:'short', day:'numeric' };
    if(a.getFullYear() !== new Date().getFullYear()) o.year = 'numeric';
    const from = a.toLocaleDateString('en-US', { month:'short', day:'numeric' });
    const to = b.toLocaleDateString('en-US', o);
    return from + ' – ' + (a.getMonth() === b.getMonth() && !o.year ? b.getDate() : to);
  }

  // The one line that says what to do about it. Always about today first, because today is the
  // only part of the race you can still move right now.
  function wbNextMove(b){
    const t = b.today, sunday = b.dayIdx === 6;
    const dailies = n => n + ' more ' + (n === 1 ? 'daily' : 'dailies');
    const finish = sunday ? '' : ' Go perfect through Sunday and you finish <b>#' + b.bestFinish + '</b>.';
    if(!t.counts) return 'Today doesn’t count, so your score holds.' + finish;
    if(t.next){
      return '<b>' + dailies(t.next.need) + '</b> ' + (t.next.need === 1 ? 'takes' : 'take') + ' <b>#' + t.next.rank + '</b>.'
        + (t.ifDone < t.next.rank ? ' Finish all ' + t.left + ' and you’re <b>#' + t.ifDone + '</b>.' : '');
    }
    if(!t.left){
      if(sunday) return b.rank === 1 ? 'Week finished in first place.' : 'Week finished at <b>#' + b.rank + '</b>.';
      return (b.rank === 1 ? 'Today’s done and you’re in front.' : 'Today’s done.') + finish;
    }
    if(b.rank === 1) return 'You’re in front. ' + t.left + ' left today to pull further ahead.';
    return '<b>#' + b.rank + '</b> is as high as today can take you.' + finish;
  }

  /* ---------- templates ---------- */

  function wbRowHtml(r){
    return '<li class="wb-row' + (r.me ? ' is-me' : '') + (r.rank === 1 ? ' is-first' : '') + '"' + (r.me ? ' aria-current="true"' : '') + '>'
      + '<span class="wb-rank">' + r.rank + '</span>'
      + '<span class="wb-name">' + (r.me ? 'This week' : wbWeekLabel(r.key)) + '</span>'
      + '<span class="wb-bar" aria-hidden="true"><i style="width:' + (r.score * 100).toFixed(1) + '%"></i></span>'
      + '<span class="wb-score">' + wbPct(r.score) + '</span>'
      + '</li>';
  }
  // `keep` is the row indexes to draw; a break in them becomes a dotted gap
  function wbListHtml(rows, keep){
    let html = '', prev = -1;
    keep.forEach(i=>{
      if(prev >= 0 && i !== prev + 1) html += '<li class="wb-gap" aria-hidden="true">⋯</li>';
      html += wbRowHtml(rows[i]);
      prev = i;
    });
    return '<ol class="wb-list">' + html + '</ol>';
  }
  function wbHeadlineHtml(b){
    const range = b.dayIdx === 0 ? 'Mondays only' : b.dayIdx === 6 ? 'full weeks' : 'Monday to ' + WB_DAYS[b.dayIdx];
    return '<div class="wb-fig"><span class="wb-num">#' + b.rank + '</span>'
      + '<span class="wb-of">of ' + b.total + ' weeks'
      + (b.tied ? ', tied with ' + b.tied + (b.tied === 1 ? ' other' : ' others') : '') + '<small>Comparing ' + range + '</small></span></div>'
      + '<p class="wb-move">' + wbNextMove(b) + '</p>';
  }

  // The popup's version: where you are, what moves you, and the rows either side of you.
  // `start` is the button that begins today's dailies (openStartHtml(), js/nextup.js), under the line it pays off
  function weekBoardPopupHtml(start){
    const b = weekBoard();
    if(!b) return '';
    const me = b.rows.findIndex(r=> r.me);
    const from = Math.max(0, Math.min(me - 1, b.rows.length - 3));
    const keep = [from, from + 1, from + 2].filter(i=> i < b.rows.length);
    return '<section class="wb wb-pop" aria-labelledby="wbPopTitle">'
      + '<div class="wb-head"><span class="wb-title" id="wbPopTitle">You vs. your past weeks</span>'
      +   '<button type="button" class="wb-link" data-wb-open>Full board</button></div>'
      + wbHeadlineHtml(b) + (start || '')
      + wbListHtml(b.rows, keep)
      + '</section>';
  }

  // The Insights version: the podium, the rows around you, and the rest on request.
  function weekBoardCardHtml(){
    if(insTabHidden('checklists')) return '';
    const b = weekBoard();
    if(!b){
      // only worth saying to someone who has dailies; otherwise there is nothing to start
      if(!dailiesOverallProgress().total) return '';
      return '<div class="wb wb-card"><div class="wb-head"><span class="wb-title">You vs. your past weeks</span></div>'
        + '<p class="wb-move">The board opens once you have one full Monday-to-Sunday week of dailies to race.</p></div>';
    }
    const me = b.rows.findIndex(r=> r.me);
    const folded = b.rows.map((_, i)=> i).filter(i=> i < WB_TOP || Math.abs(i - me) <= 1);
    const canFold = folded.length < b.rows.length;
    const keep = wbShowAll || !canFold ? b.rows.map((_, i)=> i) : folded;
    return '<div class="wb wb-card">'
      + '<div class="wb-head"><span class="wb-title">You vs. your past weeks</span>'
      +   '<button type="button" class="wb-link" data-ins-go="checklists">Go to dailies</button></div>'
      + wbHeadlineHtml(b)
      + wbListHtml(b.rows, keep)
      + (canFold ? '<button type="button" class="wb-all" data-wb-all aria-expanded="' + wbShowAll + '">'
          + (wbShowAll ? 'Show fewer' : 'Show all ' + b.total + ' weeks') + '</button>' : '')
      + '</div>';
  }

  function toggleWeekBoardAll(){
    wbShowAll = !wbShowAll;
    renderInsights(true);
    const btn = document.querySelector('#insBody [data-wb-all]');
    if(btn) btn.focus({ preventScroll:true });   // the render replaced the button that was pressed
  }
