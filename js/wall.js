  /* ================= THE WALL =================
     What the Goals tab shows: Now, Next and Someday as big cards, and Memories for what is done.
     README, "The wall". goals.js owns the goal itself, its sheet and the list; this file only
     decides which shelf a goal is on and draws it.

     The shelf is READ from the goal, never stored as one:
       now      workingOn, and one of the first WALL_NOW_MAX by wallNowOrder()
       next     the rest of workingOn, or put there by hand (g.next)
       someday  everything else that is open
       done     100%, under Memories, or under Small wins
       letgo    put away from the Sunday recap (g.letGoAt): out of every suggestion, never deleted
     so a fourth goal in Now pushes the last one to Next, and it comes back when a place opens.

     Fields on a goal, all optional and never defaulted (a default written on load would look like an
     edit to js/live.js): nowAt, next, nextAt, letGoAt, askedAt, memoryUrl, memoryLine,
     doneDateKnown, small, requiredNetWorthCcy. */
  const WALL_NOW_MAX = 3;
  const WALL_SOMEDAY_FIRST = 8;    // shown before "Show all"
  const MEM_UNDATED_FIRST = 6, MEM_SMALL_FIRST = 5;
  const NUDGE_QUIET_DAYS = 21;     // untouched this long before the Sunday recap asks about it
  let wallPane = 'wall', wallAllSomeday = false, memAllUndated = false, memAllSmall = false;

  const wallAttr = s => escapeHtml(String(s)).replace(/"/g, '&quot;'); // escapeHtml() leaves double quotes alone
  const goalIsOpen = g => goalProgress(g) < 100 && !g.letGoAt;

  /* ---------- shelves ---------- */
  function wallNowOrder(a, b){
    return (b.nowAt||0) - (a.nowAt||0)                                          // put there by hand
      || (a.targetDate||'9999').localeCompare(b.targetDate||'9999')            // then what is due
      || goalProgress(b) - goalProgress(a) || (b.workingOnAt||0) - (a.workingOnAt||0);
  }
  function wallNowGoals(){ return state.goals.filter(g=> g.workingOn && goalIsOpen(g)).sort(wallNowOrder).slice(0, WALL_NOW_MAX); }
  function wallNextGoals(now){
    const open = state.goals.filter(g=> goalIsOpen(g) && !now.includes(g));
    return open.filter(g=> g.workingOn).sort(wallNowOrder)
      .concat(open.filter(g=> !g.workingOn && g.next).sort((a,b)=> (a.nextAt||0) - (b.nextAt||0)));
  }
  function wallSomedayGoals(){
    return state.goals.filter(g=> goalIsOpen(g) && !g.workingOn && !g.next)
      .sort((a,b)=> (b.starred?1:0) - (a.starred?1:0) || (TIER_ORDER[b.tier||'']||0) - (TIER_ORDER[a.tier||'']||0));
  }
  function goalShelf(g){
    if(goalProgress(g) === 100) return 'done';
    if(g.letGoAt) return 'letgo';
    if(g.workingOn) return wallNowGoals().includes(g) ? 'now' : 'next';
    return g.next ? 'next' : 'someday';
  }
  function moveGoalTo(g, shelf){
    if(shelf === 'now'){ if(!g.workingOn) markWorkingOn(g, true); g.nowAt = Date.now(); g.next = false; }
    else { if(g.workingOn) markWorkingOn(g, false); g.nowAt = null; g.next = shelf === 'next'; if(g.next) g.nextAt = Date.now(); }
    g.letGoAt = shelf === 'letgo' ? Date.now() : null;
    touchGoal(g); save(); renderGoals();
  }

  /* ---------- distance: how far net worth is from what a goal asks for ----------
     The number was typed next to the app's own currency, so it is read in that one. Older records
     don't say which; an edit from now on keeps it (requiredNetWorthCcy). */
  function goalNeed(g){
    const need = parseFloat(g.requiredNetWorth);
    if(!(need > 0)) return null;
    const ccy = g.requiredNetWorthCcy || (state.profile && state.profile.netWorthCurrency) || 'USD';
    const have = Math.max(0, convertAmt(getNetWorthNum(), 'USD', ccy));
    return { need, ccy, left: Math.max(0, need - have), pct: Math.min(100, Math.floor(have / need * 100)) };
  }
  function wallMoney(v, ccy){
    if(v < 1e6) return ccySymbol(ccy) + Math.ceil(v).toLocaleString();
    return ccySymbol(ccy) + (Math.round(v / 1e5) / 10).toLocaleString() + ' million';
  }
  const needText = n => n.left > 0 ? wallMoney(n.left, n.ccy) + ' to go' : 'Within reach now';

  function wallDue(g){
    const d = parseLocalDateStr(g.targetDate), days = daysLeft(g.targetDate);
    const day = new Date(d).toLocaleDateString('en-GB', { weekday:'long', day:'numeric', month:'long' });
    return (days < 0 ? 'Was due ' : 'Due ') + (days === 0 ? 'today' : day);
  }

  /* ---------- posters: what a goal without a photo looks like ---------- */
  const POSTERS = [['#EFE9DD','#17130C'],['#1D4ED8','#FFFFFF'],['#14532D','#FFFFFF'],['#F5B82E','#1D1502'],
    ['#6D2450','#FFFFFF'],['#B83A1B','#FFFFFF'],['#0E5A66','#FFFFFF'],['#CFE3F5','#0E2233']];
  let posterLast = [];             // the last two used: in two columns those are the card beside and the one above
  function posterInk(hex){
    const c = [1,3,5].map(i=>{ const v = parseInt(hex.substr(i, 2), 16)/255; return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); });
    return .2126*c[0] + .7152*c[1] + .0722*c[2] > .19 ? '#120F0A' : '#FFFFFF';
  }
  // the goal's own colour, else one that stays the same for that goal and differs from its neighbour
  function posterOf(g, apart){
    if(/^#[0-9a-f]{6}$/i.test(g.color||'')){ posterLast = posterLast.slice(-1).concat(-1); return [g.color, posterInk(g.color)]; }
    let h = 0;
    for(const ch of String(g.id)) h = (h*31 + ch.charCodeAt(0)) >>> 0;
    h %= POSTERS.length;
    if(apart){ while(posterLast.includes(h)) h = (h + 3) % POSTERS.length; posterLast = posterLast.slice(-1).concat(h); }
    return POSTERS[h];
  }
  // big words when there are few, and never one too long for a half-width card
  function posterSize(title){
    const word = Math.max(...title.split(/\s+/).map(w=> w.length));
    if(word > 13) return 'is-s';
    if(title.length <= 16 && word <= 9) return 'is-l';
    return title.length <= 30 && word <= 11 ? 'is-m' : 'is-s';
  }

  const WALL_CAM = '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M2 6h3l1.500-2h5L13 6h3v8.500H2z" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linejoin="round"/><circle cx="9" cy="10" r="2.500" fill="none" stroke="currentColor" stroke-width="1.700"/></svg>';
  const wallBar = pct => '<span class="wall-bar"><i style="width:' + Math.max(2, pct) + '%"></i></span>';

  function wallCardHtml(g, size, shelf){
    const img = g.imageUrl, steps = g.subtasks.length, done = g.subtasks.filter(s=> s.done).length;
    const next = g.subtasks.find(s=> !s.done), need = shelf === 'someday' ? goalNeed(g) : null;
    let foot = '', said = '';
    if(need){ said = needText(need); foot = wallBar(need.pct) + '<span class="wall-note">' + escapeHtml(said) + '</span>'; }
    else if(shelf === 'now' && next){
      said = 'Next: ' + next.title;
      foot = (steps <= 12 ? '<span class="wall-steps">' + g.subtasks.map(s=> '<i' + (s.done ? ' class="on"' : '') + '></i>').join('') + '</span>' : wallBar(goalProgress(g)))
        + '<span class="wall-note is-next">' + escapeHtml(said) + '</span>';
    }
    else if(steps){ said = done + ' of ' + steps + (steps === 1 ? ' step done' : ' steps done'); foot = '<span class="wall-note">' + said + '</span>'; }
    else if(shelf === 'now'){ said = 'Pick a first step'; foot = '<span class="wall-note">' + said + '</span>'; }
    else if(!img){ said = 'No photo yet'; foot = '<span class="wall-note is-cam">' + WALL_CAM + 'Add a photo</span>'; }
    const due = shelf !== 'someday' && g.targetDate ? wallDue(g) : '';
    const p = img ? null : posterOf(g, true);
    return '<button type="button" class="wall-card ' + size + (img ? ' has-img' : ' ' + posterSize(g.title)) + '" data-goal-id="' + wallAttr(g.id) + '"'
      + ' aria-label="' + wallAttr([g.title, due, said].filter(Boolean).join('. ')) + '"' + (p ? ' style="--p-bg:' + p[0] + ';--p-ink:' + p[1] + '"' : '') + '>'
      + (img ? '<img src="' + wallAttr(img) + '" alt="" loading="lazy" decoding="async">' : '')
      + '<span class="wall-cap">' + (due ? '<span class="wall-due">' + escapeHtml(due) + '</span>' : '')
      + '<span class="wall-name">' + escapeHtml(g.title) + '</span>' + (foot ? '<span class="wall-foot">' + foot + '</span>' : '') + '</span></button>';
  }
  // tall, short, short, tall: in two columns each side gets one of both
  const wallGrid = (goals, shelf)=> goals.map((g, i)=> wallCardHtml(g, i%4 === 0 || i%4 === 3 || g.title.length > 44 ? 'is-tall' : 'is-short', shelf)).join('');

  function renderWall(){
    const now = wallNowGoals(), next = wallNextGoals(now), someday = wallSomedayGoals();
    const done = state.goals.filter(g=> goalProgress(g) === 100).length, open = now.length + next.length + someday.length;
    el('wallCount').textContent = state.goals.length ? done + ' done, ' + open + ' still to live' : 'Nothing here yet. Add the first thing you want to live.';
    const isWall = wallPane === 'wall';
    el('wallToggle').querySelectorAll('button').forEach(b=>{ const on = b.dataset.wall === wallPane; b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on)); });
    el('wallPane').hidden = !isWall; el('memPane').hidden = isWall;
    if(!isWall){ renderMemories(); return; }

    posterLast = [];
    el('wallNow').innerHTML = now.map((g, i)=> wallCardHtml(g, i ? 'is-half' : 'is-hero', 'now')).join('')
      || '<p class="wall-empty">Nothing here yet. Open anything below and tap <b>Move to Now</b>.</p>';
    el('wallNow').dataset.n = now.length;
    el('wallNextSec').hidden = !next.length;
    el('wallNext').innerHTML = wallGrid(next, 'next');
    const shown = wallAllSomeday ? someday : someday.slice(0, WALL_SOMEDAY_FIRST);
    el('wallSomedaySec').hidden = !someday.length;
    el('wallSomedayNote').hidden = !shown.some(goalNeed);
    el('wallSomeday').innerHTML = wallGrid(shown, 'someday');
    const more = el('wallMoreBtn');
    more.hidden = someday.length <= WALL_SOMEDAY_FIRST;
    more.textContent = wallAllSomeday ? 'Show fewer' : 'Show all ' + someday.length;
  }

  /* ---------- memories ---------- */
  // Finished within the hour it was written down: it happened before the list did, so the date is
  // when it was typed and not when it was lived.
  const memDateKnown = g => !!g.doneDateKnown || !g.completedAt || g.completedAt - (g.createdAt||0) > 36e5;
  // the two lowest tiers without a photo, unless you moved it yourself
  const memIsSmall = g => typeof g.small === 'boolean' ? g.small : /^[FB]$/.test(g.tier||'') && !g.imageUrl && !g.memoryUrl && !g.starred;
  const memDay = g => new Date(g.completedAt||Date.now()).toLocaleDateString('en-GB', { day:'numeric', month:'long' });

  function memCardHtml(g, big){
    const img = g.memoryUrl || g.imageUrl, known = memDateKnown(g), p = img ? null : posterOf(g, true);
    return '<div class="mem-card' + (big ? ' is-big' : '') + '">'
      + '<button type="button" class="mem-pic' + (img ? '' : ' is-poster') + '" data-goal-id="' + wallAttr(g.id) + '" aria-label="Open ' + wallAttr(g.title) + '"' + (p ? ' style="--p-bg:' + p[0] + ';--p-ink:' + p[1] + '"' : '') + '>'
      + (img ? '<img src="' + wallAttr(img) + '" alt="" loading="lazy" decoding="async">' : '<span class="wall-name ' + posterSize(g.title) + '" aria-hidden="true">' + escapeHtml(g.title) + '</span>') + '</button>'
      + (known ? '<div class="mem-date">' + memDay(g) + '</div>' : '')
      + (img ? '<div class="mem-name">' + escapeHtml(g.title) + '</div>' : '')
      + (g.memoryLine ? '<p class="mem-line">' + escapeHtml(g.memoryLine) + '</p>' : '')
      + (known && g.memoryLine ? '' : '<button type="button" class="mem-ask" data-mem-edit="' + wallAttr(g.id) + '">' + (known ? 'Write a line about it' : 'When was this?') + '</button>') + '</div>';
  }
  function renderMemories(){
    const done = state.goals.filter(g=> goalProgress(g) === 100).sort((a,b)=> (b.completedAt||0) - (a.completedAt||0));
    const small = done.filter(memIsSmall), rest = done.filter(g=> !memIsSmall(g));
    const dated = rest.filter(memDateKnown), undated = rest.filter(g=> !memDateKnown(g)), years = {};
    dated.forEach(g=>{ const y = new Date(g.completedAt||Date.now()).getFullYear(); (years[y] = years[y] || []).push(g); });
    posterLast = [];
    let html = done.length ? '' : '<p class="wall-empty">Finish something on the wall and it is kept here.</p>';
    Object.keys(years).sort((a,b)=> b - a).forEach(y=>{
      html += '<section class="mem-sec"><h2 class="mem-year">' + y + '</h2><div class="mem-grid">' + years[y].map((g, i)=> memCardHtml(g, i === 0)).join('') + '</div></section>';
    });
    if(undated.length){
      const list = memAllUndated ? undated : undated.slice(0, MEM_UNDATED_FIRST);
      html += '<section class="mem-sec"><h2 class="wall-h">Before you kept dates</h2><p class="wall-sub">Add a date and it joins its year</p><div class="mem-grid">'
        + list.map(g=> memCardHtml(g, false)).join('') + '</div>'
        + (undated.length > MEM_UNDATED_FIRST ? '<button type="button" class="wall-more" data-mem-more="undated">' + (memAllUndated ? 'Show fewer' : 'Show all ' + undated.length) + '</button>' : '') + '</section>';
    }
    if(small.length){
      const list = memAllSmall ? small : small.slice(0, MEM_SMALL_FIRST);
      html += '<section class="mem-small"><h2 class="wall-h">Small wins</h2><p class="wall-sub">Off the wall, but they still count for XP</p>'
        + list.map(g=> '<button type="button" class="mem-row" data-goal-id="' + wallAttr(g.id) + '">' + escapeHtml(g.title) + '</button>').join('')
        + (small.length > MEM_SMALL_FIRST ? '<button type="button" class="mem-ask" data-mem-more="small">' + (memAllSmall ? 'Show fewer' : 'Show all ' + small.length) + '</button>' : '') + '</section>';
    }
    el('memPane').innerHTML = html;
  }

  function showWallPane(which){ wallPane = which; renderWall(); }
  el('wallToggle').addEventListener('click', e=>{ const b = e.target.closest('[data-wall]'); if(b) showWallPane(b.dataset.wall); });
  el('wallMoreBtn').addEventListener('click', ()=>{ wallAllSomeday = !wallAllSomeday; renderWall(); });
  el('wallListBtn').addEventListener('click', ()=> openGoalList('all'));
  // inside the tap, or an iPhone gives the field no keyboard
  el('wallAddBtn').addEventListener('click', ()=>{ openGoalList('all'); el('newGoalInput').focus({ preventScroll:true }); });
  el('view-goals').addEventListener('click', e=>{
    const more = e.target.closest('[data-mem-more]'), edit = e.target.closest('[data-mem-edit]'), card = e.target.closest('[data-goal-id]');
    if(more){ if(more.dataset.memMore === 'small') memAllSmall = !memAllSmall; else memAllUndated = !memAllUndated; renderMemories(); }
    else if(edit) openMemory(edit.dataset.memEdit, true);
    else if(card){ const g = state.goals.find(x=> x.id === card.dataset.goalId); if(g) openGoalModal(g); }
  });

  /* ---------- finishing one ----------
     Closing the sheet keeps whatever is in it, however it is closed: a line typed and then swiped
     away was still meant. "Undo" is the one way out that keeps nothing. */
  let memNow = null, memWaiting = null; // { id, edit, undo, date, line, url }
  const memSheet = createSheet('goalFinishOverlay', 'goalFinishBody', {
    onClose: ()=> commitMemory(),
    onHidden: ()=>{ el('goalFinishBody').innerHTML = ''; }
  });
  function finishGoal(g){
    const undo = g.subtasks.filter(s=> !s.done).map(s=> s.id);
    if(g.subtasks.length) g.subtasks.forEach(s=>{ if(!s.done) setSubtaskDone(s, true); }); else g.manualDone = true;
    touchGoal(g); goalFinished(g, undo);
  }
  // every way of reaching 100% by hand comes through here: the sheet's button, its last step, the list
  function goalFinished(g, undo){
    g.letGoAt = null; g.doneDateKnown = true;
    updateCompletionMeta(g); save(); renderGoals();
    openMemory(g.id, false, undo);
  }
  function openMemory(id, edit, undo){
    // finishing one can raise the level, and that popup goes first (closeLevelUp() opens this after)
    if(levelUpOpen){ memWaiting = { id, edit, undo }; return; }
    const g = state.goals.find(x=> x.id === id);
    if(!g || goalProgress(g) !== 100) return;
    if(openGoalModalId) closeGoalModal();
    const known = memDateKnown(g), img = g.memoryUrl || '';
    memNow = { id, edit, undo, url: null, date: known ? localDateStr(new Date(g.completedAt||Date.now())) : '' };
    memNow.was = memNow.date;
    el('goalFinishBody').innerHTML = '<span class="goal-sheet-grip" aria-hidden="true"></span>'
      + '<button type="button" class="fin-x" data-fin="close" aria-label="Close"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 4l12 12M16 4L4 16" stroke="currentColor" stroke-width="2.600" stroke-linecap="round"/></svg></button>'
      + '<h2 class="fin-title" id="goalFinishTitle">' + (edit ? 'What do you remember?' : 'You did it.') + '</h2><p class="fin-name">' + escapeHtml(g.title) + '</p>'
      + '<label class="fin-photo' + (img ? ' has-img' : '') + '" id="finPhoto">' + (img ? '<img src="' + wallAttr(img) + '" alt="">' : '')
      + '<span>' + (img ? 'Change photo' : 'Add a photo from that day') + '</span><input type="file" accept="image/*" id="finFile"></label>'
      + '<label class="fin-lbl" for="finDate">When was it?</label><input type="date" id="finDate" max="' + localDateStr(new Date()) + '" value="' + memNow.date + '">'
      + '<label class="fin-lbl" for="finLine">How did it feel?</label><textarea id="finLine" rows="3" maxlength="240" placeholder="One line is enough"></textarea>'
      + '<button type="button" class="fin-keep" data-fin="keep">Keep this memory</button>'
      + (edit ? '' : '<button type="button" class="fin-later" data-fin="undo">Not done yet, undo</button>');
    el('finLine').value = g.memoryLine || '';
    memSheet.open('.fin-x');
  }
  function commitMemory(){
    const m = memNow; memNow = null;
    const g = m && state.goals.find(x=> x.id === m.id);
    if(!g || m.skip || goalProgress(g) !== 100) return;
    const line = el('finLine').value.trim(), date = el('finDate').value;
    let changed = false;
    if(line !== (g.memoryLine||'')){ g.memoryLine = line; changed = true; }
    if(date && date !== m.was && date <= localDateStr(new Date())){
      const [y, mo, d] = date.split('-').map(Number), t = new Date(g.completedAt||Date.now());
      g.completedAt = new Date(y, mo-1, d, t.getHours(), t.getMinutes(), t.getSeconds()).getTime();
      g.doneDateKnown = true; changed = true;
    }
    if(changed){ save(); renderGoals(); }
  }
  el('goalFinishBody').addEventListener('change', e=>{
    if(e.target.id !== 'finFile' || !e.target.files[0] || !memNow) return;
    const id = memNow.id, box = el('finPhoto'), file = e.target.files[0];
    box.querySelector('span').textContent = 'Saving your photo…';
    // the sheet may be gone by the time it lands, and the photo still belongs to the goal
    uploadCompressedImage(file, 1000, 0.78, 'goals').then(url=>{
      const g = state.goals.find(x=> x.id === id);
      if(!g){ deleteStorageImage(url); return; }
      const old = g.memoryUrl;
      g.memoryUrl = url; save(); renderGoals(); deleteStorageImage(old);
      if(!memNow || memNow.id !== id) return;
      const pic = box.querySelector('img') || box.insertBefore(document.createElement('img'), box.firstChild);
      pic.alt = ''; pic.src = url; box.classList.add('has-img'); box.querySelector('span').textContent = 'Change photo';
    }).catch(err=>{ if(memNow && memNow.id === id) box.querySelector('span').textContent = err.message; });
  });
  el('goalFinishBody').addEventListener('click', e=>{
    const b = e.target.closest('[data-fin]');
    if(!b || !memNow) return;
    const m = memNow;
    if(b.dataset.fin === 'undo'){
      m.skip = true; memSheet.close();
      const g = state.goals.find(x=> x.id === m.id);
      if(g){
        const back = m.undo && m.undo.length ? m.undo : g.subtasks.slice(-1).map(s=> s.id);
        g.subtasks.forEach(s=>{ if(back.includes(s.id)) setSubtaskDone(s, false); });
        g.manualDone = false; g.doneDateKnown = false; touchGoal(g); updateCompletionMeta(g); save(); renderGoals();
      }
      return;
    }
    memSheet.close();
    if(b.dataset.fin === 'keep'){ showWallPane('memories'); if(!goalListOpen && el('view-goals').classList.contains('active') && !m.edit) window.scrollTo(0, 0); }
  });

  /* ---------- the Sunday question ----------
     One goal nobody has touched in weeks, on a card in the recap (js/recap.js). Answering is the only
     thing that writes; not answering asks about the same one next week. */
  const nudgeTouched = g => Math.max(g.updatedAt||0, g.createdAt||0, g.askedAt||0);
  function nudgePick(){
    if(!appCanWrite() || insTabHidden('goals')) return null;
    const before = Date.now() - NUDGE_QUIET_DAYS*864e5;
    return state.goals.filter(g=> goalIsOpen(g) && !g.workingOn && !g.next && nudgeTouched(g) < before).sort((a,b)=> nudgeTouched(a) - nudgeTouched(b))[0] || null;
  }
  function nudgeCardHtml(g){
    const p = posterOf(g, false), img = g.imageUrl;
    const since = new Date(nudgeTouched(g)).toLocaleDateString('en-GB', { day:'numeric', month:'long' });
    return '<section class="recap-card is-nudge" data-nudge-goal="' + wallAttr(g.id) + '"><div class="recap-lbl">Still want this one?</div>'
      + '<div class="nudge-pic' + (img ? ' has-img' : '') + '" style="--p-bg:' + p[0] + ';--p-ink:' + p[1] + '">' + (img ? '<img src="' + wallAttr(img) + '" alt="">' : '')
      + '<div class="wall-cap"><span class="wall-name is-m">' + escapeHtml(g.title) + '</span><span class="wall-note">Not touched since ' + since + '</span></div></div>'
      + '<div class="nudge-acts"><button type="button" class="btn btn-primary" data-nudge="next">Do it next</button>'
      + '<button type="button" class="btn btn-ghost" data-nudge="keep">Keep for someday</button><button type="button" class="btn btn-ghost" data-nudge="letgo">Let it go</button></div></section>';
  }
  function nudgeAnswer(btn){
    const card = btn.closest('[data-nudge-goal]'), g = state.goals.find(x=> x.id === card.dataset.nudgeGoal), acts = card.querySelector('.nudge-acts');
    if(!g) return;
    const what = btn.dataset.nudge;
    if(what === 'undo'){ g.askedAt = null; g.next = false; g.letGoAt = null; }
    else { g.askedAt = Date.now(); g.next = what === 'next'; if(g.next) g.nextAt = Date.now(); g.letGoAt = what === 'letgo' ? Date.now() : null; }
    save(); renderGoals();
    acts.innerHTML = what === 'undo'
      ? '<button type="button" class="btn btn-primary" data-nudge="next">Do it next</button><button type="button" class="btn btn-ghost" data-nudge="keep">Keep for someday</button><button type="button" class="btn btn-ghost" data-nudge="letgo">Let it go</button>'
      : '<p class="nudge-said" role="status">' + { next:'It’s on your Next shelf.', keep:'Kept in Someday.', letgo:'Let go. It’s kept in your list, under Let go.' }[what] + '</p><button type="button" class="btn btn-ghost" data-nudge="undo">Undo</button>';
    acts.querySelector('button').focus({ preventScroll:true });
  }
