  /* ================= REMINDERS AND THE ICON COUNT =================
     Two notifications a day at most, each naming something specific: a morning one, and an evening one
     only while three or fewer dailies are left. README, "Reminders".

     This file only switches them on and off. The supabase/functions/push-reminders function decides
     what to send and when, because the app is closed when it matters; sw.js shows what arrives.
     Settings belong to the DEVICE (localStorage), since a subscription does. The subscription itself is
     kept in a table no browser can read, never in state: the shared row is open to anyone. */
  const REMIND_KEY = 'p25-reminders';
  let remindBusy = false, remindNote = '';
  function remindPrefs(){
    let p = null;
    try{ p = JSON.parse(localStorage.getItem(REMIND_KEY)); }catch(e){}
    return Object.assign({ on:false, morning:'08:00', evening:'20:00' }, p);
  }
  function keepRemindPrefs(p){ try{ localStorage.setItem(REMIND_KEY, JSON.stringify(p)); }catch(e){} }
  // why this device can't have them, or '' when it can
  function remindBlocked(){
    if(!appCanWrite()) return 'Reminders are for the owner of this dashboard.';
    if(usingClaudeStorage || !supa) return 'Reminders need the hosted version of the app.';
    if(!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window))
      return motivationOnIos() ? 'On an iPhone, add Project 25 to your Home Screen first, then open it from there.' : 'This browser can’t receive notifications.';
    if(Notification.permission === 'denied') return 'Notifications are blocked for this app. Allow them in your phone or browser settings, then come back.';
    return '';
  }
  async function remindCall(body){
    const { data, error } = await supa.functions.invoke('push-reminders', { body });
    if(error || !data || data.error) throw new Error((data && data.error) || 'The reminder service didn’t answer.');
    return data;
  }
  function remindKeyBytes(b64){
    const s = atob(b64.replace(/-/g,'+').replace(/_/g,'/') + '='.repeat((4 - b64.length % 4) % 4));
    return Uint8Array.from(s, c=> c.charCodeAt(0));
  }
  async function remindSubscribe(p){
    const reg = await navigator.serviceWorker.ready;
    const { publicKey } = await remindCall({ action:'key' });
    const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly:true, applicationServerKey: remindKeyBytes(publicKey) });
    await remindCall({ action:'subscribe', subscription: sub.toJSON(), tz: Intl.DateTimeFormat().resolvedOptions().timeZone, morning: p.morning, evening: p.evening });
  }
  async function remindRun(work){
    if(remindBusy) return;
    remindBusy = true; remindNote = ''; renderReminders();
    try{ await work(); }catch(e){ console.error('reminders failed', e); remindNote = 'That didn’t work. ' + (e.message || 'Try again in a minute.'); }
    remindBusy = false; renderReminders();
  }
  function renderReminders(){
    const box = el('remindBody');
    if(!box) return;
    const p = remindPrefs(), why = remindBlocked();
    const html = why ? '<div class="set-card-sub">' + why + '</div>'
      : '<div class="fitness-fields set-fields-3"><div class="fitness-field"><label for="remindMorning">Morning</label><input type="time" id="remindMorning" value="' + p.morning + '"></div>'
        + '<div class="fitness-field"><label for="remindEvening">Evening</label><input type="time" id="remindEvening" value="' + p.evening + '"></div></div>'
        + '<button type="button" class="btn btn-sm ' + (p.on ? 'btn-ghost' : 'btn-primary') + '" data-remind="' + (p.on ? 'off' : 'on') + '"' + (remindBusy ? ' disabled' : '') + '>' + (p.on ? 'Turn off on this device' : 'Turn on') + '</button>'
        + (p.on ? ' <button type="button" class="btn btn-ghost btn-sm" data-remind="test"' + (remindBusy ? ' disabled' : '') + '>Send a test</button>' : '')
        + '<div class="set-card-sub remind-note" role="status">' + escapeHtml(remindNote) + '</div>';
    if(box._html === html) return;
    box._html = html; box.innerHTML = html;
  }
  el('remindBody').addEventListener('click', e=>{
    const b = e.target.closest('[data-remind]');
    if(!b) return;
    const p = remindPrefs();
    if(b.dataset.remind === 'on') remindRun(async ()=>{
      if(await Notification.requestPermission() !== 'granted') throw new Error('Notifications weren’t allowed.'); // first: it needs the tap
      await remindSubscribe(p);
      p.on = true; keepRemindPrefs(p); syncAppBadge(); remindNote = 'On. Nothing is sent on protected days, after your bedtime goal, or once the day is done.';
    });
    else if(b.dataset.remind === 'off') remindRun(async ()=>{
      const reg = await navigator.serviceWorker.ready, sub = await reg.pushManager.getSubscription();
      if(sub){ await remindCall({ action:'unsubscribe', endpoint: sub.endpoint }); await sub.unsubscribe(); }
      p.on = false; keepRemindPrefs(p); remindNote = 'Off.';
    });
    else remindRun(async ()=>{
      const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription();
      if(!sub) throw new Error('Turn reminders off and on again.');
      await remindCall({ action:'test', endpoint: sub.endpoint }); remindNote = 'Sent. It should arrive in a few seconds.';
    });
  });
  el('remindBody').addEventListener('change', e=>{
    const key = { remindMorning:'morning', remindEvening:'evening' }[e.target.id];
    if(!key || !e.target.value) return;
    const p = remindPrefs(); p[key] = e.target.value; keepRemindPrefs(p);
    if(p.on) remindRun(async ()=>{ await remindSubscribe(p); remindNote = 'Saved.'; });
  });

  // the number on the app's icon: dailies still to do. An iPhone shows it once notifications are allowed.
  let badgeShown = -1;
  function syncAppBadge(){
    if(!navigator.setAppBadge || !loadedOk) return;
    const n = appCanWrite() ? buildDailiesQueue().length : 0;
    if(n === badgeShown) return;
    badgeShown = n;
    (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(()=>{});
  }
