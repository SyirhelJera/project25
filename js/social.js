  /* ================= SOCIAL MEDIA =================
     A tab of tools, one per sub-tab (data-socialtab, panes #socialtab-<key>). To add one: a button in
     the strip, a pane beside it, and whatever it needs on entry in showSocialSubTab().

     STORY VIEWER. Shows a public Instagram account's current stories without your account taking
     part: an Apify actor reads them, so there is no login here and no view from you. README's
     "Instagram story viewer" has the reasons. The rules:
       - Public accounts only. Never add an Instagram login or session cookie to get past that.
       - Nothing about a lookup is kept: not in `state` (the shared row is readable by anyone), not in
         localStorage. Stories live in igStories until the next search or a reload.
       - The Apify key is spendable, so it is localStorage only (the ElevenLabs ruling), and every
         lookup is gated on appCanWrite(): it is spend, not data.
       - The file is downloaded BEFORE Save can be tapped. iOS only opens the share sheet straight
         from a tap, and a download in between uses that tap up. */
  const IG_KEY = 'p25-apify-key';
  const IG_WAIT_MS = 180000;
  let igStories = [], igAt = 0, igUser = '', igRun = 0, igBusy = false, igShownUrl = '';

  function showSocialSubTab(key){
    document.querySelectorAll('#view-social .finance-subnav-btn').forEach(b=> b.classList.toggle('active', b.dataset.socialtab === key));
    document.querySelectorAll('.socialtab').forEach(p=>{ p.style.display = p.id === 'socialtab-' + key ? '' : 'none'; });
    if(key === 'stories') renderIgKey(); else pauseIgStory();
  }
  document.querySelector('#view-social .finance-subnav').addEventListener('click', e=>{
    const b = e.target.closest('[data-socialtab]');
    if(b) showSocialSubTab(b.dataset.socialtab);
  });

  /* ---------- the key ---------- */
  function igKey(){ try{ return localStorage.getItem(IG_KEY) || ''; }catch(e){ return ''; } }
  function renderIgKey(){
    const has = !!igKey();
    el('igKeyState').textContent = has ? 'Key saved on this device' : 'Needs a key';
    el('igKeyForget').style.display = has ? '' : 'none';
    if(!has) el('igSetup').open = true;
  }
  function saveIgKey(){
    const v = el('igKeyInput').value.trim();
    if(!v) return;
    try{ localStorage.setItem(IG_KEY, v); }catch(e){ igSay('This browser would not store the key.', true); return; }
    el('igKeyInput').value = '';
    el('igSetup').open = false;
    renderIgKey();
    igSay('Key saved. Type a username to start.');
  }
  el('igKeySave').addEventListener('click', saveIgKey);
  el('igKeyInput').addEventListener('keydown', e=>{ if(e.key === 'Enter') saveIgKey(); });
  el('igKeyForget').addEventListener('click', ()=>{ try{ localStorage.removeItem(IG_KEY); }catch(e){} renderIgKey(); });

  /* ---------- finding the stories ---------- */
  function igSay(text, bad){
    const m = el('igStatus');
    m.textContent = text || '';
    m.classList.toggle('is-bad', !!bad);
    m.style.display = text ? '' : 'none';
  }
  // "@name", "name", instagram.com/name or instagram.com/stories/name/123
  function igUsername(raw){
    const t = raw.trim(), link = t.match(/instagram\.com\/(?:stories\/)?([^/?#\s]+)/i);
    const name = (link ? link[1] : t).replace(/^@/, '').toLowerCase();
    return /^[a-z0-9._]{1,30}$/.test(name) ? name : '';
  }
  const IG_REASONS = {
    private: n=> '@'+n+' is private. This only works with public accounts.',
    not_found: n=> 'There is no Instagram account called @'+n+'.',
    bad_key: ()=> 'Apify didn\u2019t accept the key. Check it under Setup.',
    no_credit: ()=> 'Apify\u2019s free allowance is used up for now. Try again later, or check your Apify account.',
    busy: ()=> 'Instagram isn\u2019t answering the lookup service right now. Try again in a few minutes.'
  };
  async function igAsk(body){
    const { data, error } = await supa.functions.invoke('instagram-stories', { body });
    if(error) throw error;
    return data;
  }
  async function findIgStories(){
    if(igBusy) return;
    const name = igUsername(el('igUserInput').value);
    if(!name){ igSay('Type an Instagram username, like nasa, or paste a profile link.', true); return; }
    if(!appCanWrite()){ igSay('Lookups are switched off in this read-only session.', true); return; }
    if(!igKey()){ el('igSetup').open = true; igSay('Add your Apify key first. It takes a minute.', true); return; }
    if(!supa){ igSay('This needs the app\u2019s Supabase connection, which isn\u2019t available here.', true); return; }

    clearIgStories();
    const run = igRun, until = Date.now() + IG_WAIT_MS;
    igBusy = true; el('igFind').disabled = true;
    igSay('Looking up @'+name+'. This can take up to a minute.');
    try{
      let r = await igAsk({ action:'find', username:name, key:igKey() });
      while(r && r.pending && Date.now() < until) r = await igAsk({ action:'find', username:name, key:igKey(), runId:r.runId });
      if(run !== igRun) return;
      if(r && r.reason){ igSay((IG_REASONS[r.reason] || IG_REASONS.busy)(name), true); return; }
      if(!r || !Array.isArray(r.stories)){ igSay('The lookup took too long. Try again in a few minutes.', true); return; }
      if(!r.stories.length){ igSay('@'+name+' has no stories up right now.'); return; }
      igStories = r.stories; igUser = name; igAt = 0;
      igSay('');
      showIgStory(0);
      el('igUserInput').blur(); // puts the phone keyboard away
      el('igViewer').scrollIntoView({ block:'center' });
    }catch(e){
      console.error('story lookup failed', e);
      igSay(navigator.onLine === false ? 'You\u2019re offline.' : 'The lookup failed. Try again. If it keeps failing, check that the instagram-stories function is deployed.', true);
    }finally{
      igBusy = false; el('igFind').disabled = false;
    }
  }
  el('igFind').addEventListener('click', findIgStories);
  el('igUserInput').addEventListener('keydown', e=>{ if(e.key === 'Enter') findIgStories(); });

  /* ---------- showing one ---------- */
  function igFileType(bytes, isVideo){
    if(isVideo) return 'video/mp4';
    if(bytes[0] === 0x89 && bytes[1] === 0x50) return 'image/png';
    if(bytes[0] === 0x52 && bytes[8] === 0x57) return 'image/webp';
    return 'image/jpeg';
  }
  // Straight from Instagram's file server when it allows that, which costs Supabase nothing. Through
  // the function when it doesn't. Either way without cookies, so nothing ties the request to you.
  function igFile(s){
    if(!s.file) s.file = (async ()=>{
      let blob;
      try{
        const res = await fetch(s.url, { credentials:'omit', referrerPolicy:'no-referrer' });
        if(!res.ok) throw new Error('HTTP '+res.status);
        blob = await res.blob();
      }catch(e){
        blob = await igAsk({ action:'media', url:s.url });
      }
      if(!(blob instanceof Blob) || !blob.size) throw new Error('no file');
      const type = igFileType(new Uint8Array(await blob.slice(0, 12).arrayBuffer()), s.video);
      const day = (s.takenAt || '').slice(0, 10), n = igStories.indexOf(s) + 1;
      return new File([blob], [igUser.replace(/\./g, '_'), day, n].filter(Boolean).join('-') + '.' + type.split('/')[1].replace('jpeg', 'jpg'), { type });
    })().catch(e=>{ s.file = null; throw e; }); // forgotten, so the next look tries again
    return s.file;
  }
  function igAgo(iso){
    const m = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60000));
    if(!Number.isFinite(m)) return '';
    return m < 1 ? 'just now' : m < 60 ? m+'m ago' : Math.floor(m / 60)+'h ago';
  }
  function dropIgUrl(){ if(igShownUrl){ URL.revokeObjectURL(igShownUrl); igShownUrl = ''; } }
  function pauseIgStory(){ const v = document.querySelector('#igStage video'); if(v) v.pause(); }
  function clearIgStories(){
    igRun++; igStories = []; igAt = 0;
    pauseIgStory(); el('igStage').innerHTML = ''; dropIgUrl();
    el('igViewer').style.display = 'none';
  }
  async function showIgStory(i){
    const s = igStories[i]; if(!s) return;
    const run = igRun, stage = el('igStage');
    igAt = i;
    el('igViewer').style.display = '';
    el('igWho').textContent = '@'+igUser;
    el('igWhen').textContent = [igAgo(s.takenAt), (i+1)+' of '+igStories.length].filter(Boolean).join(' \u00b7 ');
    el('igBars').innerHTML = igStories.map((x, n)=> '<i'+(n <= i ? ' class="on"' : '')+'></i>').join('');
    el('igPrev').disabled = i === 0;
    el('igNext').disabled = i === igStories.length - 1;
    el('igSave').disabled = true;
    pauseIgStory(); stage.innerHTML = '<div class="ig-note">Loading\u2026</div>'; dropIgUrl();
    const still = ()=> run === igRun && igAt === i;
    try{
      const file = await igFile(s);
      if(!still()) return;
      igShownUrl = URL.createObjectURL(file);
      const node = document.createElement(s.video ? 'video' : 'img');
      if(s.video){ node.controls = true; node.playsInline = true; node.muted = true; node.autoplay = el('view-social').classList.contains('active'); }
      else node.alt = 'Story '+(i+1)+' from @'+igUser;
      node.src = igShownUrl;
      stage.innerHTML = ''; stage.appendChild(node);
      el('igSave').disabled = false;
      if(igStories[i+1]) igFile(igStories[i+1]).catch(()=>{}); // the next one is ready when you get there
    }catch(e){
      if(!still()) return;
      console.error('story file failed', e);
      stage.innerHTML = '<div class="ig-note">This one didn\u2019t load.<button class="btn btn-ghost" type="button" data-ig-retry>Try again</button></div>';
    }
  }
  el('igPrev').addEventListener('click', ()=> showIgStory(igAt - 1));
  el('igNext').addEventListener('click', ()=> showIgStory(igAt + 1));
  el('igStage').addEventListener('click', e=>{ if(e.target.closest('[data-ig-retry]')) showIgStory(igAt); });

  /* ---------- saving ----------
     A web page can't write to the Photos app itself. On an iPhone or iPad the share sheet can, with
     its own "Save Image" / "Save Video". Everywhere else an ordinary download is the right thing, and
     on Android the gallery picks that up. */
  const IG_APPLE_TOUCH = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  el('igSave').textContent = IG_APPLE_TOUCH ? 'Save to Photos' : 'Save';
  el('igSaveHint').style.display = IG_APPLE_TOUCH ? '' : 'none';
  el('igSave').addEventListener('click', async ()=>{
    const s = igStories[igAt]; if(!s || !s.file) return;
    const file = await s.file; // already downloaded, or the button would be off
    if(IG_APPLE_TOUCH && navigator.canShare && navigator.canShare({ files:[file] })){
      try{ await navigator.share({ files:[file] }); igSay(''); }
      catch(e){ if(e.name !== 'AbortError') igSay('The share sheet didn\u2019t open. Press and hold the picture to save it instead.', true); }
      return;
    }
    const a = document.createElement('a');
    a.href = igShownUrl; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
  });

  renderIgKey();
