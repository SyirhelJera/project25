  /* ================= MOTIVATION ================= */
  // The active collection is tracked by id, not by position: the display order is derived
  // (see orderedMotivationCategories) and shifts under you whenever a collection is renamed,
  // pinned, or gains images — an index would then silently point at a different collection.
  let motivationActiveCatId = '';
  let motivationSlideIdx = {};    // { [categoryId]: image index }, remembered per category
  let motivationTimer = null;
  // Unlock state survives reloads (localStorage, so it's per-device and never rides along in the
  // shared blob). Nothing re-locks on its own — "Lock now" / 🔒 are the only way back, which is
  // the point: this is a privacy screen, not a security boundary.
  const MOTIVATION_UNLOCK_KEY = 'motivation-unlocks';
  let motivationUnlocked = false;  // tab-level; hydrated from storage below
  let motivationUnlockedCats = {}; // { [categoryId]: true }; hydrated from storage below
  (function loadMotivationUnlocks(){
    try{
      const saved = JSON.parse(localStorage.getItem(MOTIVATION_UNLOCK_KEY) || 'null');
      if(!saved || typeof saved !== 'object') return;
      motivationUnlocked = !!saved.tab;
      if(saved.cats && typeof saved.cats === 'object') motivationUnlockedCats = saved.cats;
    }catch(e){}
  })();
  function persistMotivationUnlocks(){
    try{ localStorage.setItem(MOTIVATION_UNLOCK_KEY, JSON.stringify({ tab: motivationUnlocked, cats: motivationUnlockedCats })); }catch(e){}
  }
  let motivationSuppressClick = false; // true briefly after a swipe, so it doesn't also fire as a tap-to-advance
  // Which pane of the tab is showing: 'slideshow' | 'videos'. A module-level variable
  // rather than a state key, like tftActiveSubtab — these are two views of one concern (the
  // Finance/Time ruling, not the Games one), so it RESETS on tab entry. That reset lives in
  // js/nav.js and must not move into renderMotivation(), which renderAll() runs after every save
  // and would snap you out of the Videos pane mid-edit.
  //
  // Its INITIAL value has to be 'slideshow', matching index.html's static markup, and not merely the
  // showMotivationSubTab('slideshow') call in js/nav.js's tab-click handler — Motivation is the app's
  // hardcoded landing tab (the only nav-item marked active in the static HTML, with no persisted
  // "last tab"), so it is already .active on first paint and nothing ever clicks it. A stale
  // default here, back when Self was the landing pane, left renderMotivation() taking the slideshow
  // branch for a pane that was never shown. The markup, this value and nav.js have to name the
  // same pane.
  let motivationActiveSubtab = 'slideshow';
  const MOTIVATION_INTERVAL_MS = 5000;
  // A video slide runs until the clip ends; this is only the ceiling, so one long pin can't park
  // the slideshow on itself indefinitely.
  const MOTIVATION_VIDEO_MAX_MS = 30000;
  // Set once the browser refuses an autoplay (no user gesture yet, or data-saver). While it's set
  // every slide is treated as a still, which is why it's cleared on the next real tap — by then
  // we're inside a gesture and play() will be allowed.
  let motivationVideoBlocked = false;
  let motivationPaused = false;     // the head's pause button; session-only, like which photo is up
  let motivationUploading = '';     // '2 of 5' while uploads run, '' otherwise

  // Nothing advances while paused, or while a sheet is open: "Remove photo" has to act on the photo
  // you opened the menu over, not on whichever one had rotated in by the time you tapped it.
  const MOTIVATION_SHEETS = ['motivationMenu', 'motivationPicker'];
  function motivationSheetOpen(id){ return el(id).style.display === 'flex'; }
  function motivationHeld(){ return motivationPaused || MOTIVATION_SHEETS.some(motivationSheetOpen); }

  // A category with source==='pinterest' fills itself: PINTEREST_PICK_COUNT pins from that
  // profile's public pins, swapped for a fresh set the first time the app is opened on a new
  // day (cat.lastSync holds the day key). Nothing is uploaded to Storage — the images stay as
  // i.pinimg.com URLs, so a category costs nothing and a refresh leaves nothing behind.
  // The bookmark button in the head copies the pin on screen into PINTEREST_SAVED_CAT_NAME, an ordinary
  // category the daily refresh never touches — that's how a good pin outlives its day.
  const PINTEREST_PICK_COUNT = 25;
  const PINTEREST_SAVED_CAT_NAME = 'Saved Pins';
  // How many turns are remembered, so a day's pick can avoid them (pickPinterestPins). Capped
  // because it rides the shared blob (the ACCESS_LOG_CAP reasoning), and entries are pin ids
  // rather than pin page URLs for the same reason — see pinterestPinKey(). Below the Edge
  // Function's own MAX_PINS on purpose: for a pool that big this becomes a sliding "not seen in
  // the last 24 days" window rather than a hard cycle, which is the same promise either way.
  const PINTEREST_SEEN_CAP = 600;
  // Boards remembered across syncs. Discovery only sees the boards you pinned to lately, so this
  // is what makes the known set grow rather than reset each day; matches MAX_BOARDS server-side.
  const PINTEREST_BOARD_CAP = 30;
  // Creators remembered across syncs — the people whose pins you saved, which is what "Discover"
  // draws from. Same growing-set role as the boards, and matches MAX_CREATORS server-side. Ids are
  // ~19 digits, so a full list is ~8KB of the shared blob; measured 131 on a real profile.
  const PINTEREST_CREATOR_CAP = 400;
  let pinterestSyncing = false; // one sync at a time — renderAll and the tab-open hook can both fire

  // How the collections are laid out for the swipe / click-the-name cycle. Purely a view over
  // state.motivation.categories — the stored array is never reordered, so switching back to
  // "Added" always returns to the order things were actually created in. Ids only: the labels
  // live on the chips in index.html (#motivationOrderChips), like every other button in this
  // tab's menu, so this list is just what setMotivationCatOrder() will accept.
  const MOTIVATION_ORDERS = ['added', 'name', 'nameDesc', 'images'];

  function orderedMotivationCategories(){
    const cats = state.motivation.categories.slice();
    const order = state.motivation.catOrder || 'added';
    // Array#sort is stable, so every comparator below falls back to added order on a tie.
    if(order === 'name') cats.sort((a,b)=> String(a.name).localeCompare(String(b.name), undefined, {sensitivity:'base'}));
    else if(order === 'nameDesc') cats.sort((a,b)=> String(b.name).localeCompare(String(a.name), undefined, {sensitivity:'base'}));
    else if(order === 'images') cats.sort((a,b)=> b.images.length - a.images.length);
    // The pinned collection is lifted to the front whatever the sort says — "pin as default" is
    // exactly the promise that it's the one you land on, and a sort that could bury it would
    // make the pin meaningless.
    const pinnedId = state.motivation.pinnedCategoryId;
    if(pinnedId){
      const i = cats.findIndex(c=>c.id===pinnedId);
      if(i > 0) cats.unshift(cats.splice(i,1)[0]);
    }
    return cats;
  }

  function activeMotivationCategory(){
    const cats = state.motivation.categories;
    // Falling back to the first in display order covers a stale/blank id (fresh load, or the
    // active collection was just deleted); renderMotivation() then adopts whatever it landed on.
    return cats.find(c=>c.id===motivationActiveCatId) || orderedMotivationCategories()[0] || null;
  }

  function setMotivationCatOrder(order){
    if(MOTIVATION_ORDERS.indexOf(order) < 0) return;
    state.motivation.catOrder = order;
    save(); renderMotivation();
  }

  function renderMotivationOrderChips(){
    const wrap = el('motivationOrderChips');
    if(!wrap) return;
    const active = state.motivation.catOrder || 'added';
    wrap.querySelectorAll('.motivation-order-chip').forEach(chip=>{
      chip.classList.toggle('active', chip.dataset.order === active);
    });
  }

  // Reshuffles every category's photos once per load (called from renderAll, i.e. after the
  // initial load and after a backup restore — not on every render, or the slideshow would
  // reorder itself under you mid-session). Image order is purely display order, so shuffling
  // the array in place is enough; a later save() persisting the shuffled order is harmless
  // since the next load reshuffles anyway. Drag-to-reorder still works within the session.
  function shuffleMotivationImages(){
    state.motivation.categories.forEach(cat=>{
      const imgs = cat.images;
      for(let i = imgs.length - 1; i > 0; i--){
        const j = Math.floor(Math.random() * (i + 1));
        const tmp = imgs[i]; imgs[i] = imgs[j]; imgs[j] = tmp;
      }
      delete motivationSlideIdx[cat.id]; // a remembered index would now point at a different photo
    });
  }

  /* Whether the Motivation tab is the one on screen. renderAll() runs renderMotivation() at boot
     and after every restore or sync, whichever tab is showing, so without this the
     slideshow armed its auto-advance timer, cycled images and pressed play on a video slide —
     audio included — inside a tab nobody had opened. The same rule nav.js already enforces on
     the way OUT of the tab (its teardown stops the slideshow), applied on the way in. */
  function motivationViewActive(){
    const v = el('view-motivation');
    return !!(v && v.classList.contains('active'));
  }

  function renderMotivation(animate){
    const locked = !!state.motivation.pin && !motivationUnlocked;
    el('motivationLock').style.display = locked ? 'block' : 'none';
    el('motivationContent').style.display = locked ? 'none' : ''; // '' not 'block': it's a flex column on a phone
    if(locked){ stopMotivationSlideshow(); stopMantraSpeech(); stopMotVideo(); return; }

    // The Videos pane lives outside everything below (it doesn't need a collection to exist), so
    // it's refreshed here before any of the early returns. Safe mid-edit and mid-playback: it never
    // rebuilds a text field or the iframe that's playing.
    if(motivationActiveSubtab === 'videos') renderMotivationVideos();

    el('motivationPinBtn').textContent = state.motivation.pin ? 'Change PIN' : 'Set PIN';
    el('motivationLockBtn').style.display = state.motivation.pin ? '' : 'none';
    renderMotivationOrderChips();
    renderMantraSpeechControls();
    renderMotivationPauseBtn();
    if(motivationSheetOpen('motivationPicker')) renderMotivationPicker();

    const categories = orderedMotivationCategories();
    const hasCats = categories.length > 0;
    el('motivationEmpty').style.display = hasCats ? 'none' : 'flex';
    el('motivationMenuCatGroup').style.display = hasCats ? '' : 'none';

    if(!hasCats){
      el('motivationNameText').textContent = 'Collections';
      el('motivationCount').textContent = '';
      el('motivationCatEmpty').style.display = 'none';
      el('motivationCatLock').style.display = 'none';
      showMotivationPhotoUi(null);
      stopMotivationSlideshow();
      hideMotivationVideo();
      return;
    }

    const cat = activeMotivationCategory();
    motivationActiveCatId = cat.id; // adopt the fallback, so next/prev step on from what's shown
    el('motivationNameText').textContent = cat.name;
    el('motivationMenuCatLabel').textContent = cat.name;
    el('motivationCatPinBtn').textContent = cat.pin ? 'Change collection PIN' : 'Set collection PIN';
    setMotivationMenuState('motivationCatPinFirstBtn', state.motivation.pinnedCategoryId === cat.id);

    const isPinterest = cat.source === 'pinterest';
    el('motivationSyncPinterestBtn').style.display = isPinterest ? '' : 'none';
    el('motivationPinterestUserBtn').style.display = isPinterest ? '' : 'none';
    // Discover is on unless the record says otherwise (see applyLoadedState) — showing pins you
    // have never saved is what the daily refresh is *for*, and a collection of your own saves is
    // the thing you can already scroll on Pinterest.
    const discoverOn = isPinterest && cat.discover !== false;
    el('motivationDiscoverBtn').style.display = isPinterest ? '' : 'none';
    setMotivationMenuState('motivationDiscoverBtn', discoverOn);

    // The count rather than the words themselves: a menu row is one line, and "4 wanted, 2 blocked"
    // is readable where a truncated list of the terms is not.
    el('motivationKeywordsBtn').style.display = isPinterest ? '' : 'none';
    const nKw = (cat.keywords || []).length, nEx = (cat.excludeWords || []).length;
    setMotivationMenuState('motivationKeywordsBtn', !!(nKw || nEx),
      [nKw ? nKw + ' wanted' : '', nEx ? nEx + ' blocked' : ''].filter(Boolean).join(', ') || 'None');

    // Shown only for a Pinterest collection, and only where something could answer. On a
    // computer that is the local helper. On an iPhone it opens the Scriptable script instead,
    // which reads the same feed on the phone itself. Any other phone has neither, so it gets no entry.
    const hfBtn = el('motivationHomeFeedBtn');
    const onIos = motivationOnIos();
    hfBtn.style.display = (isPinterest && (onIos || (typeof valLocalUrl === 'function' && !motivationOnHandheld()))) ? '' : 'none';
    // Carries the last sync's verdict, so a broken sign-in is visible in the menu rather than only
    // in a console line nobody reads.
    setMotivationMenuState('motivationHomeFeedBtn', pinterestUsedHomeFeed,
      onIos ? 'Get new pins'
      : pinterestHelperNote === 'no_session' ? 'Not signed in'
      : (pinterestHelperNote === 'expired' || pinterestHelperNote === 'signed_out') ? 'Sign-in expired'
      : pinterestUsedHomeFeed ? 'On' : 'Sign in…');
    // Uploading into a Pinterest category would look like it worked and then vanish at the next
    // daily refresh, which replaces the whole image list — so don't offer it there.
    // (The thumbnail strip's own add tile follows the same rule in renderMotivationThumbs().)
    const catLocked = !!cat.pin && !motivationUnlockedCats[cat.id];
    el('motivationUploadBtn').style.display = (isPinterest || catLocked) ? 'none' : '';
    el('motivationCatLockNowBtn').style.display = (cat.pin && !catLocked) ? '' : 'none';
    el('motivationCatLock').style.display = catLocked ? 'flex' : 'none';
    if(catLocked){
      el('motivationCount').textContent = 'Locked';
      el('motivationCatEmpty').style.display = 'none';
      showMotivationPhotoUi(null);
      stopMotivationSlideshow();
      stopMantraSpeech();
      hideMotivationVideo(); // a locked category must not keep playing its clip behind the lock
      return;
    }

    // A category with no images has nothing to show — hide the slideshow entirely rather than
    // leave the previous category's last-shown image sitting there (it's still the same layers,
    // just untouched, since showMotivationSlide() has nothing to draw into them).
    const hasImages = cat.images.length > 0;
    showMotivationPhotoUi(hasImages ? cat : null);
    el('motivationCatEmpty').style.display = hasImages ? 'none' : 'flex';
    if(!hasImages){
      el('motivationCount').textContent = 'Empty';
      el('motivationCatEmptyText').textContent = isPinterest ? 'No pins here yet' : 'No photos here yet';
      const emptyBtn = el('motivationCatEmptyBtn');
      emptyBtn.textContent = isPinterest ? 'Get pins' : motivationUploading ? 'Uploading ' + motivationUploading : 'Upload photos';
      emptyBtn.disabled = !isPinterest && !!motivationUploading;
    }

    if(hasImages){
      renderMotivationThumbs(cat);
      // On the Videos pane the thumbs are still painted (so switching back is instant) but nothing
      // is started: startMotivationSlideshow() would refuse anyway, and showMotivationSlide() is
      // what presses play on a video clip — a hidden slideshow playing audio is exactly what
      // switching pane has to stop.
      if(motivationActiveSubtab === 'slideshow' && motivationViewActive()){
        showMotivationSlide(!!animate);
        startMotivationSlideshow();
      } else {
        stopMotivationSlideshow();
        hideMotivationVideo();
      }
    } else {
      // hideMotivationVideo() as well as stopping: showMotivationSlide() is what normally clears
      // the video, and it isn't reached here — without this a clip from the previous category
      // would stay parked on screen over the "no images" message, still playing.
      stopMotivationSlideshow();
      hideMotivationVideo();
    }
  }

  // Everything that only makes sense with a photo up: the slideshow itself, the mantra and thumbnails
  // beside it, and the head's per-photo buttons. Pass null when there's nothing to show.
  function showMotivationPhotoUi(cat){
    el('motivationSlideshow').style.display = cat ? '' : 'none';
    el('motSlides').classList.toggle('is-bare', !cat);
    el('motivationPauseBtn').style.display = (cat && cat.images.length > 1) ? '' : 'none';
    el('motivationKeepBtn').style.display = (cat && cat.source === 'pinterest') ? '' : 'none';
    el('motivationMenuPhotoGroup').style.display = cat ? '' : 'none';
  }

  // A menu row's current value, drawn at the end of the row by CSS (data-state).
  function setMotivationMenuState(id, on, text){
    const btn = el(id);
    btn.dataset.state = text || (on ? 'On' : 'Off');
    btn.classList.toggle('active', !!on);
    if(!text) btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  // The photo on screen, or null. The stored index can run past either end; this is what wraps it.
  function motivationSlideIndex(cat){
    const n = cat.images.length;
    return n ? (((motivationSlideIdx[cat.id] || 0) % n) + n) % n : 0;
  }
  function currentMotivationImage(){
    const cat = activeMotivationCategory();
    return cat ? cat.images[motivationSlideIndex(cat)] || null : null;
  }

  const MOT_ICON_ADD = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M10 4v12M4 10h12"/></svg>';
  const MOT_ICON_CHECK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.500 10.500l3.500 3.500 7.500-8"/></svg>';
  const MOT_ICON_LOCK = '<svg viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="9" width="12" height="8" rx="2"/><path d="M6.800 9V6.500a3.200 3.200 0 0 1 6.400 0V9"/></svg>';
  const MOT_ICON_PAUSE = '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><rect x="5.500" y="4.500" width="3" height="11" rx="1"/><rect x="11.500" y="4.500" width="3" height="11" rx="1"/></svg>';
  const MOT_ICON_PLAY = '<svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><path d="M6.500 4.700v10.600c0 .7.8 1.100 1.400.7l8-5.300c.5-.3.5-1.100 0-1.400l-8-5.300c-.6-.4-1.400 0-1.400.7z"/></svg>';

  function renderMotivationThumbs(cat){
    const strip = el('motivationThumbs');
    const savedUrls = cat.source === 'pinterest' ? savedPinUrls() : null;
    // This runs after every save and on every menu open. Rebuilding an unchanged strip would throw
    // away its scroll position and repaint every image, so it is only rebuilt when it differs.
    const sig = JSON.stringify([cat.id, motivationUploading,
      cat.images.map(i=>[i.id, !!i.videoUrl, !!(savedUrls && savedUrls.has(i.url))])]);
    if(strip.dataset.sig === sig) return;
    const sameCat = strip.dataset.catId === cat.id, left = strip.scrollLeft, top = strip.scrollTop;
    strip.dataset.sig = sig; strip.dataset.catId = cat.id;
    strip.innerHTML = '';

    if(cat.source !== 'pinterest'){
      const add = document.createElement('button');
      add.type = 'button'; add.className = 'mot-thumb-add'; add.disabled = !!motivationUploading;
      add.title = 'Upload photos'; add.setAttribute('aria-label', motivationUploading ? 'Uploading ' + motivationUploading : 'Upload photos');
      if(motivationUploading) add.textContent = motivationUploading; else add.innerHTML = MOT_ICON_ADD;
      strip.appendChild(add);
    }
    cat.images.forEach((img, i)=>{
      const thumb = document.createElement('div');
      thumb.className = 'motivation-thumb'; thumb.draggable = true; thumb.dataset.imageId = img.id;
      thumb.tabIndex = 0; thumb.setAttribute('role', 'button');
      const saved = !!(savedUrls && savedUrls.has(img.url));
      thumb.setAttribute('aria-label', (img.videoUrl ? 'Video ' : 'Photo ') + (i + 1) + (saved ? ', saved' : ''));
      // loading="lazy" matters here: without it, opening a category with many images would
      // immediately download every full-resolution image just to paint a thumbnail — this way only
      // the ones scrolled into view actually fetch anything. The thumbnail stays the pin's cover
      // <img> even for a video, so the strip never pulls a clip.
      const pic = document.createElement('img');
      pic.loading = 'lazy'; pic.decoding = 'async'; pic.alt = '';
      applyMotivationImageFallback(pic, img);
      pic.src = img.url;
      thumb.appendChild(pic);
      if(img.videoUrl) thumb.insertAdjacentHTML('beforeend', '<span class="motivation-thumb-play">' + MOT_ICON_PLAY + '</span>');
      if(saved) thumb.insertAdjacentHTML('beforeend', '<span class="motivation-thumb-saved">' + MOT_ICON_CHECK + '</span>');
      strip.appendChild(thumb);
    });
    if(sameCat){ strip.scrollLeft = left; strip.scrollTop = top; }
  }

  // Keeps the lit thumbnail in view as the slideshow moves on, unless you're browsing the strip
  // yourself. Scrolls the strip only: scrollIntoView() would drag the page along with it.
  let motivationThumbsTouchedAt = 0;
  function followMotivationThumb(thumb, animate){
    const strip = el('motivationThumbs');
    if(!thumb || Date.now() - motivationThumbsTouchedAt < 4000) return;
    const t = thumb.getBoundingClientRect(), s = strip.getBoundingClientRect();
    if(!s.width || (t.left >= s.left && t.right <= s.right && t.top >= s.top && t.bottom <= s.bottom)) return;
    const calm = !animate || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    strip.scrollTo({
      left: strip.scrollLeft + t.left - s.left - (s.width - t.width) / 2,
      top: strip.scrollTop + t.top - s.top - (s.height - t.height) / 2,
      behavior: calm ? 'auto' : 'smooth'
    });
  }

  /* ---------- the collections sheet ---------- */
  function renderMotivationPicker(){
    const list = el('motivationPickerList');
    const cats = orderedMotivationCategories();
    const active = activeMotivationCategory();
    list.innerHTML = '';
    cats.forEach(cat=>{
      // A locked collection gives away its name and nothing else: no cover and no count.
      const locked = !!cat.pin && !motivationUnlockedCats[cat.id];
      const n = cat.images.length;
      const row = document.createElement('button');
      row.type = 'button'; row.className = 'mot-pick'; row.dataset.catId = cat.id;
      const cover = document.createElement('span'); cover.className = 'mot-pick-cover';
      if(locked) cover.innerHTML = MOT_ICON_LOCK;
      else if(n){
        const pic = document.createElement('img');
        pic.alt = ''; pic.loading = 'lazy'; pic.decoding = 'async';
        pic.src = cat.images[0].fallbackUrl || cat.images[0].url;
        cover.appendChild(pic);
      }
      const text = document.createElement('span'); text.className = 'mot-pick-text';
      const name = document.createElement('b'); name.textContent = cat.name;
      const meta = document.createElement('span');
      meta.textContent = [
        locked ? 'Locked' : cat.source === 'pinterest' ? n + (n === 1 ? ' pin' : ' pins') + ', new every day'
          : n ? n + (n === 1 ? ' photo' : ' photos') : 'Empty',
        state.motivation.pinnedCategoryId === cat.id ? 'opens first' : ''
      ].filter(Boolean).join(' · ');
      text.append(name, meta);
      row.append(cover, text);
      if(active && active.id === cat.id){
        row.classList.add('is-on'); row.setAttribute('aria-current', 'true');
        row.insertAdjacentHTML('beforeend', MOT_ICON_CHECK);
      }
      list.appendChild(row);
    });
    list.style.display = cats.length ? '' : 'none';
    el('motivationOrderGroup').style.display = cats.length > 1 ? '' : 'none';
  }

  /* drag-to-reorder motivation images — the thumbnail itself is the drag handle (no separate
     button), delegated once over #motivationThumbs so it keeps working after every re-render */
  let draggedMotivationImageId = null;
  const motivationThumbsEl = el('motivationThumbs');
  motivationThumbsEl.addEventListener('dragstart', e=>{
    const thumb = e.target.closest('.motivation-thumb');
    draggedMotivationImageId = thumb ? thumb.dataset.imageId : null;
    if(thumb) e.dataTransfer.effectAllowed = 'move';
  });
  motivationThumbsEl.addEventListener('dragover', e=>{
    if(!draggedMotivationImageId) return;
    e.preventDefault();
    const overThumb = e.target.closest('.motivation-thumb');
    motivationThumbsEl.querySelectorAll('.motivation-thumb.drag-over').forEach(t=>t.classList.remove('drag-over'));
    if(overThumb && overThumb.dataset.imageId !== draggedMotivationImageId) overThumb.classList.add('drag-over');
  });
  motivationThumbsEl.addEventListener('drop', e=>{
    if(!draggedMotivationImageId) return;
    e.preventDefault();
    motivationThumbsEl.querySelectorAll('.motivation-thumb.drag-over').forEach(t=>t.classList.remove('drag-over'));
    const overThumb = e.target.closest('.motivation-thumb');
    const toId = overThumb ? overThumb.dataset.imageId : null;
    const fromId = draggedMotivationImageId; draggedMotivationImageId = null;
    if(!toId || toId === fromId) return;
    const cat = activeMotivationCategory(); if(!cat) return;
    const fromIdx = cat.images.findIndex(x=>x.id===fromId);
    const toIdx = cat.images.findIndex(x=>x.id===toId);
    if(fromIdx<0 || toIdx<0) return;
    const activeId = cat.images[motivationSlideIdx[cat.id] || 0] ? cat.images[motivationSlideIdx[cat.id] || 0].id : null;
    const [moved] = cat.images.splice(fromIdx,1);
    cat.images.splice(toIdx,0,moved);
    if(activeId) motivationSlideIdx[cat.id] = cat.images.findIndex(x=>x.id===activeId);
    save(); renderMotivation();
  });
  motivationThumbsEl.addEventListener('dragend', ()=>{
    draggedMotivationImageId = null;
    motivationThumbsEl.querySelectorAll('.motivation-thumb.drag-over').forEach(t=>t.classList.remove('drag-over'));
  });

  // A photo is shown whole. Cropping to fill cut the words off screenshots and heads off portraits,
  // so the leftover space is a blurred copy of the photo instead. One that nearly matches the
  // stage's shape already fills it, because a thin blurred sliver down each side looks like a bug.
  function fitMotivationMedia(node, w, h){
    const box = el('motivationSlideshow');
    if(!w || !h || !box.clientHeight) return;
    const a = w / h, b = box.clientWidth / box.clientHeight;
    node.classList.toggle('is-fill', Math.min(a, b) / Math.max(a, b) > 0.88);
  }
  function fitMotivationStage(){
    ['motivationLayerA', 'motivationLayerB'].forEach(id=>{
      const pic = el(id).querySelector('.mot-layer-photo');
      fitMotivationMedia(el(id), pic.naturalWidth, pic.naturalHeight);
    });
    const v = el('motivationVideo');
    fitMotivationMedia(v, v.videoWidth, v.videoHeight);
  }
  if(window.ResizeObserver) new ResizeObserver(fitMotivationStage).observe(el('motivationSlideshow'));

  // Loads into the hidden layer and swaps when it's ready. The token drops a load that has been
  // overtaken: tapping on and straight back would otherwise let the photo you skipped arrive late
  // and cover the one you returned to.
  let motivationPaintToken = 0;
  function paintMotivationPhoto(img, animate){
    const layerA = el('motivationLayerA'), layerB = el('motivationLayerB');
    const current = layerA.classList.contains('is-on') ? layerA : layerB;
    const next = current === layerA ? layerB : layerA;
    const token = ++motivationPaintToken;
    if(current.dataset.url === img.url) return;
    const pic = next.querySelector('.mot-layer-photo');
    const show = broken=>{
      if(token !== motivationPaintToken) return;
      pic.onload = pic.onerror = null;
      next.dataset.url = broken ? '' : img.url;
      next.classList.toggle('is-broken', broken);
      next.classList.toggle('is-cut', !animate);
      current.classList.toggle('is-cut', !animate);
      if(!broken){
        next.querySelector('.mot-layer-bg').src = pic.currentSrc || pic.src;
        fitMotivationMedia(next, pic.naturalWidth, pic.naturalHeight);
      }
      next.classList.add('is-on'); current.classList.remove('is-on');
    };
    let triedFallback = !img.fallbackUrl || img.fallbackUrl === img.url;
    pic.onload = ()=> show(false);
    pic.onerror = ()=>{
      if(token !== motivationPaintToken) return;
      if(triedFallback){ show(true); return; }
      triedFallback = true; pic.src = img.fallbackUrl;
    };
    pic.src = img.url;
  }

  function showMotivationSlide(animate){
    const cat = activeMotivationCategory();
    if(!cat || cat.images.length===0) return;

    const idx = motivationSlideIndex(cat);
    motivationSlideIdx[cat.id] = idx;
    const img = cat.images[idx];
    paintMotivationPhoto(img, animate);

    el('motivationCount').textContent = (idx + 1) + ' of ' + cat.images.length;
    const thumbs = el('motivationThumbs').querySelectorAll('.motivation-thumb');
    thumbs.forEach((t, i)=>{
      t.classList.toggle('active', i===idx);
      if(i===idx) t.setAttribute('aria-current', 'true'); else t.removeAttribute('aria-current');
    });
    followMotivationThumb(thumbs[idx], animate);

    const keepBtn = el('motivationKeepBtn');
    const kept = cat.source === 'pinterest' && savedPinUrls().has(img.url);
    keepBtn.classList.toggle('is-kept', kept);
    keepBtn.disabled = kept;
    keepBtn.title = kept ? 'Already in ' + PINTEREST_SAVED_CAT_NAME : 'Keep in ' + PINTEREST_SAVED_CAT_NAME;
    keepBtn.setAttribute('aria-label', keepBtn.title);
    const openPin = el('motivationOpenPinBtn');
    const link = /^https:\/\//i.test(img.link || '') ? img.link : '';
    openPin.style.display = link ? '' : 'none';
    if(link) openPin.href = link; else openPin.removeAttribute('href');

    applyMotivationVideo(img);

    // Warm the browser cache for just the next image (not the whole category) so the following
    // auto-advance/tap crossfades in instantly instead of showing a load delay — bounded to one
    // image ahead at a time, so this doesn't turn into a bulk-preload traffic cost.
    // Deliberately the cover image even when the next pin is a video: prefetching the clip would
    // pull megabytes per rotation for a slide that may never be reached (a tap or swipe can move
    // somewhere else first), which is exactly the bulk-traffic case this line already avoids.
    if(cat.images.length > 1){
      const nextIdx = (idx + 1) % cat.images.length;
      new Image().src = cat.images[nextIdx].url;
    }
  }

  /* ---------- video pins ----------
     The clip streams straight from v1.pinimg.com into the <video>, exactly as the stills load
     from i.pinimg.com — nothing is proxied through the Edge Function and nothing is uploaded to
     Storage, so a video collection costs Supabase no more than an image one. */

  function hideMotivationVideo(){
    const v = el('motivationVideo');
    if(!v) return;
    v.pause();
    // Dropping the src (not just hiding the element) is what actually stops the download. A
    // hidden <video> with a src set keeps buffering the rest of the clip in the background.
    if(v.getAttribute('src')){ v.removeAttribute('src'); v.load(); }
    v.style.display = 'none';
  }

  // iOS only lets a media element be played from script if play() was once called on it inside a
  // user gesture — and it grants that per element, permanently, which is what makes the single
  // reused <video> workable. Without this nothing here ever qualifies: every play() below runs
  // from a slideshow timer, a render, or visibilitychange. On a phone that's decisive rather than
  // theoretical, because Low Power Mode switches muted autoplay off outright, so the clip is
  // refused and the pin silently degrades to its cover still.
  // Deliberately bound at the document rather than to the slideshow's own tap handler: that tap
  // advances to the *next* pin, which is usually a still, so the gesture would pass without a
  // play() call happening at all. Any tap anywhere — including the nav button that opens the tab —
  // primes it instead, so the first video slide is already allowed by the time it comes up.
  let motivationVideoPrimed = false;
  function primeMotivationVideo(){
    if(motivationVideoPrimed && !motivationVideoBlocked) return; // re-prime while still refused
    motivationVideoPrimed = true;
    const v = el('motivationVideo');
    if(!v) return;
    v.muted = true; v.playsInline = true;
    const p = v.play();
    if(p && p.catch) p.catch(()=>{});
    // On a still slide there's no src, so this plays nothing — the only thing that matters is
    // that WebKit has now seen a gesture-initiated play() on this element. Park it back.
    if(!v.getAttribute('src')){ try{ v.pause(); }catch(e){} }
  }
  document.addEventListener('click', primeMotivationVideo, true);
  document.addEventListener('touchend', primeMotivationVideo, {capture:true, passive:true});

  // Individual clips that turned out to be unplayable (Pinterest 404'd it, or the browser can't
  // decode it). Session-only and keyed by URL, so one dead pin degrades to its cover still without
  // costing the rest of the collection its video — unlike motivationVideoBlocked, which is the
  // whole-session autoplay verdict.
  const motivationDeadVideos = new Set();

  // Returns true if this slide is showing as a video. Callers care about that rather than about
  // the record, because a blocked autoplay makes a video pin behave as a still.
  function applyMotivationVideo(img){
    const v = el('motivationVideo');
    if(!v) return false;
    if(!motivationSlideIsVideo(img)){ hideMotivationVideo(); return false; }
    // Paused: a clip you stopped stays frozen where it was, and stepping onto another one shows its
    // cover. Pressing play is what starts either.
    if(motivationPaused){
      if(v.getAttribute('src') !== img.videoUrl) hideMotivationVideo();
      return false;
    }

    v.style.display = 'block';
    v.poster = img.url;
    // Assigned as a property, never interpolated into markup — same rule the rest of this file
    // follows for URLs, since escapeHtml() doesn't escape the quotes that would break an attribute.
    if(v.getAttribute('src') !== img.videoUrl){ v.src = img.videoUrl; }
    // Same clip again, already finished — rewind before playing. This is the single-video
    // collection: `ended` advances, the index wraps straight back to this same pin, and calling
    // play() on a video parked at its end would fire `ended` again instantly, spinning. Rewinding
    // turns that into what it should be, an ordinary loop.
    else if(v.ended) v.currentTime = 0;
    // Re-asserted as properties on every slide rather than trusted from the markup: WebKit reads
    // muted/inline at the instant play() is called, and the attribute-only form doesn't reliably
    // survive a src assigned after load. Both are preconditions for an unattended play() on iOS —
    // without playsInline it demands fullscreen, without muted it refuses outright.
    v.muted = true; v.playsInline = true;
    const played = v.play();
    if(played && played.catch){
      const attempted = img.videoUrl;
      played.catch(err=>{
        const name = err && err.name;
        // AbortError just means a newer slide replaced this one mid-play (tapping through the
        // collection does it constantly). Nothing failed — the newer slide owns the element now,
        // so touching it here would fight whatever it just set up.
        if(name === 'AbortError') return;
        // NotAllowedError is the autoplay refusal, and it's a property of the page, not the clip
        // — no point retrying it per slide until there's been a user gesture.
        if(name === 'NotAllowedError') motivationVideoBlocked = true;
        else motivationDeadVideos.add(attempted);
        // Either way the cover is already painted in the <img> layer underneath, so drop to the
        // still and re-arm the ordinary 5s beat — otherwise this slide would sit here for the
        // full 30s video ceiling with nothing playing.
        hideMotivationVideo();
        startMotivationSlideshow();
      });
    }
    return true;
  }

  // A clip that fails after playback starts (mid-stream network drop, bad transcode) rejects no
  // promise — this is the only signal for it.
  el('motivationVideo').addEventListener('error', ()=>{
    const src = el('motivationVideo').getAttribute('src');
    if(!src) return; // fires once more as removeAttribute('src') tears the element down
    motivationDeadVideos.add(src);
    hideMotivationVideo();
    startMotivationSlideshow();
  });

  function motivationSlideIsVideo(img){
    return !!(img && img.videoUrl && !motivationVideoBlocked && !motivationDeadVideos.has(img.videoUrl));
  }

  function isMotivationVideoSlide(){ return motivationSlideIsVideo(currentMotivationImage()); }

  function stepMotivationImage(delta){
    const cat = activeMotivationCategory(); if(!cat) return;
    motivationSlideIdx[cat.id] = (motivationSlideIdx[cat.id] || 0) + delta;
    showMotivationSlide(true);
    startMotivationSlideshow();
  }
  function nextMotivationImage(){ stepMotivationImage(1); }
  function goToMotivationImage(idx){
    const cat = activeMotivationCategory(); if(!cat) return;
    motivationSlideIdx[cat.id] = idx;
    showMotivationSlide(true);
    startMotivationSlideshow();
  }

  function renderMotivationPauseBtn(){
    const btn = el('motivationPauseBtn');
    btn.innerHTML = motivationPaused ? MOT_ICON_PLAY : MOT_ICON_PAUSE;
    btn.title = motivationPaused ? 'Play slideshow' : 'Pause on this photo';
    btn.setAttribute('aria-label', btn.title);
  }
  function setMotivationPaused(on){
    motivationPaused = on;
    renderMotivationPauseBtn();
    if(on){ stopMotivationSlideshow(); return; }
    motivationVideoBlocked = false; // this press is a gesture, so autoplay is worth another try
    showMotivationSlide(false);
    startMotivationSlideshow();
  }

  /* The line along the bottom of the photo: how long this slide has left. */
  let motivationProgressAnim = null;
  function runMotivationProgress(totalMs, elapsedMs){
    clearMotivationProgress();
    const bar = el('motivationProgress');
    if(!bar.animate || !(totalMs > 0) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    motivationProgressAnim = bar.animate([{ transform:'scaleX(0)' }, { transform:'scaleX(1)' }], { duration: totalMs, fill:'forwards' });
    motivationProgressAnim.currentTime = elapsedMs || 0;
  }
  function clearMotivationProgress(){
    if(motivationProgressAnim){ motivationProgressAnim.cancel(); motivationProgressAnim = null; }
  }
  // A clip's length isn't known until it plays, so its line starts from there, not from the timer.
  function runMotivationVideoProgress(){
    const v = el('motivationVideo'), cat = activeMotivationCategory();
    if(v.paused || v.readyState < 3 || !isFinite(v.duration) || motivationHeld() || !cat || cat.images.length < 2) return;
    runMotivationProgress(Math.min(v.duration * 1000, MOTIVATION_VIDEO_MAX_MS), v.currentTime * 1000);
  }

  function toggleMotivationCategoryPinnedFirst(){
    const cat = activeMotivationCategory(); if(!cat) return;
    state.motivation.pinnedCategoryId = (state.motivation.pinnedCategoryId === cat.id) ? '' : cat.id;
    save(); renderMotivation();
  }

  // Jumps to the pinned category, if one is set — call this when the Motivation tab is opened
  // (not on every render) so it doesn't yank you back after you've manually switched categories.
  function openToPinnedMotivationCategory(){
    if(!state.motivation.pinnedCategoryId) return;
    if(state.motivation.categories.some(c=>c.id===state.motivation.pinnedCategoryId)) motivationActiveCatId = state.motivation.pinnedCategoryId;
  }

  // Both step through the *display* order, so switching the sort also changes what "next" means.
  function stepMotivationCategory(delta){
    const cats = orderedMotivationCategories();
    if(cats.length < 2) return;
    const cur = activeMotivationCategory();
    const i = cats.findIndex(c=>c.id===(cur && cur.id));
    const from = i < 0 ? 0 : i;
    motivationActiveCatId = cats[(from + delta + cats.length) % cats.length].id;
    renderMotivation(true);
  }
  function nextMotivationCategory(){ stepMotivationCategory(1); }
  function prevMotivationCategory(){ stepMotivationCategory(-1); }

  // setTimeout rather than setInterval now that the delay varies per slide. Not a behaviour change
  // for images: nextMotivationImage() already ended by calling back in here, so the old interval
  // was being torn down and recreated on every tick anyway.
  //
  // Deliberately clears the timer inline instead of calling stopMotivationSlideshow() — that one
  // also pauses the video, and this runs immediately after showMotivationSlide() has started it.
  function startMotivationSlideshow(){
    clearTimeout(motivationTimer); motivationTimer = null;
    clearMotivationProgress();
    if(motivationHeld()) return;
    // The Videos pane is showing, so the slideshow isn't. Same clause tftActiveSubtab === 'lobby'
    // carries for the TFT lobby poll: switching pane inside a tab has to stop the timer as surely
    // as leaving the tab does, and this is the one chokepoint every caller goes through.
    if(motivationActiveSubtab !== 'slideshow' || !motivationViewActive()) return;
    const cat = activeMotivationCategory();
    if(!cat || cat.images.length < 2) return;
    // On a video slide this is only the ceiling — the `ended` handler below normally advances
    // first, as soon as the clip actually finishes.
    const isVideo = isMotivationVideoSlide();
    const ms = isVideo ? MOTIVATION_VIDEO_MAX_MS : MOTIVATION_INTERVAL_MS;
    if(isVideo) runMotivationVideoProgress(); else runMotivationProgress(ms);
    motivationTimer = setTimeout(nextMotivationImage, ms);
  }
  function stopMotivationSlideshow(){
    clearTimeout(motivationTimer); motivationTimer = null;
    clearMotivationProgress();
    // Pause but keep the src: the callers that stop the slideshow temporarily (tab hidden, page
    // backgrounded) resume this same slide, and re-fetching the clip to do that would be waste.
    // The callers that leave the slide entirely call hideMotivationVideo() instead.
    const v = el('motivationVideo');
    if(v && v.getAttribute('src')) v.pause();
  }

  // One at a time, saving after each, so a failure partway keeps the ones that made it.
  async function addMotivationImages(catId, files){
    if(motivationUploading || !files.length) return;
    let firstId = '';
    try{
      for(let i = 0; i < files.length; i++){
        motivationUploading = (i + 1) + ' of ' + files.length;
        renderMotivation();
        const url = await uploadCompressedImage(files[i], 960, 0.78, 'motivation');
        const cat = state.motivation.categories.find(c=>c.id===catId);
        if(!cat) return; // deleted while this was uploading
        const img = { id: uid(), url, createdAt: Date.now() };
        cat.images.push(img);
        firstId = firstId || img.id;
        save();
      }
    }catch(err){
      window.alert(err.message);
    }finally{
      motivationUploading = '';
      // Land on what was just added: it goes to the end, which could be thirty photos away.
      const cat = state.motivation.categories.find(c=>c.id===catId);
      const at = cat ? cat.images.findIndex(x=>x.id===firstId) : -1;
      if(at >= 0) motivationSlideIdx[catId] = at;
      renderMotivation(true);
    }
  }

  function deleteMotivationImage(catId, imageId){
    const cat = state.motivation.categories.find(c=>c.id===catId);
    if(!cat) return;
    const img = cat.images.find(x=>x.id===imageId);
    if(!img) return;
    // A pin is only a link and tomorrow brings more; an uploaded photo is gone for good.
    if(cat.source !== 'pinterest' && !window.confirm('Remove this photo from "'+cat.name+'"? This can’t be undone.')) return;
    deleteStorageImage(img.url);
    cat.images = cat.images.filter(x=>x.id!==imageId);
    save(); renderMotivation(true);
  }

  function addMotivationCategory(){
    const cat = { id: uid(), name: 'New Category', images: [], pin: '' };
    state.motivation.categories.push(cat);
    motivationActiveCatId = cat.id;
    save(); renderMotivation();
    promptRenameMotivationCategory(cat.id);
  }

  /* ---------- Pinterest-backed categories ---------- */

  // Pinterest's RSS gives a 236px thumbnail URL; the Edge Function asks for the /736x/ render
  // instead, which exists for nearly every pin but not quite all. Fall back to the URL the feed
  // actually handed us rather than leaving a blank slide. `tried` stops a broken fallback looping.
  function applyMotivationImageFallback(imgEl, img){
    if(!img.fallbackUrl || img.fallbackUrl === img.url){ imgEl.onerror = null; return; }
    let tried = false;
    imgEl.onerror = ()=>{ if(tried) return; tried = true; imgEl.src = img.fallbackUrl; };
  }

  function savedPinsCategory(){
    return state.motivation.categories.find(c=>c.name === PINTEREST_SAVED_CAT_NAME) || null;
  }
  function savedPinUrls(){
    const cat = savedPinsCategory();
    return new Set(cat ? cat.images.map(i=>i.url) : []);
  }

  function addPinterestCategory(){
    const entered = window.prompt('Your Pinterest username (the part after pinterest.com/) — its public pins get pulled in:', '');
    if(entered===null) return;
    const user = normalizePinterestUser(entered);
    if(!user) return;
    const cat = { id: uid(), name: 'Pinterest', images: [], pin: '', source: 'pinterest', pinterestUser: user, lastSync: '', boardSlugs: [], seenIds: [], creatorIds: [], discover: true, keywords: [], excludeWords: [], hitCreators: [] };
    state.motivation.categories.push(cat);
    motivationActiveCatId = cat.id;
    save(); renderMotivation();
    syncPinterestCategory(cat.id, true);
  }

  function promptPinterestUser(){
    const cat = activeMotivationCategory(); if(!cat || cat.source !== 'pinterest') return;
    const entered = window.prompt('Pinterest username:', cat.pinterestUser || '');
    if(entered===null) return;
    const user = normalizePinterestUser(entered);
    if(!user) return;
    if(user === cat.pinterestUser){ syncPinterestCategory(cat.id, true); return; }
    cat.pinterestUser = user;
    cat.lastSync = ''; // different account — today's images are no longer the right ones
    // All three are keyed to the old profile: its board slugs would be fetched under the new
    // username (a fan-out of 404s), its shown-pins history describes pins that aren't in the new
    // pool, and its creators are the other account's taste graph, not this one's.
    cat.boardSlugs = []; cat.seenIds = []; cat.creatorIds = []; cat.hitCreators = [];
    save(); renderMotivation();
    syncPinterestCategory(cat.id, true);
  }

  // Accepts a bare username or a pasted profile URL, and rejects anything the Edge Function
  // would refuse anyway (it validates again server-side — that check is the real guard).
  function normalizePinterestUser(raw){
    let v = String(raw||'').trim();
    const m = v.match(/pinterest\.[a-z.]+\/([^\/?#]+)/i);
    if(m) v = m[1];
    v = v.replace(/^@/, '').replace(/\/+$/, '');
    if(!/^[A-Za-z0-9_][A-Za-z0-9_-]{0,58}$/.test(v)){
      if(v) window.alert('That doesn’t look like a Pinterest username.');
      return '';
    }
    return v;
  }

  /* ---------- the real Pinterest home feed, via the local helper ----------

     The feed you actually see on pinterest.com. It has no public route at all — Pinterest's
     official API has no feed endpoint (189 of them, checked against their own OpenAPI spec) and
     the pidgets JSON the Edge Function uses only serves embeddable widgets — so reading it needs
     your logged-in session. That cookie is full account access and this app's Supabase row is
     unauthenticated, so it can only live on your own machine: scripts/pinterest-lib.mjs holds it
     in a gitignored file and the local helper serves it on 127.0.0.1, the same ruling as the Riot
     session. Read README's "Pinterest home feed" before touching any of it.

     Consequences the rest of this file depends on: the helper answers only on the machine it runs
     on, so this returns null on a phone, with the helper stopped, or before you have signed in —
     and the caller then falls back to the public Discover path. Nothing here is required for the
     collection to work; it is the better answer when it is available. */
  function valHelperToken(){
    return (state.valorant && state.valorant.localServerToken) || '';
  }
  // The helper is a program on a computer, so a phone or tablet never has one to ask. The token
  // can't tell them apart: it rides the shared row, so every device has it.
  function motivationOnHandheld(){
    return typeof accessDeviceType === 'function' && accessDeviceType() !== 'desktop';
  }
  function motivationOnIos(){
    return typeof accessOS === 'function' && /^i(Pad)?OS$/.test(accessOS());
  }
  function valHelperReady(){
    return typeof valLocalUrl === 'function' && !!valHelperToken() && !motivationOnHandheld();
  }
  // Short and explicit: a fetch to a port with nothing listening costs Chrome ~2s to give up on,
  // and the daily sync must not sit on that before falling back.
  async function helperPost(pathname, body, timeoutMs){
    const res = await fetch(valLocalUrl() + pathname, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: valHelperToken(), ...body }),
      signal: AbortSignal.timeout(timeoutMs || 20000),
    });
    if(!res.ok) throw new Error('Helper returned ' + res.status);
    return await res.json();
  }

  // Returns the feed's pins, or null when this machine can't answer. Never throws: every failure
  // here is a reason to use the public path instead, not a reason to break the refresh.
  async function fetchPinterestHomeFeed(cat){
    if(!valHelperReady()) return null;
    try{
      const data = await helperPost('/pinterest-feed', {
        wanted: 150,
        keywords: Array.isArray(cat.keywords) ? cat.keywords : [],
        exclude: Array.isArray(cat.excludeWords) ? cat.excludeWords : [],
      }, 30000);
      if(!data || !data.ok || !Array.isArray(data.pins) || !data.pins.length){
        // no_session and expired are ordinary states, not faults — remembered so the menu item can
        // say which one it is without another round trip.
        pinterestHelperNote = (data && data.code) || '';
        pinterestUsedHomeFeed = false;
        return null;
      }
      pinterestHelperNote = '';
      pinterestUsedHomeFeed = true;
      return data;
    }catch(e){
      // The helper isn't reachable at all (stopped, or this is a phone). Not a sign-in problem, so
      // it must not be reported as one — no note, and the menu keeps its neutral label.
      pinterestHelperNote = '';
      pinterestUsedHomeFeed = false;
      return null;
    }
  }
  let pinterestHelperNote = ''; // '' | 'no_session' | 'expired' | …, from the last attempt
  let pinterestUsedHomeFeed = false; // whether the last sync's pins actually came from your feed

  /* ---------- the home feed, read by the iPhone ----------
     scripts/pinterest-iphone-feed.js runs in Scriptable on the phone, signed in there, and leaves
     a list of your feed's pins in its own app_data row. The login stays on the phone; the row only
     ever holds public picture addresses. Its own row, and read only when a refresh wants it, so
     the ~13KB isn't downloaded with every app open or uploaded with every save.
     Nothing is ticked off the list as it is shown: cat.seenIds already remembers turns, so the
     ordinary picker shows each pin once and only then starts again. */
  const PINTEREST_FEED_ROW = 'pinterest-feed';
  const PINTEREST_FEED_SCRIPT = 'scriptable:///run?scriptName=pinterest-iphone-feed';
  const PINTEREST_FEED_MAX = 200; // WANTED in the script
  // Never throws: [] means "use the public path". Each entry is checked whole, because both halves
  // are built into URLs and the row is as open to writing as every other one.
  async function fetchPhoneHomeFeed(cat){
    // The list carries no text to match, so a collection with keywords is left to the public path,
    // which does honour them.
    if((cat.keywords || []).length || (cat.excludeWords || []).length) return [];
    try{
      const { data, error } = await supa.from('app_data').select('data').eq('id', PINTEREST_FEED_ROW).maybeSingle();
      const list = (!error && data && data.data && Array.isArray(data.data.pins)) ? data.data.pins : [];
      const pins = list.slice(0, PINTEREST_FEED_MAX).map(s=>{
        const m = typeof s === 'string' && s.match(/^([A-Za-z0-9_-]{1,64}) ([A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*)$/);
        if(!m) return null;
        const link = 'https://www.pinterest.com/pin/' + m[1] + '/';
        return { id: link, link, url: 'https://i.pinimg.com/736x/' + m[2], fallbackUrl: 'https://i.pinimg.com/236x/' + m[2], title: '' };
      }).filter(Boolean);
      return pins.length >= PINTEREST_PICK_COUNT ? pins : [];
    }catch(e){
      console.error('Saved home feed read failed', e);
      return [];
    }
  }
  // Opens the script, then refreshes when you come back from it. Waits for the page to be hidden
  // first: iOS asks "Open in Scriptable?" over the page, and that must not count as coming back.
  function openPhoneHomeFeedScript(){
    const cat = activeMotivationCategory(); if(!cat || cat.source !== 'pinterest') return;
    const catId = cat.id;
    let left = false;
    const onChange = ()=>{
      if(document.visibilityState === 'hidden'){ left = true; return; }
      if(!left) return;
      document.removeEventListener('visibilitychange', onChange);
      syncPinterestCategory(catId, true);
    };
    document.addEventListener('visibilitychange', onChange);
    window.location.href = PINTEREST_FEED_SCRIPT;
  }

  // Sign-in management, kept in the collection menu because that is where the collection is.
  // Prompt-driven like the rest of this menu.
  async function promptPinterestHomeFeed(){
    if(typeof valLocalUrl !== 'function' || !valHelperToken()){
      window.alert('Reading your Pinterest home feed needs the local helper running on this machine.\n\n'
        + 'Start it from Settings → Valorant local helper, paste its token there once, then come back.');
      return;
    }

    let status = null;
    try{
      const res = await fetch(valLocalUrl() + '/status', { signal: AbortSignal.timeout(6000) });
      status = await res.json();
    }catch(e){
      window.alert('The local helper isn’t responding. Start it, then try again.');
      return;
    }

    if(status && status.pinterest && status.pinterest.saved){
      const when = status.pinterest.savedAt ? new Date(status.pinterest.savedAt).toLocaleDateString() : 'earlier';
      if(!window.confirm('Signed in to Pinterest on this machine (since ' + when + ').\n\n'
        + 'OK to sign out and forget the saved session, or Cancel to leave it alone.')) return;
      try{ await helperPost('/pinterest-login', { forget: true }); }catch(e){ /* helper went away */ }
      window.alert('Signed out. The collection will go back to the public Discover pins.');
      return;
    }

    if(!window.confirm('Open a browser window to sign in to Pinterest?\n\n'
      + 'The window is a fresh, separate one — you sign in there, and only the resulting cookie is '
      + 'saved, to a gitignored file on this machine. It is never uploaded anywhere.\n\n'
      + 'IMPORTANT: let the window close ITSELF once you are signed in. Closing it by hand a moment '
      + 'too early ends the sign-in before the cookie can be read, which is exactly how a half-'
      + 'finished one gets picked up.\n\n'
      + 'Cancel if you would rather paste the cookie by hand instead.')){
      await promptPinterestCookiePaste();
      return;
    }

    try{
      const started = await helperPost('/pinterest-login-window', {});
      if(!started || !started.ok) throw new Error((started && started.error) || 'Could not open a window.');
    }catch(err){
      window.alert('Couldn’t open the sign-in window: ' + ((err && err.message) || err)
        + '\n\nYou can paste the cookie by hand instead.');
      await promptPinterestCookiePaste();
      return;
    }

    // Poll rather than hold anything open: signing in takes as long as it takes, and the window
    // outlives this page anyway (the Valorant login-window ruling).
    const deadline = Date.now() + 10 * 60 * 1000;
    while(Date.now() < deadline){
      await new Promise(r=>setTimeout(r, 1500));
      let s;
      try{ s = await helperPost('/pinterest-login-window-status', {}, 8000); }
      catch(e){ continue; }
      if(!s) continue;
      if(s.status === 'done'){
        window.alert('Signed in. Your collection will now pull from your real Pinterest home feed.');
        const cat = activeMotivationCategory();
        if(cat && cat.source === 'pinterest'){ cat.lastSync = ''; save(); syncPinterestCategory(cat.id, true); }
        return;
      }
      if(s.status === 'error' || s.status === 'cancelled'){
        window.alert('Sign-in didn’t finish: ' + (s.error || s.status));
        return;
      }
    }
    window.alert('Timed out waiting for the sign-in.');
  }

  async function promptPinterestCookiePaste(){
    const sess = window.prompt('Paste your _pinterest_sess cookie.\n\n'
      + 'In Chrome, signed in to pinterest.com: F12 → Application → Cookies → https://www.pinterest.com,\n'
      + 'then copy the VALUE of _pinterest_sess.', '');
    if(sess === null || !sess.trim()) return;
    const csrf = window.prompt('And the csrftoken cookie from the same list (needed — Pinterest checks the pair):', '');
    if(csrf === null) return;
    try{
      const r = await helperPost('/pinterest-login', { sess: sess.trim(), csrf: (csrf || '').trim() }, 30000);
      if(!r || !r.ok) throw new Error((r && r.error) || 'Those cookies did not work.');
      window.alert('Signed in — read ' + (r.pins || 0) + ' pins from your feed.');
      const cat = activeMotivationCategory();
      if(cat && cat.source === 'pinterest'){ cat.lastSync = ''; save(); syncPinterestCategory(cat.id, true); }
    }catch(err){
      window.alert('Couldn’t save that: ' + ((err && err.message) || err));
    }
  }

  // One comma-separated line for both lists, with a leading "-" marking a word to block. Two
  // prompts would make the common case (just say what you want) twice the work, and the minus is
  // the same shorthand a search box uses. Stored as two arrays rather than one list of prefixed
  // tokens, so the "-" stays a detail of this editor and never reaches the request.
  function promptMotivationKeywords(){
    const cat = activeMotivationCategory(); if(!cat || cat.source !== 'pinterest') return;
    const current = (cat.keywords || []).concat((cat.excludeWords || []).map(w=>'-'+w)).join(', ');
    const entered = window.prompt(
      'Words this collection should show — comma separated.\n'
      + 'Put a minus in front to block a word instead: cars, aviation, -makeup\n\n'
      + 'Whole words only, so “car” matches “car” and “cars” but not “supercar”.\n'
      + 'Leave blank to show everything.', current);
    if(entered === null) return;

    const keywords = [], excludeWords = [];
    entered.split(',').forEach(raw=>{
      let t = String(raw).trim();
      if(!t) return;
      const block = t[0] === '-';
      if(block) t = t.slice(1).trim();
      // Same caps the Edge Function enforces — matched against every pin in a pool of up to 800,
      // and this rides the shared blob like every other category field.
      t = t.slice(0, 40);
      if(!t) return;
      const list = block ? excludeWords : keywords;
      if(list.length < 20 && !list.some(x=>x.toLowerCase() === t.toLowerCase())) list.push(t);
    });
    cat.keywords = keywords;
    cat.excludeWords = excludeWords;
    // Which creators "matched" was an answer about the old words, so it can't be carried over to
    // new ones — it would steer the next sync towards the topic just abandoned.
    cat.hitCreators = [];
    // The pins on screen were picked under the old terms, so re-sync now rather than leaving a
    // filter that visibly does nothing until tomorrow — the toggleMotivationDiscover reasoning.
    cat.lastSync = '';
    save(); renderMotivation();
    syncPinterestCategory(cat.id, true);
  }

  // Flips the collection between "pins I've never saved" and "my own saves", and re-syncs on the
  // spot rather than waiting for tomorrow — the switch is about what you want to look at NOW, and
  // a toggle whose effect only appears the next morning reads as a toggle that did nothing.
  // lastSync is cleared first so that re-sync isn't the same-day no-op maybeSync would make of it.
  function toggleMotivationDiscover(){
    const cat = activeMotivationCategory(); if(!cat || cat.source !== 'pinterest') return;
    cat.discover = (cat.discover === false);
    cat.lastSync = '';
    save(); renderMotivation();
    syncPinterestCategory(cat.id, true);
  }

  // What a pin is remembered by in cat.seenIds. The pin's numeric id out of its page URL, not the
  // URL itself: this list rides the shared blob, which is re-serialized and re-uploaded in full on
  // every save from every tab, so at PINTEREST_SEEN_CAP the difference between a 19-character id
  // and a 49-character URL is ~20KB on every one of those saves. Falls back to whatever the record
  // is keyed by, so an unrecognised shape is still remembered rather than shown forever.
  function pinterestPinKey(p){
    const m = String((p && p.link) || '').match(/\/pin\/([A-Za-z0-9_-]{1,64})\/?$/);
    return m ? m[1] : String((p && p.id) || (p && p.url) || '');
  }

  // Picks the day's PINTEREST_PICK_COUNT out of the merged pool, preferring pins this collection
  // hasn't shown yet. Drawing uniformly at random — which is what this used to do — means the pool
  // is sampled WITH replacement across days: with 300 pins and 25 a day you meet about two of
  // yesterday's every morning and never work through the archive, which reads as the same photos
  // recycling forever. Tracking turns instead guarantees every pin in the pool gets shown once
  // before any is shown twice, so a 300-pin pool is twelve days of genuinely new photos.
  //
  // Returns { picked, seenIds, fresh } — the caller stores seenIds only once the pick is
  // committed, and `fresh` (how many of the picks had never been shown) is logged, not shown.
  function pickPinterestPins(pool, prevSeen){
    const prev = Array.isArray(prevSeen) ? prevSeen : [];
    const seen = new Set(prev);
    const key = pinterestPinKey;

    const unseen = pool.filter(p => !seen.has(key(p)));
    for(let i = unseen.length - 1; i > 0; i--){
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = unseen[i]; unseen[i] = unseen[j]; unseen[j] = tmp;
    }
    const picked = unseen.slice(0, PINTEREST_PICK_COUNT);
    const fresh = picked.length;
    if(picked.length >= PINTEREST_PICK_COUNT){
      return { picked, fresh, seenIds: prev.concat(picked.map(key)).slice(-PINTEREST_SEEN_CAP) };
    }

    // The pool is exhausted — everything in it has had a turn. Start a new cycle, topping up from
    // the pins already shown in the order they were shown, so the ones seen longest ago come back
    // first and today can't repeat yesterday. prev holds each id's turn order; a pin with no entry
    // (the pool grew past the cap) sorts ahead of every pin that does.
    const order = new Map(prev.map((id, i) => [id, i]));
    const rank = p => { const k = key(p); return order.has(k) ? order.get(k) : -1; };
    const taken = new Set(picked.map(key));
    const rest = pool.filter(p => !taken.has(key(p))).sort((a, b) => rank(a) - rank(b));
    picked.push(...rest.slice(0, PINTEREST_PICK_COUNT - picked.length));
    // The cycle resets with only today's turns recorded, so tomorrow the whole pool is fresh again
    // except for these — which is exactly the "don't repeat yesterday" the top-up just arranged.
    return { picked, fresh, seenIds: picked.map(key) };
  }

  /* ---------- committing a day's pins ----------
     Shared by both pools — your real home feed (local helper) and the public Discover merge (Edge
     Function) — because everything from here down is the same job whichever answered: swap the
     images, remember the turns, stamp the day, and go and find out which of them are videos. The
     two paths differ only in where `picked` came from and what gets logged. */
  function commitPinterestPicks(cat, picked){
    // No-op for i.pinimg.com URLs (it only matches Storage paths), but it keeps the bucket
    // clean if a real upload ever ended up in here.
    cat.images.forEach(img=> deleteStorageImage(img.url));
    // videoUrl starts empty for every pin and is filled in afterwards by resolvePinterestVideos()
    // — neither pool can tell us which of these are videos.
    const created = picked.map(p=>({ id: uid(), url: p.url, fallbackUrl: p.fallbackUrl, link: p.link, videoUrl: '', createdAt: Date.now() }));
    cat.images = created;
    cat.lastSync = localDateStr(new Date());
    return created;
  }
  function finishPinterestSync(cat, created){
    delete motivationSlideIdx[cat.id]; // start the new set from the top
    save(); renderMotivation();
    resolvePinterestVideos(cat.id, created); // not awaited — see resolvePinterestVideos
  }

  // The home-feed path's whole commit, in the shape the Edge Function path does inline. Kept short
  // on purpose: the home feed needs none of the board/creator bookkeeping, because it is not
  // reconstructed from anything — Pinterest already chose these pins for you.
  function applyPinterestPins(cat, pins, opts){
    const { picked, seenIds, fresh } = pickPinterestPins(pins, cat.seenIds);
    cat.seenIds = seenIds;
    const created = commitPinterestPicks(cat, picked);
    console.info('Pinterest sync: picked ' + picked.length + ' of ' + pins.length + ' pins '
      + opts.note + ' (' + fresh + ' never shown before)');
    if(opts.manual && opts.fromPhone && fresh < picked.length){
      window.alert('You’ve now seen every pin in your saved feed, so some of these are repeats.\n\n'
        + 'On your iPhone, tap Home feed in this menu to get new ones.');
    }
    if(opts.manual && opts.matched === 0){
      window.alert('None of your keywords matched anything in your home feed just now, so it is '
        + 'showing unfiltered pins.\n\nTry broader words, or fewer of them.');
    }
    finishPinterestSync(cat, created);
  }

  // Pulls the profile's public pins and keeps PINTEREST_PICK_COUNT of them, replacing whatever was
  // showing. Any failure leaves the existing images alone — a Pinterest hiccup shouldn't empty
  // the collection — and only speaks up when the user asked for this (manual), not on the silent
  // once-a-day refresh.
  // Called with the new pins in hand, just before they are committed. Fetching them takes seconds
  // and the page may have been open for hours, so another writer (the Dailies or Valorant widget,
  // the PC) may have moved the row on and the save would be refused. Pulling replaces every object
  // in `state`, which is why this returns the collection again rather than letting the caller keep
  // its old one. null = there is nothing to commit into any more.
  async function pinterestCategoryForCommit(catId, manual){
    const showing = motivationActiveCatId;
    const pulled = await pullIfRemoteNewer();
    if(pulled) motivationActiveCatId = showing; // renderAll() went back to the pinned collection
    const cat = state.motivation.categories.find(c=>c.id===catId && c.source==='pinterest') || null;
    // Another device already did today's automatic refresh: show its pins, don't replace them.
    const already = pulled && !manual && cat && cat.lastSync === localDateStr(new Date());
    if(pulled && (!cat || already)) renderMotivation();
    return already ? null : cat;
  }

  async function syncPinterestCategory(catId, manual){
    let cat = state.motivation.categories.find(c=>c.id===catId);
    if(!cat || cat.source !== 'pinterest' || !cat.pinterestUser) return;
    if(pinterestSyncing) return;
    if(!supa){
      if(manual) window.alert('Pinterest sync needs the Supabase connection — it isn’t available in this copy of the app.');
      return;
    }

    pinterestSyncing = true;
    const btn = el('motivationSyncPinterestBtn');
    const btnLabel = btn.textContent;
    btn.textContent = 'Refreshing…'; btn.disabled = true;

    try{
      // Your real home feed first, when this machine can answer for it. It is strictly the better
      // pool — it is the feed you already like, personalised by Pinterest rather than reconstructed
      // from the creators behind your saves — so it is preferred whenever it is available rather
      // than being a mode you have to pick. It answers only where the helper runs, and returns null
      // otherwise, which is what makes the public path below a fallback rather than dead code.
      // Only under Discover: with Discover off you asked for your own saves, which this isn't.
      if(cat.discover !== false){
        const home = await fetchPinterestHomeFeed(cat);
        if(home){
          cat = await pinterestCategoryForCommit(catId, manual);
          if(!cat) return;
          applyPinterestPins(cat, home.pins, {
            source: 'home feed',
            note: 'from your Pinterest home feed',
            matched: typeof home.matched === 'number' ? home.matched : null,
            manual,
          });
          return;
        }
        // Falling back is correct, but doing it SILENTLY is not: a dead session then looks exactly
        // like a working one showing worse pins, which is indistinguishable from the feature simply
        // being bad. Said only on a sync you asked for — the daily one stays quiet — and only when
        // this machine could plausibly have answered, so a phone never sees it.
        const saved = await fetchPhoneHomeFeed(cat);
        if(manual && pinterestHelperNote){
          const why = pinterestHelperNote === 'no_session'
            ? 'you are not signed in to Pinterest on this machine yet'
            : (pinterestHelperNote === 'expired' || pinterestHelperNote === 'signed_out')
              ? 'your saved Pinterest sign-in is no longer valid'
              : 'your Pinterest home feed could not be read (' + pinterestHelperNote + ')';
          window.alert('Showing ' + (saved.length ? 'the feed your iPhone saved' : 'the public Discover pins') + ', because ' + why + '.\n\n'
            + 'Use “🏠 Home feed sign-in…” in this menu to fix that.');
        }
        if(saved.length){
          cat = await pinterestCategoryForCommit(catId, manual);
          if(!cat) return;
          applyPinterestPins(cat, saved, { source: 'iphone feed', note: 'from the home feed your iPhone saved', matched: null, manual, fromPhone: true });
          return;
        }
      }

      // The boards this collection already knows about ride along: the server can only discover
      // the boards you pinned to lately, so without this the pool would shrink back to "recent"
      // every day instead of reaching into the archive.
      const knownBoards = Array.isArray(cat.boardSlugs) ? cat.boardSlugs : [];
      // Same for the creators behind those pins, which is the pool Discover draws from — a sync
      // only harvests the creators of the pins it happened to read, so the remembered list is what
      // widens the taste graph instead of resampling the same recent corner of it.
      const knownCreators = Array.isArray(cat.creatorIds) ? cat.creatorIds : [];
      const wantDiscover = cat.discover !== false;
      const { data, error } = await supa.functions.invoke('pinterest-feed', {
        body: {
          username: cat.pinterestUser, boards: knownBoards, creators: knownCreators, discover: wantDiscover,
          keywords: Array.isArray(cat.keywords) ? cat.keywords : [],
          exclude: Array.isArray(cat.excludeWords) ? cat.excludeWords : [],
          // Creators that matched the keywords before. A narrow topic is a lottery on a random
          // sample of 131 creators, so this is what makes the filter sharpen with use instead of
          // re-rolling every morning.
          hits: Array.isArray(cat.hitCreators) ? cat.hitCreators : [],
        },
      });
      if(error){
        // A non-2xx from the function arrives as a generic "non-2xx status code" message; the
        // readable one is in the response body, same unwrapping as uploadJobResume() in jobs.js.
        let detail = '';
        if(error.context && typeof error.context.json === 'function'){
          try{ detail = (await error.context.json())?.error || ''; }catch(_){}
        }
        throw new Error(detail || error.message);
      }
      if(data && data.error) throw new Error(data.error);
      const pins = (data && data.pins) || [];
      if(!pins.length) throw new Error('That Pinterest profile has no public pins to show.');

      cat = await pinterestCategoryForCommit(catId, manual);
      if(!cat) return;
      const { picked, seenIds, fresh } = pickPinterestPins(pins, cat.seenIds);

      // Boards that answered just now go to the front, then the ones already remembered — so a
      // board that has gone quiet drifts to the tail and eventually falls off the cap, while a
      // one-off failure to read a board costs nothing.
      const returned = Array.isArray(data.boardSlugs) ? data.boardSlugs.filter(s=>typeof s === 'string') : [];
      cat.boardSlugs = returned.concat(knownBoards.filter(s=>!returned.includes(s))).slice(0, PINTEREST_BOARD_CAP);
      // Creators come back as the union the server built (remembered + newly harvested), so this
      // is a replace rather than a merge — unlike the boards above, which are ordered by whether
      // they still answer.
      if(Array.isArray(data.creatorIds)) cat.creatorIds = data.creatorIds.filter(s=>typeof s === 'string').slice(0, PINTEREST_CREATOR_CAP);
      // Already merged with what was sent, so this is a replace like creatorIds above.
      if(Array.isArray(data.hits)) cat.hitCreators = data.hits.filter(s=>typeof s === 'string').slice(0, PINTEREST_CREATOR_CAP);

      cat.seenIds = seenIds;
      const created = commitPinterestPicks(cat, picked);
      // Logged, not shown: the header stays clean, but this is how you check whether board
      // discovery actually found your boards (a pool in the hundreds) or fell back to the
      // profile feed's ~25 most recent saves. Only the 25 picked above are stored. `fresh` is how
      // many of today's pins this collection had never shown before — it dropping below the pick
      // count means the pool has been worked through and a new cycle started, not that something
      // is broken.
      // In Discover mode `pins` is already the never-saved pool, so the counts describe that pool
      // rather than the profile's own; `discovered: 0` is the server saying it fell back to your
      // own pins, which is the one case worth telling the user about.
      const discoverGot = (data && typeof data.discovered === 'number') ? data.discovered : null;
      console.info('Pinterest sync: picked ' + picked.length + ' of ' + pins.length
        + (wantDiscover ? ' never-saved pins from ' + ((cat.creatorIds || []).length) + ' known creators' : ' pins')
        + ' across ' + ((data && data.boards) || 0) + ' boards (' + fresh + ' never shown before)');
      // Two different fallbacks, and they need different words: `discovered: 0` means it couldn't
      // find anything new at all, `matched: 0` means the keywords matched nothing so the filter was
      // ignored. Only ever said on a sync the user asked for — the silent daily one stays silent.
      const matched = (data && typeof data.matched === 'number') ? data.matched : null;
      const hasTerms = (Array.isArray(cat.keywords) && cat.keywords.length) || (Array.isArray(cat.excludeWords) && cat.excludeWords.length);
      if(manual && hasTerms && matched === 0){
        window.alert('None of your keywords matched anything this time, so the collection is showing unfiltered pins.\n\nTry broader words, or fewer of them — keywords match whole words, so “car” finds “car” and “cars” but not “supercar”.');
      } else if(manual && wantDiscover && discoverGot === 0){
        window.alert('Couldn’t find any new pins this time — showing your own saves instead.\n\nDiscover works from the creators behind pins you’ve saved, so it needs a sync or two to build that list up.');
      }
      finishPinterestSync(cat, created);
    }catch(err){
      console.error('Pinterest sync failed', err);
      if(manual) window.alert((err && err.message) || 'Could not refresh from Pinterest.');
    }finally{
      pinterestSyncing = false;
      btn.textContent = btnLabel; btn.disabled = false;
    }
  }

  // Second pass over the pins the sync just picked, asking which of them are videos. Deliberately
  // fire-and-forget, after the images are already on screen and saved: resolving means the Edge
  // Function fetches ~25 pin pages, which is slower than the feed read itself, and none of it is
  // needed for the collection to work. So a slow or failed resolve costs nothing visible — the
  // pins simply stay stills, exactly as they were before this existed. Only the picked pins are
  // resolved, not the whole 138-380 pin pool, which is what keeps it to one extra call a day.
  async function resolvePinterestVideos(catId, images){
    const links = images.map(i=>i.link).filter(Boolean);
    if(!links.length || !supa) return;

    let videos;
    try{
      const { data, error } = await supa.functions.invoke('pinterest-feed', { body: { resolve: links } });
      if(error || !data || !data.videos) return;
      videos = data.videos;
    }catch(err){
      console.error('Pinterest video resolve failed', err);
      return;
    }

    const cat = state.motivation.categories.find(c=>c.id===catId);
    if(!cat) return; // collection deleted while we were resolving

    let changed = 0;
    images.forEach(rec=>{
      const url = rec.link && videos[rec.link];
      if(!url) return;
      // Matched by record id, never by index: another sync (or a delete, or a drag-reorder) may
      // have rewritten cat.images while this was in flight, and patching by position would then
      // staple a video URL onto whatever unrelated pin now sits at that slot.
      const live = cat.images.find(x=>x.id===rec.id);
      if(!live) return;
      live.videoUrl = url; changed++;
    });
    if(!changed) return;

    console.info('Pinterest sync: ' + changed + ' of ' + links.length + ' picked pins are videos');
    save(); renderMotivation();
  }

  // Once per day, on the first app load (or first Motivation tab open) after the date rolls over.
  // The day-key comparison makes every other call a cheap no-op.
  function maybeSyncPinterestCategories(){
    const today = localDateStr(new Date());
    const due = state.motivation.categories.find(c=> c.source==='pinterest' && c.pinterestUser && c.lastSync !== today);
    if(due) syncPinterestCategory(due.id, false);
  }

  // Copies a pin into the "Saved Pins" category — an ordinary category, so the daily refresh
  // never touches it. The image URL is shared, not moved: the original stays in the Pinterest
  // category until that refresh replaces it.
  function keepMotivationImage(catId, imageId){
    const cat = state.motivation.categories.find(c=>c.id===catId); if(!cat) return;
    const img = cat.images.find(x=>x.id===imageId); if(!img) return;

    let saved = savedPinsCategory();
    if(!saved){
      saved = { id: uid(), name: PINTEREST_SAVED_CAT_NAME, images: [], pin: '', source: '', pinterestUser: '', lastSync: '', boardSlugs: [], seenIds: [], creatorIds: [], discover: false, keywords: [], excludeWords: [], hitCreators: [] };
      state.motivation.categories.push(saved);
    }
    if(saved.images.some(x=>x.url === img.url)) return; // already kept — the ✓ already says so
    // videoUrl comes along too — without it, keeping a video pin would silently downgrade it to
    // its cover still, and Saved Pins is never re-synced so nothing would ever restore it.
    saved.images.push({ id: uid(), url: img.url, fallbackUrl: img.fallbackUrl, link: img.link, videoUrl: img.videoUrl || '', createdAt: Date.now() });
    save(); renderMotivation();
  }

  function promptRenameMotivationCategory(catId){
    const cat = state.motivation.categories.find(c=>c.id===catId); if(!cat) return;
    const entered = window.prompt('Rename category:', cat.name);
    if(entered===null) return;
    const v = entered.trim();
    if(!v) return;
    cat.name = v; save(); renderMotivation();
  }

  function deleteMotivationCategory(catId){
    const cat = state.motivation.categories.find(c=>c.id===catId);
    if(!cat) return;
    const n = cat.images.length;
    if(!window.confirm('Delete "'+cat.name+'"' + (n ? ' and the ' + (n === 1 ? 'photo' : n + ' photos') + ' in it' : '') + '? This can’t be undone.')) return;
    cat.images.forEach(img=> deleteStorageImage(img.url));
    state.motivation.categories = state.motivation.categories.filter(c=>c.id!==catId);
    delete motivationSlideIdx[catId];
    delete motivationUnlockedCats[catId]; persistMotivationUnlocks();
    if(state.motivation.pinnedCategoryId === catId) state.motivation.pinnedCategoryId = '';
    save(); renderMotivation();
  }

  function promptSetMotivationCategoryPin(){
    const cat = activeMotivationCategory(); if(!cat) return;
    const has = !!cat.pin;
    const entered = window.prompt(has ? 'Change PIN for "'+cat.name+'" (leave blank to remove the lock):' : 'Set a PIN to lock "'+cat.name+'" (leave blank to cancel):', '');
    if(entered===null) return;
    const v = entered.trim();
    if(!has && !v) return;
    cat.pin = v;
    if(v) motivationUnlockedCats[cat.id] = true; // you just proved you know it by setting it
    else delete motivationUnlockedCats[cat.id];
    persistMotivationUnlocks();
    save(); renderMotivation();
  }

  function promptMotivationCatUnlock(){
    const cat = activeMotivationCategory(); if(!cat) return;
    const entered = window.prompt('Enter PIN for "'+cat.name+'":');
    if(entered===null) return;
    if(entered === cat.pin){ motivationUnlockedCats[cat.id] = true; persistMotivationUnlocks(); renderMotivation(); }
    else window.alert('Incorrect PIN.');
  }

  function promptSetMotivationPin(){
    const has = !!state.motivation.pin;
    const entered = window.prompt(has ? 'Change PIN (leave blank to remove the lock):' : 'Set a PIN to lock this tab (leave blank to cancel):', '');
    if(entered===null) return;
    const v = entered.trim();
    if(!has && !v) return;
    state.motivation.pin = v;
    if(v) motivationUnlocked = true; // you just proved you know it by setting it — no need to re-enter immediately
    persistMotivationUnlocks();
    save(); renderMotivation();
  }

  function promptMotivationUnlock(){
    const entered = window.prompt('Enter Motivation PIN:');
    if(entered===null) return;
    if(entered === state.motivation.pin){ motivationUnlocked = true; persistMotivationUnlocks(); renderMotivation(); }
    else window.alert('Incorrect PIN.');
  }

  /* ---------- mantra text-to-speech ----------
     Two engines sit behind one speakMantra(): the browser's own Web Speech API (the default — no
     dependency, no network, nothing uploaded) and ElevenLabs (a real voice, at the cost of a paid
     API call per line). The speaker button beside the mantra reads whatever mantra is currently shown;
     state.motivation.speakMantra makes it additionally read each *new* one, which means on the tap
     that rerolls it. Auto-advancing the slideshow deliberately doesn't reroll the mantra, so this
     never starts talking on its own.

     Everything the engines need is localStorage, never `state` — the browser voice list belongs to
     the device (a name picked on the phone would mean nothing on the desktop, the same reasoning as
     the unlocks above), and the ElevenLabs API key is *spendable*, so it must not ride the shared
     unauthenticated row the way state.valorant.apiKey does. Five rules hold the ElevenLabs half up:
       - It is spend, not data, so it goes through appCanWrite() like the AI suggestion call — a
         read-only guest gets the browser voice, never a request billed to somebody else's account.
       - Any failure falls back to the browser voice rather than going silent: the point of the
         button is that the mantra gets read, and a key that expired mid-week must not break it.
       - Rendered audio is memoized per key+voice+text for the session, so tapping the same mantra
         twice is free. Memory only, capped — an mp3 per mantra must never reach the shared blob.
       - One utterance at a time, across both engines: stopMantraSpeech() cancels the browser queue,
         pauses the <audio>, AND bumps mantraSpeakToken, which is what makes an in-flight fetch
         discard its own result instead of talking over the mantra you moved on to.
       - api.elevenlabs.io is called straight from the page (it sends permissive CORS, the
         api.metatft.com ruling) so there is no Edge Function here — which is exactly why its host
         must stay in sw.js's LIVE_DATA_HOSTS: the cross-origin branch is cache-FIRST, and a cached
         audio response would pin one mantra's recording over every later line. */
  const motivationTTS = ('speechSynthesis' in window) ? window.speechSynthesis : null;
  const MANTRA_VOICE_KEY = 'motivation-mantra-voice';
  const MANTRA_ENGINE_KEY = 'motivation-mantra-engine';
  const MANTRA_11_KEY_KEY = 'motivation-mantra-11-key';
  const MANTRA_11_VOICE_KEY = 'motivation-mantra-11-voice';
  const ELEVEN_API = 'https://api.elevenlabs.io/v1';
  const ELEVEN_MODEL = 'eleven_multilingual_v2'; // the quality model; a mantra is one short line, so latency isn't the constraint
  const ELEVEN_CACHE_CAP = 24;
  function mantraLS(k){ try{ return localStorage.getItem(k) || ''; }catch(e){ return ''; } }
  function mantraLSSet(k, v){ try{ localStorage.setItem(k, v); }catch(e){} }

  let mantraVoiceURI = mantraLS(MANTRA_VOICE_KEY);
  let mantraEngine = mantraLS(MANTRA_ENGINE_KEY) === 'elevenlabs' ? 'elevenlabs' : 'browser';
  let elevenKey = mantraLS(MANTRA_11_KEY_KEY);
  let elevenVoiceId = mantraLS(MANTRA_11_VOICE_KEY);
  let elevenVoices = null;      // null = never loaded; [] = loaded and the account has none
  let elevenVoicesKey = '';     // which API key the loaded list belongs to
  let elevenLoading = false;
  let elevenNote = '';          // last error/status line shown under the picker
  const elevenAudioCache = new Map(); // 'key|voice|text' -> object URL (session only)
  let mantraAudio = null;
  let mantraSpeakToken = 0;

  function elevenReady(){ return mantraEngine === 'elevenlabs' && !!elevenKey && !!elevenVoiceId && appCanWrite(); }
  function mantraSpeechAvailable(){ return !!motivationTTS || (mantraEngine === 'elevenlabs' && !!elevenKey); }

  function mantraVoices(){
    if(!motivationTTS) return [];
    // Chrome populates this asynchronously — an empty list here means "not yet", which is what
    // the voiceschanged listener below re-renders for rather than an unsupported browser.
    let list = [];
    try{ list = motivationTTS.getVoices() || []; }catch(e){ return []; }
    return list.slice().sort((a,b)=> String(a.lang).localeCompare(String(b.lang)) || String(a.name).localeCompare(String(b.name)));
  }
  // null = leave utterance.voice unset and let the browser pick its own default, which is the
  // right behaviour both before the list has loaded and after a saved voice disappears.
  function pickMantraVoice(){
    return mantraVoices().find(v=>v.voiceURI === mantraVoiceURI) || null;
  }

  function stopMantraSpeech(){
    mantraSpeakToken++; // anything already in flight now belongs to a mantra nobody is looking at
    if(motivationTTS){ try{ motivationTTS.cancel(); }catch(e){} }
    if(mantraAudio){ try{ mantraAudio.pause(); }catch(e){} mantraAudio = null; }
  }

  function currentMantraText(){
    // Read from the element rather than state.mantras[mantraIdx]: what should be spoken is
    // definitionally the line on screen, whoever last wrote it there.
    const node = el('mantraText');
    return node ? (node.textContent || '').trim() : '';
  }

  function speakMantraBrowser(text){
    if(!motivationTTS) return;
    const u = new SpeechSynthesisUtterance(text);
    u.rate = 0.92; // a mantra read at the default rate sounds hurried
    const voice = pickMantraVoice();
    if(voice){ u.voice = voice; u.lang = voice.lang; }
    try{ motivationTTS.speak(u); }catch(e){}
  }

  // ElevenLabs answers a refusal with its own reason in the body (`detail.message` / `detail.status`),
  // and the reasons are not interchangeable: a *scoped* key missing "Voices: read" or "Text to
  // Speech" 401s exactly like a wrong key, and an exhausted quota reads as a failure of the key too.
  // Reporting a flat "rejected the API key" for all three sends you off to regenerate a key that was
  // never the problem, so the body is what gets shown and the status is only the fallback.
  function elevenError(res){
    return res.text().then(body=>{
      let detail = null;
      try{ detail = (JSON.parse(body) || {}).detail; }catch(e){}
      const msg = detail && (detail.message || detail.status || (typeof detail === 'string' ? detail : ''));
      if(msg) return new Error('ElevenLabs: ' + msg);
      if(res.status === 401 || res.status === 403) return new Error('ElevenLabs rejected the API key');
      return new Error('ElevenLabs error ' + res.status);
    }, ()=> new Error('ElevenLabs error ' + res.status));
  }

  function elevenAudioUrl(text){
    const cacheKey = elevenKey.slice(-6) + '|' + elevenVoiceId + '|' + text;
    const hit = elevenAudioCache.get(cacheKey);
    if(hit) return Promise.resolve(hit);
    return fetch(ELEVEN_API + '/text-to-speech/' + encodeURIComponent(elevenVoiceId), {
      method: 'POST',
      headers: { 'xi-api-key': elevenKey, 'Content-Type': 'application/json', 'Accept': 'audio/mpeg' },
      body: JSON.stringify({ text, model_id: ELEVEN_MODEL, voice_settings: { stability: 0.45, similarity_boost: 0.8 } })
    }).then(res=>{
      if(!res.ok) return elevenError(res).then(e=>{ throw e; });
      return res.blob();
    }).then(blob=>{
      const url = URL.createObjectURL(blob);
      elevenAudioCache.set(cacheKey, url);
      if(elevenAudioCache.size > ELEVEN_CACHE_CAP){
        const oldest = elevenAudioCache.keys().next().value;
        const dead = elevenAudioCache.get(oldest);
        elevenAudioCache.delete(oldest);
        try{ URL.revokeObjectURL(dead); }catch(e){}
      }
      return url;
    });
  }

  function speakMantra(){
    if(!state.mantras.length) return;
    const text = currentMantraText();
    if(!text) return;
    // cancel() first, never queue — a second tap replaces what's being read. Queueing would let
    // tapping through a collection back up a minute of speech behind the image you're looking at.
    stopMantraSpeech();
    if(!elevenReady()){ speakMantraBrowser(text); return; }
    const token = mantraSpeakToken;
    elevenAudioUrl(text).then(url=>{
      if(token !== mantraSpeakToken) return; // superseded while the request was in flight
      const audio = new Audio(url);
      mantraAudio = audio;
      if(elevenNote){ elevenNote = ''; renderMantraSpeechControls(); }
      return audio.play();
    }).catch(err=>{
      if(token !== mantraSpeakToken) return;
      elevenNote = (err && err.message) ? err.message : 'ElevenLabs is unreachable';
      renderMantraSpeechControls();
      speakMantraBrowser(text); // the mantra still gets read
    });
  }

  // The tap on the slideshow both rerolls the mantra and, if enabled, reads the new one.
  function rerollAndSpeakMantra(){
    rerollMantra();
    if(state.motivation.speakMantra) speakMantra();
  }

  function loadElevenVoices(){
    if(elevenLoading || !elevenKey || !appCanWrite()) return;
    if(elevenVoices && elevenVoicesKey === elevenKey) return; // already have this account's list
    elevenLoading = true; elevenNote = 'Loading voices…'; renderMantraSpeechControls();
    fetch(ELEVEN_API + '/voices', { headers: { 'xi-api-key': elevenKey } })
      .then(res=>{ if(!res.ok) return elevenError(res).then(e=>{ throw e; }); return res.json(); })
      .then(data=>{
        elevenVoices = Array.isArray(data && data.voices) ? data.voices : [];
        elevenVoicesKey = elevenKey;
        elevenNote = elevenVoices.length ? '' : 'That account has no voices.';
        // A saved voice the account no longer has would 404 on every line, so adopt the first one
        // instead of leaving a dead id selected.
        if(!elevenVoices.some(v=>v.voice_id === elevenVoiceId)){
          elevenVoiceId = elevenVoices.length ? elevenVoices[0].voice_id : '';
          mantraLSSet(MANTRA_11_VOICE_KEY, elevenVoiceId);
        }
      })
      .catch(err=>{ elevenVoices = null; elevenNote = (err && err.message) ? err.message : 'Could not reach ElevenLabs'; })
      .then(()=>{ elevenLoading = false; renderMantraSpeechControls(); });
  }

  function renderMantraSpeechControls(){
    const supported = mantraSpeechAvailable();
    el('motivationSpeechGroup').style.display = supported ? '' : 'none';
    el('mantraSpeakBtn').style.display = supported ? '' : 'none';
    if(!supported) return;

    const on = !!state.motivation.speakMantra;
    setMotivationMenuState('motivationSpeakMantraBtn', on);

    const usingEleven = mantraEngine === 'elevenlabs';
    el('mantraEngineSelect').value = mantraEngine;
    el('mantraVoiceSelect').style.display = usingEleven ? 'none' : '';
    el('mantraElevenGroup').style.display = usingEleven ? '' : 'none';

    const sel = el('mantraVoiceSelect');
    const voices = mantraVoices();
    // Rebuilt only when the list actually changed: this runs on every renderMotivation() (which
    // includes every menu open), and replacing the <option>s under an open dropdown would close it.
    const sig = voices.map(v=>v.voiceURI).join('|');
    if(sel.dataset.sig !== sig){
      sel.dataset.sig = sig;
      sel.innerHTML = '';
      const def = document.createElement('option');
      def.value = ''; def.textContent = voices.length ? 'Browser default voice' : 'No voices available';
      sel.appendChild(def);
      voices.forEach(v=>{
        const opt = document.createElement('option');
        opt.value = v.voiceURI;
        opt.textContent = v.name + ' (' + v.lang + ')'; // textContent — voice names are not ours to trust as markup
        sel.appendChild(opt);
      });
    }
    sel.value = voices.some(v=>v.voiceURI === mantraVoiceURI) ? mantraVoiceURI : '';

    // The key field is live, so never write into it while it holds the caret (the notes.js rule).
    const keyInput = el('mantraElevenKey');
    if(document.activeElement !== keyInput) keyInput.value = elevenKey;

    const vsel = el('mantraElevenVoice');
    const list = elevenVoices || [];
    const vsig = elevenVoicesKey + '::' + list.map(v=>v.voice_id).join('|');
    if(vsel.dataset.sig !== vsig){
      vsel.dataset.sig = vsig;
      vsel.innerHTML = '';
      if(!list.length){
        const def = document.createElement('option');
        def.value = ''; def.textContent = elevenKey ? 'No voices loaded' : 'Add an API key first';
        vsel.appendChild(def);
      }
      list.forEach(v=>{
        const opt = document.createElement('option');
        opt.value = v.voice_id;
        opt.textContent = v.name + (v.labels && v.labels.accent ? ' (' + v.labels.accent + ')' : ''); // textContent — voice names are not ours to trust as markup
        vsel.appendChild(opt);
      });
    }
    vsel.value = list.some(v=>v.voice_id === elevenVoiceId) ? elevenVoiceId : '';

    el('mantraElevenHint').textContent = elevenNote || (appCanWrite()
      ? 'Billed to your ElevenLabs account, one call per new line. The key stays on this device.'
      : 'This session is read-only — the browser voice is used instead.');
  }

  if(motivationTTS && motivationTTS.addEventListener) motivationTTS.addEventListener('voiceschanged', renderMantraSpeechControls);

  el('mantraSpeakBtn').addEventListener('click', e=>{
    // The overlay's own click minimizes it — asking to hear the mantra isn't asking to fold it,
    // and the wrapper underneath would otherwise also advance the slide.
    e.stopPropagation();
    speakMantra();
  });
  el('motivationSpeakMantraBtn').addEventListener('click', ()=>{
    state.motivation.speakMantra = !state.motivation.speakMantra;
    if(state.motivation.speakMantra) speakMantra(); // switching it on reads the current one, so "On" demonstrates itself
    else stopMantraSpeech();
    save(); renderMotivation();
  });
  el('mantraVoiceSelect').addEventListener('change', e=>{
    mantraVoiceURI = e.target.value;
    mantraLSSet(MANTRA_VOICE_KEY, mantraVoiceURI);
    speakMantra(); // sample the voice you just picked
  });
  el('mantraEngineSelect').addEventListener('change', e=>{
    mantraEngine = e.target.value === 'elevenlabs' ? 'elevenlabs' : 'browser';
    mantraLSSet(MANTRA_ENGINE_KEY, mantraEngine);
    stopMantraSpeech();
    elevenNote = '';
    if(mantraEngine === 'elevenlabs') loadElevenVoices();
    renderMantraSpeechControls();
  });
  // change, not input: a key is pasted or typed in full, and firing a voices fetch per keystroke
  // would spend the rate-limit budget on every prefix of it.
  el('mantraElevenKey').addEventListener('change', e=>{
    const next = e.target.value.trim();
    if(next === elevenKey) return;
    elevenKey = next;
    mantraLSSet(MANTRA_11_KEY_KEY, elevenKey);
    elevenVoices = null; elevenVoicesKey = ''; elevenNote = '';
    // The cache is keyed by the account that rendered it, so it can't outlive the key change.
    elevenAudioCache.forEach(url=>{ try{ URL.revokeObjectURL(url); }catch(err){} });
    elevenAudioCache.clear();
    loadElevenVoices();
    renderMantraSpeechControls();
  });
  el('mantraElevenVoice').addEventListener('change', e=>{
    elevenVoiceId = e.target.value;
    mantraLSSet(MANTRA_11_VOICE_KEY, elevenVoiceId);
    speakMantra(); // sample the voice you just picked
  });
  // The voice list is fetched once at boot when ElevenLabs is already the chosen engine, so the
  // first 🔊 doesn't have to wait for it — and so a revoked key is reported before it's needed.
  if(mantraEngine === 'elevenlabs' && elevenKey) loadElevenVoices();

  /* ================= VIDEO LINKS ================= */
  /* Saved links to motivational clips that live on YouTube, Instagram or TikTok. These are not
     files — there is nothing to point the slideshow's <video> at — so each one plays in a
     third-party <iframe>, which is why they get their own pane instead of joining a collection.

     Two rules hold the whole thing up:
       - An embed src is built ONLY from `videoId`, which parseMotivationVideoUrl() has already
         matched against a strict character class. The raw URL is never interpolated into markup,
         so an attribute can't be broken out of — the same discipline MD_SAFE_URL carries in
         js/notes.js, and it matters here because this rides the shared unauthenticated row.
       - Exactly one iframe is alive at a time, and leaving the pane REMOVES it. An iframe merely
         hidden keeps playing: you'd be on another tab and still hear it.

     The pane is a player with its playlist beside it. A row press selects AND plays; everything you
     can do to a video (rename, note, star, open, remove) sits under the player and acts on the
     selected one, so the list itself is only for choosing.

     Instagram embeds cannot be autoplayed or controlled from here — you press play in their own
     player, and some reels only offer "Watch on Instagram". That's a property of their embed, not
     something to fix; it's half the reason the player carries an "open" button. */

  const MOT_VIDEO_PLATFORMS = {
    youtube:   { label: 'YouTube',   icon: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="M5.500 5h13A3.500 3.500 0 0 1 22 8.500v7a3.500 3.500 0 0 1-3.500 3.500h-13A3.500 3.500 0 0 1 2 15.500v-7A3.500 3.500 0 0 1 5.500 5zM10 8.700v6.600l5.600-3.300z"/></svg>' },
    instagram: { label: 'Instagram', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.900" aria-hidden="true"><rect x="3.500" y="3.500" width="17" height="17" rx="5"/><circle cx="12" cy="12" r="4"/><circle cx="16.800" cy="7.200" r="1.100" fill="currentColor" stroke="none"/></svg>' },
    tiktok:    { label: 'TikTok',    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M13 3.500v11.800a3.700 3.700 0 1 1-3.700-3.700M13 3.500c.3 2.800 2.300 4.800 5.200 5"/></svg>' }
  };
  const MOT_VIDEO_OTHER = { label:'Video', icon:'' };
  function motVideoMeta(rec){ return MOT_VIDEO_PLATFORMS[rec.platform] || MOT_VIDEO_OTHER; }
  function motVideoName(rec){ return rec.title || motVideoMeta(rec).label + ' video'; }

  // YouTube refuses to embed into a file:// page outright (error 153, see js/music.js) because it
  // checks the framing origin, which is the string "null" there. Instagram and TikTok do NOT —
  // they render and play fine from disk — so this names YouTube rather than claiming no video
  // works, which would be plainly contradicted by the reel playing next to the message.
  const MOT_VIDEO_FILE_NOTE = 'Heads up: YouTube won’t play from a file:// page — run “node scripts/serve.mjs” and open http://localhost:8025 for those. Instagram and TikTok work either way.';

  /* Returns { platform, videoId, vertical, error }. Mirrors parsePlaylistUrl()'s shape in
     js/music.js, including its habit of returning a readable sentence instead of letting the
     failure happen invisibly inside the frame. */
  function parseMotivationVideoUrl(raw){
    const s = (raw||'').trim();
    const fail = msg => ({ platform:'', videoId:'', vertical:false, error: msg });
    if(!s) return fail('');
    let u;
    try{ u = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s); }
    catch(e){ return fail('That doesn’t look like a link. Paste the whole URL, starting with https://'); }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const path = u.pathname;

    // ---- YouTube (incl. Shorts, youtu.be, and the m./music. hosts) ----
    if(/(^|\.)youtube\.com$/.test(host) || host === 'youtu.be' || /(^|\.)youtube-nocookie\.com$/.test(host)){
      let id = '', vertical = false;
      if(host === 'youtu.be') id = path.slice(1).split('/')[0];
      else {
        const m = path.match(/^\/(shorts|embed|live|v)\/([^/?#]+)/);
        if(m){ id = m[2]; vertical = m[1] === 'shorts'; }
        else id = u.searchParams.get('v') || '';
      }
      // A YouTube id is exactly 11 of these characters; anything else is a channel//playlist/search
      // URL that has no single video in it, and guessing would embed the wrong thing.
      if(!/^[A-Za-z0-9_-]{11}$/.test(id)) return fail('No video id in that YouTube link. Use a link to one video — youtube.com/watch?v=…, youtu.be/… or youtube.com/shorts/…');
      return { platform:'youtube', videoId:id, vertical, error:'' };
    }

    // ---- Instagram (reels and ordinary posts) ----
    if(/(^|\.)instagram\.com$/.test(host)){
      // /reel/, /reels/, /p/ and /tv/ — and the same shortcodes also appear one level deeper as
      // /<user>/reel/<code>/, which is what the app's own share sheet hands you.
      const m = path.match(/\/(reel|reels|p|tv)\/([^/?#]+)/);
      if(!m) return fail('No post id in that Instagram link. Open the reel, tap ⋯ → Copy link, and paste that — it should have /reel/ or /p/ in it.');
      if(!/^[A-Za-z0-9_-]{5,}$/.test(m[2])) return fail('That Instagram link’s post id doesn’t look right — try copying it again.');
      // /reels/ is only ever a viewing route; the embed route is the singular one.
      return { platform:'instagram', videoId:m[2], vertical:true, error:'', igKind: m[1] === 'p' ? 'p' : 'reel' };
    }

    // ---- TikTok ----
    if(/(^|\.)tiktok\.com$/.test(host)){
      const m = path.match(/\/(?:@[^/]+\/video|v|embed\/v2|embed)\/(\d{6,})/);
      if(m) return { platform:'tiktok', videoId:m[1], vertical:true, error:'' };
      // vm./vt. short links and /t/ redirects carry no video id at all, and the redirect can't be
      // followed from a browser (TikTok sends no CORS headers), so there is nothing to resolve it
      // with client-side. Saying so is better than saving a link that could never play.
      if(/^(vm|vt)\./.test(u.hostname.toLowerCase()) || /^\/t\//.test(path))
        return fail('TikTok short links don’t contain the video id. Open it in TikTok, then Share → Copy link and paste the long one — it has /video/ in it.');
      return fail('No video id in that TikTok link. It should look like tiktok.com/@someone/video/1234567890.');
    }

    return fail('Only YouTube, Instagram and TikTok links can be played here.');
  }

  /* Built from the validated id alone — never from rec.url. */
  function motVideoEmbedSrc(rec){
    const id = encodeURIComponent(rec.videoId);
    if(rec.platform === 'youtube') return 'https://www.youtube-nocookie.com/embed/' + id + '?autoplay=1&rel=0&playsinline=1';
    // The press on the row or poster is the user gesture, which is why autoplay is allowed.
    // Instagram has no autoplay param at all.
    if(rec.platform === 'instagram') return 'https://www.instagram.com/' + (rec.igKind === 'p' ? 'p' : 'reel') + '/' + id + '/embed/';
    if(rec.platform === 'tiktok') return 'https://www.tiktok.com/player/v1/' + id + '?autoplay=1&rel=0'; // the player TikTok's own oEmbed hands out: just the video, at whatever size the frame is
    return '';
  }

  /* Thumbnails, and why the three platforms differ.
       YouTube  — derivable from the id alone, no request at all. i.ytimg.com is already exempt in
                  sw.js, so it's a live fetch and never a stale cached frame.
       TikTok   — not derivable, but its oEmbed returns thumbnail_url and is CORS-open, and we're
                  already calling that endpoint for the title, so it costs nothing extra.
                  As of Dec 2026 that response has come back with only the embed html, no title or
                  thumbnail, so these rows show the platform tile too. The lookup stays: it's
                  free, and it fills them in again if TikTok restores the fields.
       Instagram— there is no keyless route. The legacy api.instagram.com/oembed now 302s to an
                  HTML page with no Access-Control-Allow-Origin, graph.facebook.com's
                  instagram_oembed requires an app token, and /p/<code>/media/ is 404. So those
                  rows keep the platform tile (its real cover shows in the player); don't add a scraper.

     The TikTok URL is deliberately NOT persisted. It's signed and expires, which is exactly the
     kind of volatile third-party value the rest of this app keeps out of the shared blob
     (state.valorant.live, calEvents) — a stored one would rot into a broken image, and it would
     be re-uploaded with every unrelated save until it did. Memory-only means it's simply fetched
     again next session. */
  const motVideoThumbCache = {};   // 'platform:id' -> url, this session only
  const motVideoMetaPending = {};  // same key -> true while a lookup is in flight

  function motVideoKey(rec){ return rec.platform + ':' + rec.videoId; }

  // mqdefault for a row (16:9, no baked-in black bars), hqdefault for the poster: that one is 4:3
  // with bars above and below, and a 16:9 stage crops exactly those off.
  function motVideoThumbUrl(rec, big){
    if(rec.platform === 'youtube') return 'https://i.ytimg.com/vi/' + encodeURIComponent(rec.videoId) + (big ? '/hqdefault.jpg' : '/mqdefault.jpg');
    return motVideoThumbCache[motVideoKey(rec)] || '';
  }

  // The one place ordering happens — favourites first, then newest. Anything else sorting its own
  // copy is how two views of one list start disagreeing (the tftSortedEntries() rule).
  function motVideosSorted(){
    return state.motivation.videos.slice().sort((a,b)=>{
      if(!!a.fav !== !!b.fav) return a.fav ? -1 : 1;
      return (b.createdAt||0) - (a.createdAt||0);
    });
  }

  function setMotVideoHint(msg){
    const hint = el('motVideoHint');
    if(!hint) return;
    const text = msg || (location.protocol === 'file:' ? MOT_VIDEO_FILE_NOTE : '');
    hint.textContent = text;
    hint.style.display = text ? 'block' : 'none';
  }

  /* ---------- player + playlist ---------- */
  // Which video the player is on, and which one actually has a live iframe. Module-level, not
  // state: picking a video is not data, and a save() here would re-upload the shared blob per tap.
  let motVideoSelId = null;
  let motVideoLiveId = null;

  /* On a phone the player and the playlist take turns filling the screen (styles.css, the
     max-width:980px block), so neither is squeezed and the page never scrolls. The playlist is what
     you land on, picking a video swaps to the player. Wider than that both are always visible and
     this class changes nothing. The player keeps playing underneath an open playlist. */
  function setMotVideoList(open, moveFocus){
    el('motVid').classList.toggle('is-list-open', open);
    // The control just pressed is on the half being hidden, so hand focus to its counterpart.
    if(moveFocus) el(open ? 'motVideoListCloseBtn' : 'motVideoListBtn').focus({preventScroll:true});
  }

  function motVideoSelected(){ return motVideoById(motVideoSelId) || motVideosSorted()[0] || null; }

  function motVideoTile(rec, big){
    const tile = document.createElement('span');
    tile.className = 'mot-vid-tile pf-' + (MOT_VIDEO_PLATFORMS[rec.platform] ? rec.platform : 'other');
    tile.innerHTML = motVideoMeta(rec).icon; // a constant from the table above, never user text
    const url = motVideoThumbUrl(rec, big);
    if(url){
      const im = document.createElement('img');
      im.alt = ''; if(!big) im.loading = 'lazy';
      // A dead thumbnail falls back to the platform tile underneath, never a broken-image frame.
      im.addEventListener('error', ()=> im.remove());
      im.src = url;
      tile.appendChild(im);
    }
    return tile;
  }

  /* Safe to call at any time, including while a clip is playing: the list and the fields repaint,
     and the stage is left alone as long as its iframe is still the selected video's. That matters
     because renderAll() lands here after every save made on this tab. */
  function renderMotivationVideos(){
    const list = el('motVideoList');
    if(!list) return;
    const vids = motVideosSorted();
    const sel = motVideoSelected();
    motVideoSelId = sel ? sel.id : null;
    el('motVid').classList.toggle('is-empty', !vids.length);
    el('motVideoEmpty').style.display = vids.length ? 'none' : 'block';
    el('motVideoCount').textContent = vids.length || '';

    // Rows are rebuilt, so put keyboard focus back on the row that had it.
    const focusedRow = list.contains(document.activeElement) ? document.activeElement.dataset.videoId : null;
    const scroll = list.scrollTop;
    list.innerHTML = '';
    vids.forEach(rec=>{
      const row = document.createElement('button');
      row.type = 'button';
      row.className = 'mot-vid-row';
      row.dataset.videoId = rec.id;
      row.appendChild(motVideoTile(rec));
      const txt = document.createElement('span');
      txt.className = 'mot-vid-txt';
      txt.appendChild(document.createElement('b'));
      txt.appendChild(document.createElement('small'));
      row.appendChild(txt);
      if(rec.fav){
        const star = document.createElement('span');
        star.className = 'mot-vid-star'; star.textContent = '★';
        star.setAttribute('role', 'img'); star.setAttribute('aria-label', 'Pinned');
        row.appendChild(star);
      }
      list.appendChild(row);
      paintMotVideoRow(rec, row);
      if(rec.id === focusedRow) row.focus({preventScroll:true});
    });
    list.scrollTop = scroll;
    renderMotVideoStage(sel);
    renderMotVideoInfo(sel);
  }

  // The text half of a row on its own, so committing a rename never has to rebuild the list: that
  // commit usually comes from pressing another row, and a rebuild would destroy the row between
  // its mousedown and its click.
  function paintMotVideoRow(rec, row){
    row = row || Array.from(el('motVideoList').children).find(r=> r.dataset.videoId === rec.id);
    if(!row) return;
    row.querySelector('b').textContent = motVideoName(rec);
    row.querySelector('small').textContent = motVideoMeta(rec).label + (rec.note ? ' · ' + rec.note : '');
    row.title = motVideoName(rec);
    if(rec.id === motVideoSelId) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
  }

  function renderMotVideoInfo(rec){
    if(!rec) return;
    // Never overwrite a field you're typing in.
    const t = el('motVideoTitle'), n = el('motVideoNote');
    if(document.activeElement !== t) t.value = rec.title || '';
    t.placeholder = motVideoMeta(rec).label + ' video';
    if(document.activeElement !== n) n.value = rec.note || '';
    const fav = el('motVideoFavBtn');
    fav.classList.toggle('is-fav', !!rec.fav);
    fav.setAttribute('aria-pressed', String(!!rec.fav));
    fav.title = rec.fav ? 'Unpin from the top' : 'Pin to the top';
    fav.setAttribute('aria-label', 'Pin to the top');
    const open = el('motVideoOpenBtn');
    // Through .href, and only a web address: rec.url is whatever was pasted, out of a shared row.
    open.href = /^https?:\/\//i.test(rec.url) ? rec.url : 'https://' + rec.url;
    open.title = 'Open in ' + motVideoMeta(rec).label;
    open.setAttribute('aria-label', open.title);
    const alone = state.motivation.videos.length < 2;
    el('motVideoPrevBtn').disabled = alone;
    el('motVideoNextBtn').disabled = alone;
  }

  function renderMotVideoStage(rec){
    const stage = el('motVideoStage');
    if(rec && motVideoLiveId === rec.id && stage.querySelector('iframe')) return; // it's playing
    motVideoLiveId = null;
    stage.innerHTML = '';
    if(!rec) return;
    stage.classList.toggle('is-tall', !!rec.vertical);
    stage.dataset.platform = rec.platform;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mot-vid-poster';
    btn.setAttribute('aria-label', 'Play ' + motVideoName(rec));
    btn.appendChild(motVideoTile(rec, true));
    btn.insertAdjacentHTML('beforeend', '<span class="mot-vid-play" aria-hidden="true"><svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.300v13.400c0 .8.9 1.300 1.600.9l10.300-6.700c.6-.4.6-1.300 0-1.700L9.600 4.400C8.900 4 8 4.500 8 5.300z"/></svg></span>');
    // The words stand in for a missing picture, so the CSS hides them once a thumbnail is there.
    const cap = document.createElement('span');
    cap.className = 'mot-vid-cap';
    cap.innerHTML = motVideoMeta(rec).icon + '<b></b>';
    cap.querySelector('b').textContent = motVideoName(rec);
    btn.appendChild(cap);
    stage.appendChild(btn);
  }

  function playMotVideo(id){
    const rec = motVideoById(id);
    if(!rec) return;
    motVideoSelId = rec.id;
    const src = motVideoEmbedSrc(rec);
    if(src && motVideoLiveId !== rec.id){
      const stage = el('motVideoStage');
      stage.innerHTML = ''; // never two players
      stage.classList.toggle('is-tall', !!rec.vertical);
      // Drives the per-platform frame geometry in styles.css.
      stage.dataset.platform = rec.platform;
      const wrap = document.createElement('div');
      wrap.className = 'mot-vid-frame';
      const f = document.createElement('iframe');
      f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
      f.setAttribute('allowfullscreen', '');
      f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
      // The Instagram frame is sized past its own content so it never needs to scroll, but a
      // cross-origin document's overflow can't be reached from here, so ask as well.
      f.setAttribute('scrolling', 'no');
      f.setAttribute('title', motVideoName(rec));
      f.src = src;
      wrap.appendChild(f);
      stage.appendChild(wrap);
      motVideoLiveId = rec.id;
    }
    renderMotivationVideos();
    const row = el('motVideoList').querySelector('[aria-current]');
    const list = el('motVideoList');
    // Scrolls the playlist only, never the page (scrollIntoView would move both).
    if(row && list.scrollHeight > list.clientHeight){
      if(row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop;
      else if(row.offsetTop + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = row.offsetTop + row.offsetHeight - list.clientHeight;
    }
  }

  function stepMotVideo(dir){
    const vids = motVideosSorted();
    if(vids.length < 2) return;
    const i = vids.findIndex(v=> v.id === motVideoSelId);
    playMotVideo(vids[(i + dir + vids.length) % vids.length].id);
  }

  // Called by everything that takes the pane off screen (js/nav.js, the sub-tab strip, the lock).
  // Removing the iframe, not hiding it: a hidden iframe carries on playing with nothing on screen
  // to stop it. Safe to call when nothing is playing.
  function stopMotVideo(){
    if(!motVideoLiveId) return;
    motVideoLiveId = null;
    renderMotVideoStage(motVideoSelected());
  }

  /* ---------- add / mutate ---------- */
  function motVideoById(id){ return state.motivation.videos.find(v=>v.id===id) || null; }

  function addMotivationVideo(){
    const input = el('motVideoUrl');
    const raw = input.value.trim();
    if(!raw){ setMotVideoHint(''); return; }
    const parsed = parseMotivationVideoUrl(raw);
    if(parsed.error || !parsed.videoId){ setMotVideoHint(parsed.error || 'Couldn’t read that link.'); return; }
    // Dedupe on platform + id rather than on the URL string: the same reel has half a dozen link
    // forms (share link, /reels/ vs /reel/, tracking params), and they're all the same video.
    if(state.motivation.videos.some(v=>v.platform===parsed.platform && v.videoId===parsed.videoId)){
      setMotVideoHint('That one’s already saved.');
      input.select();
      return;
    }
    const rec = {
      id: uid(),
      platform: parsed.platform,
      videoId: parsed.videoId,
      url: raw,
      title: '',
      note: '',
      fav: false,
      vertical: !!parsed.vertical,
      createdAt: Date.now()
    };
    if(parsed.igKind) rec.igKind = parsed.igKind;
    state.motivation.videos.push(rec);
    if(!motVideoLiveId) motVideoSelId = rec.id; // up next in the player, unless something is playing
    input.value = '';
    setMotVideoHint('');
    save();
    renderMotivationVideos();
    fetchMotVideoMeta(rec.id);
  }

  function deleteMotivationVideo(id){
    const rec = motVideoById(id);
    if(!rec) return;
    if(!confirm('Remove "' + (rec.title || rec.url) + '"?')) return;
    // The player moves on to the neighbour, as a poster. Read before the record goes.
    const vids = motVideosSorted(), i = vids.indexOf(rec);
    if(motVideoSelId === id) motVideoSelId = (vids[i+1] || vids[i-1] || {}).id || null;
    state.motivation.videos = state.motivation.videos.filter(v=>v.id!==id);
    save();
    renderMotivationVideos();
  }

  function toggleMotivationVideoFav(id){
    const rec = motVideoById(id);
    if(!rec) return;
    rec.fav = !rec.fav;
    save();
    renderMotivationVideos(); // re-sorts — the whole point of the star
  }

  /* One oEmbed lookup fills both the title and (for TikTok) the thumbnail. Fire-and-forget,
     modelled on resolvePinterestVideos(): the record is already saved and on screen before this
     runs, nothing depends on it, and a failure just leaves the placeholder tile and title.
     Patched back BY RECORD ID, never by index — a delete may have rewritten the list mid-flight.
     Instagram has no CORS-open oEmbed at all, so it never gets here. */
  function fetchMotVideoMeta(recId){
    const rec = motVideoById(recId);
    if(!rec) return;
    const key = motVideoKey(rec);
    if(motVideoMetaPending[key]) return;
    const wantTitle = !rec.title;
    // YouTube's thumbnail is derived, so a YouTube row with a title already has nothing to ask for.
    const wantThumb = rec.platform === 'tiktok' && !motVideoThumbCache[key];
    if(!wantTitle && !wantThumb) return;
    let endpoint = '';
    if(rec.platform === 'youtube') endpoint = 'https://www.youtube.com/oembed?format=json&url=' + encodeURIComponent('https://www.youtube.com/watch?v=' + rec.videoId);
    else if(rec.platform === 'tiktok') endpoint = 'https://www.tiktok.com/oembed?url=' + encodeURIComponent('https://www.tiktok.com/@x/video/' + rec.videoId);
    if(!endpoint) return;
    motVideoMetaPending[key] = true;
    fetch(endpoint).then(r=> r.ok ? r.json() : null).then(j=>{
      if(!j) return;
      const live = motVideoById(recId); // re-read: it may have been deleted or renamed since
      if(!live) return;
      let changed = false;
      const t = typeof j.title === 'string' ? j.title.trim() : '';
      // Only if it's STILL untitled — you may have typed one while this was in flight.
      if(t && !live.title){ live.title = t.length > 120 ? t.slice(0,120) : t; save(); changed = true; }
      const th = typeof j.thumbnail_url === 'string' ? j.thumbnail_url : '';
      // Cache only, never save() — see the note on motVideoThumbCache above.
      if(th && /^https:\/\//.test(th) && !motVideoThumbCache[key]){ motVideoThumbCache[key] = th; changed = true; }
      if(changed) renderMotivationVideos();
    }).catch(()=>{}).then(()=>{ delete motVideoMetaPending[key]; });
  }

  /* Called when the pane is shown, so rows saved before this existed (or in an earlier session,
     since thumbnails aren't persisted) fill themselves in. fetchMotVideoMeta() no-ops for anything
     that already has what it needs, so this is cheap to call repeatedly. */
  function ensureMotVideoMeta(){
    state.motivation.videos.forEach(v=> fetchMotVideoMeta(v.id));
  }

  /* ---------- panes ---------- */
  function showMotivationSubTab(which){
    motivationActiveSubtab = which === 'videos' ? 'videos' : 'slideshow';
    document.querySelectorAll('#motivationContent [data-motsub]').forEach(b=>{
      b.classList.toggle('active', b.dataset.motsub === motivationActiveSubtab);
    });
    const onSlides = motivationActiveSubtab === 'slideshow';
    el('motivationPaneSlideshow').style.display = onSlides ? '' : 'none';
    el('motivationPaneVideos').style.display = motivationActiveSubtab === 'videos' ? '' : 'none';
    if(onSlides){
      stopMotVideo();
      renderMotivation();
      return;
    }
    // Leaving the slideshow has to silence it as surely as leaving the tab does — and the menu is
    // a slideshow-pane control, so a menu left open would float over whichever pane replaced it.
    stopMotivationSlideshow();
    stopMantraSpeech();
    hideMotivationVideo();
    closeMotivationMenu();
    setMotVideoHint('');
    setMotVideoList(!motVideoLiveId);
    renderMotivationVideos();
    ensureMotVideoMeta();
  }

  /* ---------- the two sheets: options and collections ---------- */
  // Shown before renderMotivation() runs, so that render already sees the slideshow as held. Closing
  // renders again, which is what lets it move on.
  function openMotivationSheet(id){
    el(id).style.display = 'flex';
    renderMotivation();
    const card = el(id).querySelector('.motivation-menu-card');
    card.scrollTop = 0;
    card.focus({ preventScroll:true });
  }
  function closeMotivationSheet(id, animate){
    if(!motivationSheetOpen(id)) return;
    el(id).style.display = 'none';
    renderMotivation(animate);
    el(id === 'motivationMenu' ? 'motivationMenuBtn' : 'motivationActiveName').focus({ preventScroll:true });
  }
  function openMotivationMenu(){ openMotivationSheet('motivationMenu'); }
  function closeMotivationMenu(){ MOTIVATION_SHEETS.forEach(id=> closeMotivationSheet(id)); }
  el('motivationMenuBtn').addEventListener('click', openMotivationMenu);
  el('motivationMenuCloseBtn').addEventListener('click', closeMotivationMenu);
  el('motivationPickerCloseBtn').addEventListener('click', closeMotivationMenu);
  MOTIVATION_SHEETS.forEach(id=> el(id).addEventListener('click', e=>{ if(e.target === el(id)) closeMotivationMenu(); }));
  document.addEventListener('keydown', e=>{ if(e.key === 'Escape') closeMotivationMenu(); });
  // Capture phase on purpose: picking an item closes the menu *before* that item's own handler
  // runs, so the window.prompt several of them open isn't left sitting on top of an open modal.
  // data-keep-menu exempts the in-place toggles (read-aloud, collection order) — those show their
  // result *in* the menu, so closing it would hide the only feedback that the tap did anything.
  MOTIVATION_SHEETS.forEach(id=> el(id).addEventListener('click', e=>{
    const item = e.target.closest('.motivation-menu-item');
    if(item && !item.hasAttribute('data-keep-menu')) closeMotivationMenu();
  }, true));

  el('motivationPickerList').addEventListener('click', e=>{
    const row = e.target.closest('.mot-pick');
    if(!row) return;
    motivationActiveCatId = row.dataset.catId;
    closeMotivationSheet('motivationPicker', true);
  });
  el('motivationDelImgBtn').addEventListener('click', ()=>{
    const cat = activeMotivationCategory(), img = currentMotivationImage();
    if(cat && img) deleteMotivationImage(cat.id, img.id);
  });
  el('motivationKeepBtn').addEventListener('click', ()=>{
    const cat = activeMotivationCategory(), img = currentMotivationImage();
    if(cat && img) keepMotivationImage(cat.id, img.id);
  });
  el('motivationPauseBtn').addEventListener('click', ()=> setMotivationPaused(!motivationPaused));

  el('motivationOrderChips').addEventListener('click', e=>{
    const chip = e.target.closest('.motivation-order-chip');
    if(chip) setMotivationCatOrder(chip.dataset.order);
  });

  el('addMotivationCategoryBtn').addEventListener('click', addMotivationCategory);
  el('addPinterestCategoryBtn').addEventListener('click', addPinterestCategory);
  el('motivationSyncPinterestBtn').addEventListener('click', ()=>{ const cat = activeMotivationCategory(); if(cat) syncPinterestCategory(cat.id, true); });
  el('motivationPinterestUserBtn').addEventListener('click', promptPinterestUser);
  el('motivationDiscoverBtn').addEventListener('click', toggleMotivationDiscover);
  el('motivationKeywordsBtn').addEventListener('click', promptMotivationKeywords);
  el('motivationHomeFeedBtn').addEventListener('click', ()=> motivationOnIos() ? openPhoneHomeFeedScript() : promptPinterestHomeFeed());
  el('motivationActiveName').addEventListener('click', ()=> openMotivationSheet('motivationPicker'));
  el('motivationEmptyBtn').addEventListener('click', addMotivationCategory);
  el('motivationRenameCatBtn').addEventListener('click', ()=>{ const cat = activeMotivationCategory(); if(cat) promptRenameMotivationCategory(cat.id); });
  el('motivationCatPinFirstBtn').addEventListener('click', toggleMotivationCategoryPinnedFirst);
  el('motivationCatPinBtn').addEventListener('click', promptSetMotivationCategoryPin);
  el('motivationCatLockNowBtn').addEventListener('click', ()=>{
    const cat = activeMotivationCategory(); if(!cat) return;
    delete motivationUnlockedCats[cat.id];
    persistMotivationUnlocks();
    renderMotivation();
  });
  el('motivationCatUnlockBtn').addEventListener('click', promptMotivationCatUnlock);
  el('motivationDelCatBtn').addEventListener('click', ()=>{ const cat = activeMotivationCategory(); if(cat) deleteMotivationCategory(cat.id); });
  function pickMotivationUploads(){ if(!motivationUploading) el('motivationUploadInput').click(); }
  el('motivationUploadBtn').addEventListener('click', pickMotivationUploads);
  el('motivationCatEmptyBtn').addEventListener('click', ()=>{
    const cat = activeMotivationCategory(); if(!cat) return;
    if(cat.source === 'pinterest') syncPinterestCategory(cat.id, true); else pickMotivationUploads();
  });
  el('motivationUploadInput').addEventListener('change', e=>{
    const files = Array.from(e.target.files);
    const cat = activeMotivationCategory();
    e.target.value = '';
    if(cat) addMotivationImages(cat.id, files);
  });

  // Delegated, since the strip is rebuilt whenever its photos change.
  motivationThumbsEl.addEventListener('click', e=>{
    if(e.target.closest('.mot-thumb-add')){ pickMotivationUploads(); return; }
    const thumb = e.target.closest('.motivation-thumb');
    if(thumb) goToMotivationImage(Array.from(motivationThumbsEl.querySelectorAll('.motivation-thumb')).indexOf(thumb));
  });
  motivationThumbsEl.addEventListener('keydown', e=>{
    if((e.key !== 'Enter' && e.key !== ' ') || !e.target.classList.contains('motivation-thumb')) return;
    e.preventDefault(); e.target.click();
  });
  ['pointerdown','wheel','touchmove'].forEach(type=>
    motivationThumbsEl.addEventListener(type, ()=>{ motivationThumbsTouchedAt = Date.now(); }, { passive:true }));

  function tapMotivationSlide(delta){
    if(motivationSuppressClick) return;
    // A tap is the user gesture browsers want before they'll allow autoplay, so retry video from
    // here — a collection that fell back to stills on load starts playing once you interact.
    // (primeMotivationVideo() has already run for this same tap, from the document listener.)
    const wasBlocked = motivationVideoBlocked;
    motivationVideoBlocked = false;
    // When autoplay had been refused, this tap belongs to the pin you're looking at: play its clip
    // rather than skipping past it. Advancing instead means each tap only ever re-lands on another
    // unplayed still, so you can tap through a whole collection without one video starting.
    if(wasBlocked && !motivationPaused && isMotivationVideoSlide()){
      showMotivationSlide(false);
      startMotivationSlideshow();
      rerollAndSpeakMantra();
      return;
    }
    stepMotivationImage(delta);
    rerollAndSpeakMantra();
  }
  el('motivationPrevBtn').addEventListener('click', ()=> tapMotivationSlide(-1));
  el('motivationNextBtn').addEventListener('click', ()=> tapMotivationSlide(1));
  el('motivationSlideshow').addEventListener('keydown', e=>{
    if(e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    tapMotivationSlide(e.key === 'ArrowLeft' ? -1 : 1);
  });
  el('motivationVideo').addEventListener('playing', runMotivationVideoProgress);
  el('motivationVideo').addEventListener('loadedmetadata', fitMotivationStage);
  // What normally advances a video slide: the 30s ceiling in startMotivationSlideshow() is just
  // the backstop. Bound once here rather than per slide, since the element is reused.
  el('motivationVideo').addEventListener('ended', ()=>{
    const view = el('view-motivation');
    if(view && view.classList.contains('active') && !document.hidden && !motivationHeld()) nextMotivationImage();
  });
  el('mantraNextBtn').addEventListener('click', rerollAndSpeakMantra);
  el('motivationPinBtn').addEventListener('click', promptSetMotivationPin);
  el('motivationLockBtn').addEventListener('click', ()=>{ motivationUnlocked = false; persistMotivationUnlocks(); renderMotivation(); });
  el('motivationUnlockBtn').addEventListener('click', promptMotivationUnlock);

  /* ---------- video links wiring ---------- */
  document.querySelectorAll('#motivationContent [data-motsub]').forEach(b=>{
    b.addEventListener('click', ()=> showMotivationSubTab(b.dataset.motsub));
  });
  el('motVideoAddBtn').addEventListener('click', addMotivationVideo);
  el('motVideoUrl').addEventListener('keydown', e=>{ if(e.key === 'Enter'){ e.preventDefault(); addMotivationVideo(); } });
  // Typing dismisses a stale "already saved" / parse error rather than leaving it contradicting
  // the box it's sitting under. Never re-renders — see the change-vs-input note below.
  el('motVideoUrl').addEventListener('input', ()=> setMotVideoHint(''));

  // Delegated: renderMotivationVideos() rebuilds the rows, and the stage swaps poster for iframe.
  el('motVideoList').addEventListener('click', e=>{
    const row = e.target.closest('.mot-vid-row');
    if(!row) return;
    playMotVideo(row.dataset.videoId);
    setMotVideoList(false, el('motVideoListBtn').offsetWidth > 0); // focus moves only where the list is about to be hidden
  });
  el('motVideoStage').addEventListener('click', e=>{ if(e.target.closest('.mot-vid-poster')) playMotVideo(motVideoSelId); });
  el('motVideoListBtn').addEventListener('click', ()=> setMotVideoList(true, true));
  el('motVideoListCloseBtn').addEventListener('click', ()=> setMotVideoList(false, true));
  el('motVideoPrevBtn').addEventListener('click', ()=> stepMotVideo(-1));
  el('motVideoNextBtn').addEventListener('click', ()=> stepMotVideo(1));
  el('motVideoFavBtn').addEventListener('click', ()=> toggleMotivationVideoFav(motVideoSelId));
  el('motVideoDelBtn').addEventListener('click', ()=> deleteMotivationVideo(motVideoSelId));
  // 'change' (i.e. on blur / Enter), deliberately NOT 'input': these ride the shared blob, which
  // doSave() re-uploads in full, so a per-keystroke save would re-send every goal and habit in the
  // app on every letter. It fires before the click that caused the blur, so motVideoSelId is still
  // the video being edited, and only that row's text is repainted (see paintMotVideoRow()).
  [['motVideoTitle','title'], ['motVideoNote','note']].forEach(([id, key])=>{
    const field = el(id);
    field.addEventListener('change', ()=>{
      const rec = motVideoById(motVideoSelId);
      const val = field.value.trim();
      if(!rec || rec[key] === val) return;
      rec[key] = val;
      paintMotVideoRow(rec);
      save();
    });
    field.addEventListener('keydown', e=>{ if(e.key === 'Enter') field.blur(); });
  });

  // Swiping switches between categories (not images — tap either side of the photo for that). Bound to the
  // always-visible wrapper, not #motivationSlideshow itself, since that's display:none whenever
  // the active category is locked or has no images — swiping still needs to work then too.
  (function(){
    const box = el('motivationSlideArea');
    let startX = 0, startY = 0, tracking = false;
    box.addEventListener('touchstart', e => {
      if(e.touches.length !== 1) return;
      startX = e.touches[0].clientX; startY = e.touches[0].clientY; tracking = true;
    }, {passive:true});
    box.addEventListener('touchend', e => {
      if(!tracking) return;
      tracking = false;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if(Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
      motivationSuppressClick = true; setTimeout(()=> motivationSuppressClick = false, 300);
      dx < 0 ? nextMotivationCategory() : prevMotivationCategory();
    }, {passive:true});
  })();

  // Pause auto-advance while the page/tab isn't visible (backgrounded, minimized, screen off)
  // so it isn't silently cycling through images — and the images it'd be fetching — for no one
  // to see. Only resumes if the Motivation tab is still the one actually showing.
  document.addEventListener('visibilitychange', ()=>{
    if(document.hidden){ stopMotivationSlideshow(); stopMantraSpeech(); return; }
    const view = el('view-motivation');
    // showMotivationSlide() rather than only restarting the timer: stopMotivationSlideshow()
    // paused any video, and this is what presses play again. It's idempotent for a still, and
    // for a video it reuses the already-buffered src rather than re-fetching.
    if(view && view.classList.contains('active') && motivationActiveSubtab === 'slideshow'){ showMotivationSlide(false); startMotivationSlideshow(); }
  });
