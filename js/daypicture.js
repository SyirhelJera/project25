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

  /* ---------- gold pieces ----------
     Six of a picture's 30 pieces are gold. Which ones comes from the picture's id, like the order
     above, so every device agrees and nothing is stored; nothing on screen marks one before it opens.
     The Nth gold piece opened, over every picture, is worth goldRewardAt(N): an accent colour, a
     chime or a confetti style to switch on, and every third one a photo to keep. Derived from the
     pieces, so the rule above holds here too: a missed day never takes a reward away. */
  const GOLD_PER_PIC = 6;
  const dayPicGoldCells = p => new Set(dayPicOrder(p.id + ':gold').slice(0, GOLD_PER_PIC));
  function dayPicGoldOpen(p){
    const gold = dayPicGoldCells(p);
    return dayPicOrder(p.id).slice(0, dayPicOpenCount(p)).filter(i=> gold.has(i));
  }
  const goldCount = ()=> (state.dayPictures || []).reduce((n,p)=> n + dayPicGoldOpen(p).length, 0);

  // accent: [accent, its strong ink, its pale wash, the ink on top of it], for light and dark themes.
  // Checked at 4.5:1 or better: strong ink on the pale wash and on cards, and the last on the first.
  const GOLD_REWARDS = [
    { id:'ember',  type:'accent', name:'Ember',  light:['#B0400D','#7E2E08','#FBE6DB','#FFFFFF'], dark:['#FFA071','#FFC7AA','#47261A','#2A0F04'] },
    { id:'forest', type:'accent', name:'Forest', light:['#1B6B45','#114A2F','#DDF1E6','#FFFFFF'], dark:['#6FD3A0','#A8E8C6','#153A2A','#04220F'] },
    { id:'plum',   type:'accent', name:'Plum',   light:['#7A3AA8','#572879','#EFE2F8','#FFFFFF'], dark:['#C69AF0','#DFC5F8','#35214A','#1E0B30'] },
    { id:'rose',   type:'accent', name:'Rose',   light:['#B12A5B','#7F1B40','#FBE1EA','#FFFFFF'], dark:['#F58DB0','#FBC0D3','#46202F','#33081A'] },
    { id:'bells',   type:'chime', name:'Bells',    wave:'sine',     notes:[783.99, 1174.66, 1567.98, 2349.32] },
    { id:'marimba', type:'chime', name:'Marimba',  wave:'triangle', notes:[392, 523.25, 392, 659.25, 783.99] },
    { id:'arcade',  type:'chime', name:'Arcade',   wave:'square',   notes:[659.25, 783.99, 1318.51, 1046.5, 1174.66, 1567.98] },
    { id:'dusk',    type:'chime', name:'Dusk',     wave:'sine',     notes:[440, 523.25, 659.25, 987.77] },
    { id:'goldrain',type:'confetti', name:'Gold rain',  shape:'circle',  colors:['#F5A524','#FBBF24','#FDE68A','#B7791F'] },
    { id:'stars',   type:'confetti', name:'Stars',      shape:'star',    colors:['#FDE68A','#A5D8FF','#FFFFFF','#C4B5FD'] },
    { id:'petals',  type:'confetti', name:'Petals',     shape:'petal',   colors:['#F9A8D4','#FBCFE8','#F472B6','#FDA4AF'] },
    { id:'embers',  type:'confetti', name:'Fireworks',  shape:'streak',  colors:['#F97316','#EF4444','#FACC15','#FFFFFF'] }
  ];
  const GOLD_TYPE_LABEL = { accent:'accent colour', chime:'finish chime', confetti:'confetti' };
  function goldRewardAt(n){
    if(n % 3 === 2) return { id:'gold-'+n, type:'photo', name:'A photo to keep' };
    const k = n - Math.floor((n+1)/3), first = (state.dayPictures||[])[0];
    const order = dayPicOrder((first ? first.id : '') + ':rewards').filter(i=> i < GOLD_REWARDS.length);
    return k < order.length ? GOLD_REWARDS[order[k]] : { id:'gold-'+n, type:'photo', name:'A photo to keep' };
  }
  const goldUnlocked = ()=> Array.from({ length: goldCount() }, (_, n)=> goldRewardAt(n));
  // the unlock switched on for one type, or null for the app's own; an un-ticked day can lock it again
  function cosmeticInUse(type){
    const id = (state.cosmetics || {})[type];
    return id ? goldUnlocked().find(r=> r.id === id && r.type === type) || null : null;
  }
  function applyAccentReward(){
    const r = cosmeticInUse('accent'), dark = /dark/.test(state.theme || 'light');
    ['--violet','--violet-dark','--violet-pale','--on-accent'].forEach((v, i)=>{
      if(r) document.body.style.setProperty(v, (dark ? r.dark : r.light)[i]);
      else document.body.style.removeProperty(v);
    });
  }
  function drawConfettiShape(ctx, shape, s){
    ctx.beginPath();
    if(shape === 'circle') ctx.arc(0, 0, s*0.45, 0, Math.PI*2);
    else if(shape === 'petal') ctx.ellipse(0, 0, s*0.7, s*0.32, 0, 0, Math.PI*2);
    else if(shape === 'streak') ctx.rect(-s, -1.2, s*2, 2.4);
    else for(let i = 0; i < 10; i++){ // star
      const r = i % 2 ? s*0.32 : s*0.75, a = i*Math.PI/5 - Math.PI/2;
      ctx.lineTo(Math.cos(a)*r, Math.sin(a)*r);
    }
    ctx.closePath(); ctx.fill();
  }
  /* The photos gold pieces are worth, picked when you are there to see it. Never from a collection
     behind a PIN. The link is copied, because a Pinterest collection replaces its photos daily. */
  function claimGoldPhotos(){
    const have = new Set((state.photoCards||[]).map(c=> c.id));
    const missing = goldUnlocked().filter(r=> r.type === 'photo' && !have.has(r.id));
    if(!missing.length || !appCanWrite() || state.motivation.pin) return;
    const used = new Set((state.photoCards||[]).map(c=> c.url));
    const pool = state.motivation.categories.filter(c=> !c.pin).flatMap(c=> c.images)
      .filter(i=> i && i.url && !i.videoUrl && !used.has(i.url));
    let took = false;
    missing.forEach(r=>{
      if(!pool.length) return;
      const [img] = pool.splice(Math.floor(Math.random()*pool.length), 1);
      state.photoCards.push({ id: r.id, url: img.url, day: localDateStr(new Date()) }); took = true;
    });
    if(took) save();
  }
  // the newest piece, when it is a gold one: what it unlocked, and the button that switches it on
  function goldLineHtml(p){
    const open = dayPicOpenCount(p), cell = dayPicOrder(p.id)[open-1];
    if(!open || !dayPicGoldCells(p).has(cell)) return '';
    const r = goldRewardAt(goldCount()-1);
    if(r.type === 'photo'){
      const card = (state.photoCards||[]).find(c=> c.id === r.id);
      return '<div class="gold-line"><b>Gold piece</b><span>' + (card ? 'A photo to keep is waiting in the picture’s sheet.' : 'It saves a photo from Motivation, once you have some there.') + '</span></div>';
    }
    return '<div class="gold-line"><b>Gold piece</b><span>You unlocked ' + r.name + ', a new ' + GOLD_TYPE_LABEL[r.type] + '.</span>'
      + '<button type="button" class="btn btn-ghost btn-sm" data-cosmetic="' + r.id + '">Use it</button></div>';
  }
  function goldShelfHtml(){
    const got = goldUnlocked(), looks = got.filter(r=> r.type !== 'photo');
    const ids = new Set(got.map(r=> r.id)), photos = (state.photoCards||[]).filter(c=> ids.has(c.id));
    return '<h3 class="day-pic-sub">Gold pieces</h3>'
      + '<p class="day-pic-line">' + (got.length ? got.length + ' found so far. ' : '') + 'Six of every picture’s pieces are gold. You only find out when one opens.</p>'
      + (looks.length ? '<div class="gold-chips">' + looks.map(r=>{
          const on = state.cosmetics[r.type] === r.id;
          return '<button type="button" class="gold-chip" data-cosmetic="' + r.id + '" aria-pressed="' + on + '">'
            + (r.type === 'accent' ? '<i style="background:' + (/dark/.test(state.theme||'') ? r.dark : r.light)[0] + '"></i>' : '')
            + '<b>' + r.name + '</b><span>' + (on ? 'In use' : GOLD_TYPE_LABEL[r.type]) + '</span></button>';
        }).join('') + '</div>' : '')
      + (photos.length ? '<div class="day-pic-grid" id="goldPhotos"></div>' : '');
  }
  function toggleCosmetic(id){
    const r = GOLD_REWARDS.find(x=> x.id === id);
    if(!r || !goldUnlocked().some(x=> x.id === id)) return;
    state.cosmetics[r.type] = state.cosmetics[r.type] === id ? '' : id;
    applyAccentReward(); save();
    if(state.cosmetics[r.type] && r.type === 'chime') playCelebrateChime();
    if(state.cosmetics[r.type] && r.type === 'confetti') fireConfettiBurst();
  }

  /* Draws a picture into `host`. Skipped when nothing about it changed, since the Checklists tab
     redraws on every tick and a rebuilt <img> flickers. `reveal` lifts the newest cover on screen. */
  function drawDayPic(host, p, reveal){
    const open = dayPicOpenCount(p), sig = p.id + '|' + p.url + '|' + open;
    if(host.dataset.sig === sig && !reveal) return;
    host.dataset.sig = sig;
    const order = dayPicOrder(p.id), shown = new Set(order.slice(0, open));
    const newest = open ? order[open-1] : -1, gold = dayPicGoldCells(p);
    host.innerHTML = '<img alt="" decoding="async"><span class="day-pic-covers" aria-hidden="true">'
      + order.map((_, i)=> '<i class="' + (shown.has(i) ? (reveal && i === newest ? 'is-lifting' : 'is-open') + (gold.has(i) ? ' is-gold' : '') : '') + '"></i>').join('')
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
    const today = dailiesOverallProgress().done * CHECKLIST_ITEM_EXP + activityDayExp(activityByDay()[localDateStr(new Date())]);
    const pct = v => Math.max(0, Math.min(100, v/need*100)).toFixed(1);
    return '<div class="lvl-strip-row"><b>Level ' + level + '</b>'
      + (today ? '<span class="lvl-strip-today">+' + today + ' XP today</span>' : '')
      + '<span class="lvl-strip-left">' + Math.max(0, need-into) + ' XP to Level ' + (level+1) + '</span></div>'
      + '<div class="exp-track lvl-strip-track"><div class="exp-fill" style="width:' + pct(into) + '%"></div></div>';
  }
  function renderLevelStrips(){ document.querySelectorAll('[data-level-strip]').forEach(x=>{
    x.innerHTML = (levelCurveNote && x.closest('#checklistToday') ? '<p class="lvl-strip-note">Levels cost less XP now, so yours may have jumped. Nothing was lost.</p>' : '') + levelStripHtml();
  }); }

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
    if(p) claimGoldPhotos();
    if(p) drawDayPic(host, p, true);
    el('playGold').innerHTML = p ? goldLineHtml(p) : '';
    renderLevelStrips();
  }

  /* ---------- the sheet: the picture up close, finished ones, and choosing ---------- */
  const dayPicOverlay = el('dayPicOverlay');
  let dayPicReturnFocus = null;
  function openDayPicSheet(mode, reveal){
    if(dayPicOverlay.style.display === 'none') dayPicReturnFocus = document.activeElement;
    dayPicOverlay.style.display = 'flex';
    claimGoldPhotos();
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
      + (reveal ? goldLineHtml(p) : '')
      + '<div class="lvl-strip" data-level-strip></div>'
      + (reveal ? '<div class="next-up" data-next-up="picture"></div>' : '')
      + '<button type="button" class="btn ' + (whole ? 'btn-primary' : 'btn-ghost') + ' day-pic-change" data-daypic="pick">' + (whole ? 'Choose the next picture' : 'Change picture') + '</button>'
      + goldShelfHtml()
      + (album.length ? '<h3 class="day-pic-sub">Finished</h3><div class="day-pic-grid" id="dayPicAlbum"></div>' : '');
    drawDayPic(el('dayPicLarge'), p, reveal);
    renderLevelStrips();
    if(reveal) renderNextUps();
    if(el('goldPhotos')){
      const ids = new Set(goldUnlocked().map(r=> r.id));
      state.photoCards.filter(c=> ids.has(c.id)).reverse().forEach(c=> el('goldPhotos').appendChild(dayPicTile(c.url, fmtDate(parseLocalDateStr(c.day).getTime()), '')));
    }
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
  // the chips here and the one on the finish screen
  document.addEventListener('click', e=>{
    const b = e.target.closest('[data-cosmetic]');
    if(!b) return;
    toggleCosmetic(b.dataset.cosmetic);
    if(b.closest('.gold-line')){ b.textContent = 'In use'; b.disabled = true; }
    else if(dayPicCurrent()){
      const card = dayPicOverlay.querySelector('.struggle-overlay-card'), at = card.scrollTop;
      drawDayPicView(false); card.scrollTop = at;
      const again = el('dayPicBody').querySelector('[data-cosmetic="' + b.dataset.cosmetic + '"]');
      if(again) again.focus({ preventScroll:true });
    }
  });
