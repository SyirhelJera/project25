/* ---------- the day picture ----------
   A photo from the goals list under 30 covers. Every day all the dailies get done opens one, so
   finishing a day adds to something the morning reset doesn't touch. README, "Day picture".

   Pieces are COUNTED, never stored: a piece is a perfect day in state.dailyActivity since the
   picture was started, plus today while today is perfect. So un-ticking a daily takes today's piece
   back, two devices can't disagree, and a missed day simply isn't there. Nothing here is a streak,
   and nothing may ever close a piece that an earlier day opened.

   state.dayPictures is oldest first; the last one without a doneOn is the one being worked on. */
  const DAY_PIC_PIECES = 30; // 6 across, 5 down: .day-pic-covers in styles.css

  function dayPicCurrent(){
    const list = (state.dayPictures || []).filter(p=> !p.doneOn);
    return list[list.length-1] || null;
  }
  function dayPicTodayPerfect(){
    const { done, total } = dailiesOverallProgress(); // live: the day's record is only written by a save
    return total > 0 && done === total;
  }
  // the days that opened this picture's pieces, oldest first
  function dayPicDays(p){
    const today = localDateStr(new Date());
    const days = Object.keys(state.dailyActivity || {})
      .filter(k=> k >= p.from && k < today && dailyCompletionFraction(k) >= 1).sort();
    if(today >= p.from && dayPicTodayPerfect()) days.push(today);
    return days.slice(0, DAY_PIC_PIECES);
  }
  const dayPicOpenCount = p => p.doneOn ? DAY_PIC_PIECES : dayPicDays(p).length;
  const dayPicFinished = ()=> (state.dayPictures || []).filter(p=> dayPicOpenCount(p) >= DAY_PIC_PIECES);

  // Which cover comes off on which day: shuffled so the picture fills in all over, and seeded by the
  // picture's id so every device opens the same ones.
  function dayPicOrder(id){
    let h = 2166136261;
    for(const ch of String(id)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
    const order = Array.from({ length: DAY_PIC_PIECES }, (_, i)=> i);
    for(let i = order.length-1; i > 0; i--){
      h = Math.imul(h ^ (h >>> 15), 2246822507) + 1 | 0;
      const j = (h >>> 0) % (i+1);
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  }

  /* Draws a picture into `host`. Skipped when nothing about it changed, since the Checklists tab
     redraws on every tick and a rebuilt <img> flickers. `reveal` lifts the newest cover on screen. */
  function drawDayPic(host, p, reveal){
    const open = dayPicOpenCount(p), sig = p.id + '|' + p.url + '|' + open;
    if(host.dataset.sig === sig && !reveal) return;
    host.dataset.sig = sig;
    const order = dayPicOrder(p.id), shown = new Set(order.slice(0, open));
    const newest = open ? order[open-1] : -1;
    host.innerHTML = '<img alt="" decoding="async"><span class="day-pic-covers" aria-hidden="true">'
      + order.map((_, i)=> '<i class="' + (shown.has(i) ? (reveal && i === newest ? 'is-lifting' : 'is-open') : '') + '"></i>').join('')
      + '</span>';
    host.classList.toggle('is-whole', open >= DAY_PIC_PIECES);
    host.classList.remove('is-broken');
    const img = host.querySelector('img');
    img.addEventListener('error', ()=> host.classList.add('is-broken'));
    img.src = p.url; // set, not interpolated: escapeHtml() leaves quotes alone
  }

  /* ---------- level, where the ticking happens ---------- */
  function levelStripHtml(){
    const { level, into, need } = currentLevelInfo();
    const today = dailiesOverallProgress().done * CHECKLIST_ITEM_EXP;
    const pct = v => Math.max(0, Math.min(100, v/need*100)).toFixed(1);
    return '<div class="lvl-strip-row"><b>Level ' + level + '</b>'
      + (today ? '<span class="lvl-strip-today">+' + today + ' XP today</span>' : '')
      + '<span class="lvl-strip-left">' + Math.max(0, need-into) + ' XP to Level ' + (level+1) + '</span></div>'
      + '<div class="exp-track lvl-strip-track"><div class="exp-fill" style="width:' + pct(into) + '%"></div></div>';
  }
  function renderLevelStrips(){ document.querySelectorAll('[data-level-strip]').forEach(x=>{ x.innerHTML = levelStripHtml(); }); }

  /* ---------- the card on the Checklists tab ----------
     Returns what the card's headline should say, or null while there is no picture to talk about. */
  function renderDayPicCard(done, total, canContinue){
    const host = el('dayPic'), pick = el('dayPicPick'), p = dayPicCurrent();
    host.style.display = p ? '' : 'none';
    el('checklistToday').classList.toggle('has-pic', !!p);
    const open = p ? dayPicOpenCount(p) : 0, whole = open >= DAY_PIC_PIECES;
    pick.style.display = !p || whole ? '' : 'none';
    pick.textContent = p ? 'Choose the next picture' : 'Choose a picture to uncover';
    renderLevelStrips();
    if(!p) return null;
    drawDayPic(host, p);
    host.setAttribute('aria-label', (p.title || 'Picture') + ': ' + open + ' of ' + DAY_PIC_PIECES + ' pieces open');
    const count = done === total ? 'All ' + total + ' dailies done' : done + ' of ' + total + ' dailies done';
    if(whole) return { title: 'Picture complete', count };
    if(localDateStr(new Date()) < p.from) return { title: 'First piece opens tomorrow', count };
    if(done === total) return { title: 'Piece ' + open + ' is yours', count: count + ' · ' + open + ' of ' + DAY_PIC_PIECES + ' open' };
    if(!canContinue) return { title: open + (open === 1 ? ' piece' : ' pieces') + ' open', count };
    return { title: 'Open piece ' + (open+1) + ' today', count };
  }

  /* ---------- finishing the day ----------
     Called where the last daily was ticked, never from a render, so a tick arriving from another
     device can't throw a sheet over what you're doing. */
  function dayPicEarnedToday(){
    const p = dayPicCurrent();
    return p && dayPicTodayPerfect() && localDateStr(new Date()) >= p.from
      && dayPicDays(p).includes(localDateStr(new Date())) ? p : null;
  }
  // the end of a Play session: the new piece, then the level
  function renderPlayCompleteDay(){
    const all = dayPicTodayPerfect(), p = all ? dayPicEarnedToday() : null;
    const n = p ? dayPicOpenCount(p) : 0;
    el('playCompleteMsg').textContent = !all ? '🎉 Checklist complete!'
      : !p ? '🎉 All dailies done!' : n >= DAY_PIC_PIECES ? '🎉 Picture complete!' : '🎉 Piece ' + n + ' is yours';
    const host = el('playCompletePic');
    host.style.display = p ? '' : 'none';
    el('playComplete').classList.toggle('has-pic', !!p);
    if(p) drawDayPic(host, p, true);
    renderLevelStrips();
  }

  /* ---------- the sheet: the picture up close, finished ones, and choosing ---------- */
  const dayPicOverlay = el('dayPicOverlay');
  let dayPicReturnFocus = null;
  function openDayPicSheet(mode, reveal){
    if(dayPicOverlay.style.display === 'none') dayPicReturnFocus = document.activeElement;
    dayPicOverlay.style.display = 'flex';
    if(mode === 'pick' || !dayPicCurrent()) drawDayPicPicker(); else drawDayPicView(reveal);
    dayPicOverlay.querySelector('.struggle-overlay-card').scrollTop = 0;
    el('dayPicClose').focus({ preventScroll:true });
  }
  function closeDayPicSheet(){
    if(dayPicOverlay.style.display === 'none') return;
    dayPicOverlay.style.display = 'none';
    el('dayPicBody').innerHTML = '';
    if(dayPicReturnFocus && dayPicReturnFocus.isConnected) dayPicReturnFocus.focus({ preventScroll:true });
  }
  function drawDayPicView(reveal){
    const p = dayPicCurrent(), n = dayPicOpenCount(p), whole = n >= DAY_PIC_PIECES;
    const album = dayPicFinished().filter(x=> x.id !== p.id);
    el('dayPicTitle').textContent = p.title || 'Your picture';
    el('dayPicBody').innerHTML = '<div class="day-pic is-large" id="dayPicLarge"></div>'
      + '<p class="day-pic-line">' + (whole ? 'All ' + DAY_PIC_PIECES + ' pieces. You finished this one.'
          : (reveal ? 'Piece ' + n + ' is yours. ' : n + ' of ' + DAY_PIC_PIECES + ' pieces open. ')
            + (DAY_PIC_PIECES-n) + (DAY_PIC_PIECES-n === 1 ? ' more finished day' : ' more finished days') + ' to go.') + '</p>'
      + '<div class="lvl-strip" data-level-strip></div>'
      + '<button type="button" class="btn ' + (whole ? 'btn-primary' : 'btn-ghost') + ' day-pic-change" data-daypic="pick">' + (whole ? 'Choose the next picture' : 'Change picture') + '</button>'
      + (album.length ? '<h3 class="day-pic-sub">Finished</h3><div class="day-pic-grid" id="dayPicAlbum"></div>' : '');
    drawDayPic(el('dayPicLarge'), p, reveal);
    renderLevelStrips();
    if(album.length) album.reverse().forEach(x=> el('dayPicAlbum').appendChild(dayPicTile(x.url, x.title, x.doneOn ? fmtDate(parseLocalDateStr(x.doneOn).getTime()) : '')));
  }
  function dayPicTile(url, title, note, goalId){
    const t = document.createElement(goalId ? 'button' : 'div');
    t.className = 'day-pic-tile';
    t.innerHTML = '<img alt="" loading="lazy"><b></b>' + (note ? '<span></span>' : '');
    t.querySelector('img').src = url;
    t.querySelector('b').textContent = title;
    if(note) t.querySelector('span').textContent = note;
    if(goalId){ t.type = 'button'; t.dataset.goalId = goalId; }
    return t;
  }
  function drawDayPicPicker(){
    const p = dayPicCurrent(), n = p ? dayPicOpenCount(p) : 0, tab = tabLabelFor('goals');
    const goals = state.goals.filter(g=> g.imageUrl && goalProgress(g) !== 100);
    el('dayPicTitle').textContent = 'Choose a picture';
    el('dayPicBody').innerHTML = '<p class="day-pic-line"></p>'
      + (goals.length ? '<div class="day-pic-grid" id="dayPicChoices"></div>' : '<button type="button" class="btn btn-primary day-pic-change" data-daypic="goals"></button>');
    el('dayPicBody').querySelector('p').textContent = !goals.length
      ? 'Pictures come from ' + tab + ', and nothing unfinished there has a photo yet. Open one, add a photo, then come back.'
      : n && n < DAY_PIC_PIECES ? 'Your ' + n + (n === 1 ? ' open piece moves' : ' open pieces move') + ' to the new picture.'
      : 'Pick something you really want. Each day you finish all your dailies opens one of its ' + DAY_PIC_PIECES + ' pieces.';
    if(goals.length) goals.forEach(g=> el('dayPicChoices').appendChild(dayPicTile(g.imageUrl, g.title, '', g.id)));
    else el('dayPicBody').querySelector('[data-daypic]').textContent = 'Go to ' + tab;
  }

  function chooseDayPic(goalId){
    const g = state.goals.find(x=> x.id === goalId);
    if(!g || !g.imageUrl) return;
    if(!Array.isArray(state.dayPictures)) state.dayPictures = [];
    const cur = dayPicCurrent();
    const days = cur ? dayPicDays(cur) : [];
    if(cur && days.length < DAY_PIC_PIECES){ // a change of mind keeps every piece
      Object.assign(cur, { goalId: g.id, title: g.title, url: g.imageUrl });
    } else {
      const now = new Date();
      let from = localDateStr(new Date(now.getFullYear(), now.getMonth(), 1)); // days already finished this month count
      if(cur){
        cur.doneOn = days[days.length-1];
        const next = parseLocalDateStr(cur.doneOn); next.setDate(next.getDate()+1);
        from = localDateStr(next); // so the days between finishing one and choosing the next aren't lost
      }
      state.dayPictures.push({ id: uid(), goalId: g.id, title: g.title, url: g.imageUrl, from });
    }
    save(); renderChecklists();
    openDayPicSheet('view');
  }

  el('dayPic').addEventListener('click', ()=> openDayPicSheet('view'));
  el('dayPicPick').addEventListener('click', ()=> openDayPicSheet('pick'));
  el('dayPicClose').addEventListener('click', closeDayPicSheet);
  dayPicOverlay.addEventListener('click', e=>{
    if(e.target === dayPicOverlay) return closeDayPicSheet();
    const tile = e.target.closest('[data-goal-id]');
    if(tile) return chooseDayPic(tile.dataset.goalId);
    const act = e.target.closest('[data-daypic]');
    if(!act) return;
    if(act.dataset.daypic === 'pick') return openDayPicSheet('pick');
    closeDayPicSheet();
    document.querySelector('.nav-item[data-tab="goals"]').click();
  });
  document.addEventListener('keydown', e=>{ if(e.key === 'Escape') closeDayPicSheet(); });
