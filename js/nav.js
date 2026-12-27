  /* ---------- nav ----------
     A tab switch is split in two, and the split is the whole reason switching feels immediate.

     Synchronous, in the clicked frame: the .active swap, and every TEARDOWN. A Live Match poll or
     a voice reading a mantra from the tab you just left has to stop now — deferring a teardown by
     a frame would let it run against a tab that is already gone.

     Deferred to after the browser has painted that swap: everything that FILLS the tab you are
     entering. Each render*() below rebuilds a section's innerHTML from state, and .view{display:none}
     means revealing one also costs a full layout of that subtree — with both in front of the first
     paint, the old tab stayed on screen for the sum of the two, which is what read as lag. Nothing
     is torn down on exit, so the frame that paints first shows the pane's existing content, which
     is current: renderAll() drew every tab at load and each tab re-renders itself after its own
     mutations. The only things that visibly land a frame late are the deliberate resets below
     (Goals' filter, the Jobs search), which is a frame nobody can see.

     Two frames rather than one: the first commits the class swap, the second runs after it has
     actually been painted. And navGen guards a fast double-switch — only the newest click's setup
     may run, or a queued setup for a tab you abandoned would render over the one you asked for
     (and, on Games, save() a game choice you never made). */
  let navGen = 0;
  /* Also the hook every deep link into a tab uses (insGoTo(), the calendar bubble, the habit ->
     checklist jump). Those apply a sub-tab AFTER item.click(), because the ladder below resets
     Finance to accounts and Time to clock — and now that the ladder's setup is itself queued here,
     a sub-tab applied synchronously after the click would be overwritten a frame later. Queueing
     it through the same function is what keeps "after the click" true: callbacks fire in the order
     they were queued, so the ladder's setup still runs first. */
  function afterNavPaint(fn){
    requestAnimationFrame(()=> requestAnimationFrame(fn));
  }
  document.querySelectorAll('.nav-item').forEach(t => {
    t.addEventListener('click', () => {
      const tab = t.dataset.tab;
      const wasAlreadyOpen = t.classList.contains('active');
      document.querySelectorAll('.nav-item').forEach(x=>x.classList.remove('active'));
      document.querySelectorAll('.view').forEach(x=>x.classList.remove('active'));
      t.classList.add('active');
      el('view-' + tab).classList.add('active');
      // screen readers hear which tab is open; sighted users see .active
      document.querySelectorAll('.nav-item[aria-current]').forEach(x=>x.removeAttribute('aria-current'));
      t.setAttribute('aria-current', 'page');

      /* ---- teardown: synchronous ---- */
      // stopMantraSpeech() too: a voice still reading a mantra from a tab you've left has nothing
      // on screen to explain where it's coming from.
      if(tab!=='motivation'){ stopMotivationSlideshow(); stopMantraSpeech(); stopMotVideo(); }
      // same idea for the Live Match poll loop: a timer hitting Riot every few seconds from a tab
      // you've navigated away from has nothing on screen to justify the traffic.
      if(tab!=='games'){ stopValLivePolling(); stopTftLobbyPolling(); }

      /* ---- setup: once the swap is on screen ---- */
      const gen = ++navGen;
      afterNavPaint(()=>{ if(gen === navGen) enterTab(tab, wasAlreadyOpen); });
    });
  });

  function enterTab(tab, wasAlreadyOpen){
      if(tab==='goals'){ goalFilter = 'working'; renderGoals(); }
      // Settings always opens on Appearance. Its five categories are five views of one concern
      // (like Finance and Board below, unlike the Games tab's persisted game choice), so there's
      // nothing to remember and no new state key to default.
      if(tab==='settings'){ showSettingsSubTab('appearance'); renderSettings(); renderValLocalPanel(); renderProtectedDays(); renderAppVersion(); }
      // Time holds both Clock and Countdowns — always land on Clock; showTimeSubTab() renders
      // whichever pane it reveals, and flipping the toggle renders the other one then
      if(tab==='time') showTimeSubTab('clock');
      if(tab==='habits') renderHabits();
      if(tab==='mantras') renderMantras();
      // maybeSyncPinterestCategories() here (not just at load) catches an app left open past
      // midnight — it's date-gated, so on any other open it does nothing.
      // showMotivationSubTab('slideshow') BEFORE renderMotivation(), the same order showGameSubTab()
      // uses for showTftSubTab('rank') — the pane reset is also what stops the Videos pane counting
      // as visible from the last visit, and it renders whichever pane it reveals. Slideshow is the
      // default landing pane — see index.html's #motivationContent comment.
      if(tab==='motivation'){ if(!wasAlreadyOpen) openToPinnedMotivationCategory(); showMotivationSubTab('slideshow'); renderMotivation(); maybeSyncPinterestCategories(); }
      if(tab==='checklists') renderChecklists();
      if(tab==='notes') renderNotes();
      // Board always opens on Ask. Unlike the Games tab's persisted choice, its three panes are
      // three views of one job — composing a consult — so the roster and history are places you
      // visit and come back from, not a mode you'd want the tab to remember.
      if(tab==='board') showBoardSubTab('ask');
      // showFinanceSubTab() BEFORE the renders, and the two renders rather than renderFinance():
      // that helper draws all six panes, five of which the sub-tab reset has just hidden, and each
      // of those panes already re-renders itself when its own sub-tab is revealed. Only the
      // accounts pane and the chart above it are actually on screen on entry.
      if(tab==='finance'){ showFinanceSubTab('accounts'); renderNetWorthChart(); renderFinanceAccounts(); }
      // Fitness always lands on Weight — the trend is what the tab is for, and the pane choice is
      // deliberately not persisted. showFitnessSubTab() also redraws that pane's chart now that it
      // has a real width to measure.
      if(tab==='fitness'){ renderFitness(); showFitnessSubTab('weight'); }
      // Games holds both Valorant and TFT. Unlike Time above it does NOT reset to the first pane —
      // showGameSubTab() reads the persisted choice and renders whichever game it reveals.
      if(tab==='games') showGameSubTab(state.games.active);
      // Jobs always opens on Prospect with a clean search — that's the pile that only moves if you
      // act on it (and what the nav badge counts). Mirrors Goals resetting to 'working' above.
      if(tab==='jobs'){ resetJobsView(); renderJobs(); }
      // force=true: renderInsights() no-ops unless the view is active, since renderAll() calls it
      // too and recomputing every tracker's aggregates after each unrelated save would be waste.
      if(tab==='insights') renderInsights(true);
  }

  /* ---------- mobile: sticky header shrink-on-scroll ---------- */
  (function(){
    const sidebar = document.querySelector('.sidebar');
    if(!sidebar) return;
    function onScroll(){
      if(!phoneHasTopBar()){ sidebar.classList.remove('scrolled'); return; }
      const y = window.scrollY;
      if(y > 32) sidebar.classList.add('scrolled');
      else if(y < 12) sidebar.classList.remove('scrolled');
    }
    window.addEventListener('scroll', onScroll, {passive:true});
    [phoneWidth, phoneSideways].forEach(m=> m.addEventListener('change', ()=>{ onScroll(); measureNav(); }));

    /* The goal sheets are position:fixed;inset:0 — they start above this bar, at the physical top
       of the screen. Publishing the bar's real height lets styles.css reserve exactly that much and
       no more, so a tall sheet stops short of the nav instead of covering it. It has to be measured
       rather than assumed: it shrinks on scroll (.scrolled), and its top padding grows by
       env(safe-area-inset-top) once installed as a PWA, which is the whole reason a hardcoded 6vh
       gap worked in a browser tab and failed in the installed app. */
    function measureNav(){
      document.documentElement.style.setProperty('--nav-h', (phoneHasTopBar() ? sidebar.offsetHeight : 0) + 'px');
    }
    // ResizeObserver rather than a resize/transitionend pair: it also catches the shrink-on-scroll
    // padding transition frame by frame, so the reserved gap never lags the bar it's reserving for.
    if(window.ResizeObserver) new ResizeObserver(measureNav).observe(sidebar);
    else window.addEventListener('resize', measureNav);
    measureNav();
  })();

  /* ---------- phone: bottom bar + More ----------
     Fourteen tabs didn't fit a phone as one sideways strip: six were on screen and only the open
     one had a name. So #navList is hidden there and #phoneBar shows four tabs and More, which
     opens #moreSheet with the rest.

     Both hold STAND-INS. #navList stays the only record of the tabs: their order, names, icons,
     badges, hidden state and which is open are written to it from half a dozen files, and none of
     those needs to know this exists. It is watched, redrawn from, and a tap clicks the real item,
     so the click ladder above runs exactly once and in one place. */
  const PHONE_BAR_DEFAULT = ['motivation','goals','habits','checklists'];
  const MORE_GROUPS = [
    ['Track', ['insights','goals','habits','finance','fitness','jobs']],
    ['Plan and think', ['motivation','checklists','time','notes','mantras','board']],
    ['Other', []] // whatever no group above claims, so a new tab can't go missing
  ];
  const MORE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  let moreOpen = false;

  function shownNavItems(){ return Array.from(document.querySelectorAll('#navList .nav-item:not(.nav-hidden)')); }
  // the user's picks (state.barTabs), topped up when one of them is hidden from the navbar
  function phoneBarKeys(){
    const shown = shownNavItems().map(it=>it.dataset.tab);
    const picks = Array.isArray(state.barTabs) ? state.barTabs : [];
    return picks.concat(PHONE_BAR_DEFAULT, shown)
      .filter((k,i,a)=> shown.includes(k) && a.indexOf(k) === i).slice(0, 4);
  }
  function liveBadges(item){
    return Array.from(item.querySelectorAll('.nav-badge')).filter(b=> b.style.display !== 'none' && b.textContent.trim());
  }
  // on the bar a badge is only a dot: "something here", with the number left to a screen reader.
  // Yellow only when a failed check is all there is to report.
  function badgeDot(badges){
    if(!badges.length) return '';
    return '<span class="pb-dot'+(badges.every(b=>b.classList.contains('nav-badge-warn'))?' is-warn':'')+'"><span class="pb-sr"> ('+escapeHtml(badges.map(b=>b.textContent.trim()).join(', '))+')</span></span>';
  }
  function standInHtml(item, cls, asDot){
    const icon = item.querySelector('svg'), on = item.classList.contains('active');
    return '<button class="'+cls+(on?' active':'')+(item.classList.contains('wish-glow')?' wish-glow':'')+'" type="button" data-go="'+item.dataset.tab+'"'+(on?' aria-current="page"':'')+'>'
      + '<span class="pb-ico">'+(icon ? icon.outerHTML : '')+'</span>'
      + '<span class="pb-label">'+escapeHtml(item.querySelector('.nav-label').textContent)+'</span>'
      + (asDot ? badgeDot(liveBadges(item)) : liveBadges(item).map(b=>'<span class="pb-badge'+(b.classList.contains('nav-badge-warn')?' is-warn':'')+'">'+escapeHtml(b.textContent.trim())+'</span>').join(''))
      + '</button>';
  }
  // redraws only what changed, and hands focus back to the same button when it does
  function fillStandIns(box, html){
    if(box._html === html) return;
    const held = box.contains(document.activeElement) ? document.activeElement.dataset.go : null;
    box._html = html; box.innerHTML = html;
    const again = held && box.querySelector('[data-go="'+held+'"]');
    if(again) again.focus({ preventScroll:true });
  }
  function renderPhoneBar(){
    const bar = el('phoneBar'), card = el('moreCard'); if(!bar || !card) return;
    const items = shownNavItems(), keys = phoneBarKeys();
    const byKey = {}; items.forEach(it=>{ byKey[it.dataset.tab] = it; });
    const rest = items.filter(it=> !keys.includes(it.dataset.tab));
    const openInRest = rest.some(it=>it.classList.contains('active'));
    if(!rest.length) moreOpen = false;

    const dot = badgeDot(rest.reduce((a,it)=> a.concat(liveBadges(it)), []));
    fillStandIns(bar, keys.map(k=>standInHtml(byKey[k], 'pb-item', true)).join('')
      + (rest.length ? '<button class="pb-item'+(openInRest?' active':'')+'" type="button" data-go="more" aria-haspopup="dialog" aria-expanded="'+moreOpen+'"'
          + (dot ? ' aria-label="More, something in it needs a look"' : '')+'><span class="pb-ico">'+MORE_ICON+'</span><span class="pb-label">More</span>'+dot+'</button>' : ''));

    const claimed = MORE_GROUPS.reduce((a,g)=>a.concat(g[1]), []);
    fillStandIns(card, MORE_GROUPS.map(([name, tabs])=>{
      const mine = rest.filter(it=> tabs.length ? tabs.includes(it.dataset.tab) : !claimed.includes(it.dataset.tab));
      return mine.length ? '<div class="more-h">'+name+'</div><div class="more-grid">'+mine.map(it=>standInHtml(it, 'more-item')).join('')+'</div>' : '';
    }).join(''));
    el('moreSheet').style.display = moreOpen ? '' : 'none';
    // a tab under More has no name on screen, so its page heading comes back (styles.css)
    document.body.classList.toggle('tab-in-more', openInRest);
  }
  function setMoreOpen(open){
    if(open === moreOpen) return;
    moreOpen = open;
    renderPhoneBar();
    if(open) el('moreCard').focus({ preventScroll:true });
  }
  (function(){
    const bar = el('phoneBar'), sheet = el('moreSheet');
    const go = e=>{
      const b = e.target.closest('[data-go]');
      if(!b){ if(e.target === sheet) setMoreOpen(false); return; }
      if(b.dataset.go === 'more'){ setMoreOpen(!moreOpen); return; }
      setMoreOpen(false);
      const item = document.querySelector('#navList .nav-item[data-tab="'+b.dataset.go+'"]');
      if(item) item.click();
    };
    bar.addEventListener('click', go);
    sheet.addEventListener('click', go);
    document.addEventListener('keydown', e=>{
      if(e.key !== 'Escape' || !moreOpen) return;
      setMoreOpen(false);
      const more = bar.querySelector('[data-go="more"]'); if(more) more.focus();
    });
    let queued = false;
    new MutationObserver(()=>{
      if(queued) return;
      queued = true;
      requestAnimationFrame(()=>{ queued = false; renderPhoneBar(); });
    }).observe(el('navList'), { subtree:true, childList:true, characterData:true, attributes:true, attributeFilter:['class','style'] });
    renderPhoneBar();
  })();

  /* The mobile tab switcher — a bottom-right FAB you held and slid from to pick a tab — used to
     live here, and its markup and CSS went with it. Its corner then held js/quickactions.js's
     sleep toggle, which has also been removed. Tabs are changed from the navbar only. */

  /* ---------- phone: swipe left or right to the next tab ----------
     The order is the bar's: its tabs, left to right, then everything under More in the order More
     lists it. It stops at both ends rather than wrapping.

     An earlier version of this was removed because every carousel, chart and scrolling strip had to
     opt out of it one at a time. This one asks the page instead, so nothing has to know about it:
     a swipe is left alone if it starts on something that scrolls sideways, on something that has
     already claimed sideways drags for itself (touch-action, which the slideshow and the charts
     set), on a field, or on anything fixed over the page. The bar itself always works. */
  function swipeOrder(){
    const bar = phoneBarKeys(), shown = shownNavItems().map(it=>it.dataset.tab).filter(k=> !bar.includes(k));
    const claimed = MORE_GROUPS.reduce((a,g)=>a.concat(g[1]), []);
    return bar.concat(...MORE_GROUPS.map(g=> shown.filter(k=> g[1].length ? g[1].includes(k) : !claimed.includes(k))));
  }
  function swipeIsTaken(target){
    // the two bars, and the bare page below a short tab, are always fair game
    if(target.closest('#phoneBar, .sidebar') || target === document.body || target === document.documentElement) return false;
    const main = document.querySelector('.main');
    if(!main.contains(target)) return true;      // a sheet, a dialog, a popup
    if(target.closest('input, textarea, select, [contenteditable="true"]')) return true;
    for(let n = target; n && n !== main; n = n.parentElement){
      const cs = getComputedStyle(n);
      if(/pan-y|none/.test(cs.touchAction) || cs.position === 'fixed') return true;
      if(/auto|scroll/.test(cs.overflowX) && n.scrollWidth > n.clientWidth + 1) return true;
    }
    return false;
  }
  function swipeTab(dir){
    const order = swipeOrder(), open = document.querySelector('#navList .nav-item.active');
    const at = open ? order.indexOf(open.dataset.tab) : -1, next = order[at + dir];
    if(at < 0 || !next) return;
    document.querySelector('#navList .nav-item[data-tab="'+next+'"]').click();
    window.scrollTo(0, 0);
    // a short slide the way you went, so it reads as movement and not as the page being replaced
    const view = el('view-'+next), cls = dir > 0 ? 'swipe-in-next' : 'swipe-in-prev';
    view.classList.add(cls);
    setTimeout(()=> view.classList.remove(cls), 220);
  }
  (function(){
    let s = null; // { x, y, t }
    document.addEventListener('touchstart', e=>{
      s = null;
      if(e.touches.length !== 1 || moreOpen || !el('phoneBar').offsetHeight) return;
      const t = e.touches[0];
      if(t.clientX < 20 || t.clientX > window.innerWidth - 20) return; // the browser's own back and forward
      const field = document.activeElement;
      if(field && field.matches('input, textarea, select, [contenteditable="true"]')) return; // mid-typing
      if(!(e.target instanceof Element) || swipeIsTaken(e.target)) return;
      s = { x: t.clientX, y: t.clientY, t: Date.now() };
    }, { passive:true });
    document.addEventListener('touchmove', e=>{ if(e.touches.length !== 1) s = null; }, { passive:true });
    document.addEventListener('touchcancel', ()=>{ s = null; }, { passive:true });
    document.addEventListener('touchend', e=>{
      const from = s; s = null;
      if(!from || !e.changedTouches.length) return;
      const dx = e.changedTouches[0].clientX - from.x, dy = e.changedTouches[0].clientY - from.y;
      // quick, long enough, and clearly sideways: a slow drag is a sub-tab being moved or text being selected
      if(Date.now() - from.t > 600 || Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 2) return;
      const sel = window.getSelection();
      if((sel && !sel.isCollapsed) || document.querySelector('.subtab-sorting')) return;
      swipeTab(dx < 0 ? 1 : -1);
    }, { passive:true });
  })();

