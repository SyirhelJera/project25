  /* ================= USE LOG — is any of this working? =================
     How long the app is actually used each day, how often it is opened, and how long an opening takes
     to reach its first tick. README, "Staying power": perfect days are the measure that matters, and
     these three are what they get compared with.

     Time counts only while the page is visible AND something was touched in the last two minutes, so a
     tab left open overnight is worth nothing. A running Focus room counts too: that is time spent.

     IT NEVER SAVES BY ITSELF, the js/access.js rule: an unattended write would hand another open device
     an edit it did nothing to earn. The day is kept in this device's localStorage and copied into
     state.useLog by the next ordinary save(). One record per device per day, so two never overwrite
     each other. */
  const USE_KEY = 'p25-use', USE_DEV_KEY = 'p25-use-device', USE_LOG_CAP = 120, USE_IDLE_MS = 2*60*1000;
  let useTouchedAt = Date.now(), useOpenedAt = Date.now(), useCounted = false;

  function useDevice(){
    try{
      let id = localStorage.getItem(USE_DEV_KEY);
      if(!id){ id = uid(); localStorage.setItem(USE_DEV_KEY, id); }
      return id;
    }catch(e){ return 'device'; }
  }
  let useToday = null;
  function useRecord(){
    const day = localDateStr(new Date());
    if(useToday && useToday.day === day) return useToday;
    let kept = null;
    try{ kept = JSON.parse(localStorage.getItem(USE_KEY)); }catch(e){}
    useToday = kept && kept.day === day ? kept : { day, ms: 0, opens: 0 };
    return useToday;
  }
  function keepUse(){ try{ localStorage.setItem(USE_KEY, JSON.stringify(useRecord())); }catch(e){} }

  // an opening is a load, or coming back after more than ten minutes away
  function countOpen(){ useOpenedAt = Date.now(); useCounted = false; useRecord().opens++; keepUse(); }
  countOpen();
  ['pointerdown','keydown','scroll'].forEach(t=> document.addEventListener(t, ()=>{ useTouchedAt = Date.now(); }, { passive:true, capture:true }));
  let useHiddenAt = 0;
  document.addEventListener('visibilitychange', ()=>{
    if(document.visibilityState === 'hidden'){ useHiddenAt = Date.now(); keepUse(); return; }
    useTouchedAt = Date.now();
    if(useHiddenAt && Date.now() - useHiddenAt > 10*60*1000) countOpen();
  });
  setInterval(()=>{
    if(document.visibilityState !== 'visible') return;
    if(Date.now() - useTouchedAt > USE_IDLE_MS && !(typeof focusRunning === 'function' && focusRunning())) return;
    useRecord().ms += 10000; keepUse();
  }, 10000);

  // the first tick after an opening; the day keeps its quickest. Called by setItemDone().
  function noteFirstTick(){
    if(useCounted) return;
    useCounted = true;
    const s = Math.round((Date.now() - useOpenedAt)/1000), r = useRecord();
    r.first = r.first === undefined ? s : Math.min(r.first, s);
    keepUse();
  }

  // from save(): today's figures ride along with an edit you made
  function stampUseLog(){
    if(!state.useLog) state.useLog = {};
    const r = useRecord(), day = state.useLog[r.day] || (state.useLog[r.day] = {});
    day[useDevice()] = Object.assign({ ms: r.ms, opens: r.opens }, r.first === undefined ? {} : { first: r.first });
    const days = Object.keys(state.useLog).sort();
    days.slice(0, Math.max(0, days.length - USE_LOG_CAP)).forEach(k=>{ delete state.useLog[k]; });
  }
  // { min, opens, first } for one day, over every device; null with no record
  function useDay(key){
    const devices = Object.assign({}, (state.useLog||{})[key]);
    const r = useRecord();
    if(key === r.day) devices[useDevice()] = r; // fresher than the last save
    const all = Object.values(devices);
    if(!all.length) return null;
    const firsts = all.map(d=> d.first).filter(f=> f !== undefined);
    return { min: all.reduce((s,d)=> s + (d.ms||0), 0)/60000, opens: all.reduce((s,d)=> s + (d.opens||0), 0), first: firsts.length ? Math.min(...firsts) : null };
  }

  // Insights: the last seven days against the seven before, perfect days first
  function insUseCard(){
    const keys = insDayKeys(14), prev = keys.slice(0, 7), last = keys.slice(7);
    const perfect = ks => ks.filter(k=> dailyCompletionFraction(k) >= 1).length;
    const used = ks => ks.map(useDay).filter(Boolean);
    const now = used(last), before = used(prev);
    if(!now.length) return '';
    const avg = a => a.reduce((s,d)=> s + d.min, 0)/a.length;
    const firsts = now.map(d=> d.first).filter(f=> f !== null);
    const p = perfect(last), q = perfect(prev);
    return insCard({ tab:'checklists', title:'Is it working?', body:
      insRow('Perfect days, last 7', p + (before.length ? ' (' + q + ' the week before)' : ''), p > q ? 'pos' : '')
      + insRow('Active time a day', Math.round(avg(now)) + ' min' + (before.length ? ' (was ' + Math.round(avg(before)) + ')' : ''))
      + insRow('Focus, last 7', fmtFocusMin(focusMinutes(b=> last.includes(b.day))))
      + (firsts.length ? insRow('Opening to first tick', fmtPlayDuration(firsts.reduce((s,f)=> s+f, 0)/firsts.length)) : '')
    });
  }
