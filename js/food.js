  /* ================= FOOD =================
     The Fitness tab's Food pane (#fittab-food): what you ate, one record per food, with calories
     and macros. Read README's "Food log" before changing it.

     How it fits the rest of the tab: `calorieLog` stays the ONE place a day's total lives, because
     the calendar, the log card and the Budget Check all read it. A day with foods on it has that
     total written for it by syncFoodDay(), and the typed calorie boxes elsewhere turn read-only for
     that day, so the sum and the list can never disagree.

       state.fitness.foodLog      [{id,date,meal,name,amt,unit,kcal,p,c,f}]  figures are for the
                                  whole amount, so a row reads without any maths
       state.fitness.foodPresets  [{id,name,unit,kcal,p,c,f}]  copied into the log when used, never
                                  linked, so editing a preset can't rewrite what you ate last week
       state.fitness.usdaKey      optional; free and worthless to anyone else, so it can sit in state

     p / c / f are grams of protein, carbs and fat, and null means "not known", never 0. */
  const FOOD_MEALS = [
    {key:'breakfast', label:'Breakfast'},
    {key:'lunch',     label:'Lunch'},
    {key:'dinner',    label:'Dinner'},
    {key:'snack',     label:'Snacks'}
  ];
  /* Itemised foods ride the shared blob, which is re-uploaded whole on every save from every tab, so
     they are kept for this many days. The day's total and its macros stay in calorieLog for good. */
  const FOOD_KEEP_DAYS = 120;
  const FOOD_MACROS = ['p','c','f'];

  // view state, none of it persisted
  let foodDay = '';            // '' is today, the fitLogDay rule: never store today's own date
  let foodMealPick = '';       // '' follows the clock
  let foodUndo = null;         // {msg, date, entries, row, after}: the day before the last change, and after it
  let foodDraft = null;        // what the dialog is editing

  function foodLog(){ return state.fitness.foodLog || (state.fitness.foodLog = []); }
  function foodPresets(){ return state.fitness.foodPresets || (state.fitness.foodPresets = []); }
  function foodsOn(ds){ return foodLog().filter(e=>e.date === ds); }
  function foodDate(){ return foodDay || localDateStr(new Date()); }
  function foodMeal(){
    if(foodMealPick) return foodMealPick;
    const h = new Date().getHours();
    return h >= 4 && h < 11 ? 'breakfast' : h >= 11 && h < 15 ? 'lunch' : h >= 17 && h < 22 ? 'dinner' : 'snack';
  }
  function foodMealLabel(key){ const m = FOOD_MEALS.find(x=>x.key === key); return m ? m.label : 'Earlier total'; }
  const foodKc = v => Math.round(v).toLocaleString();
  const foodG = v => String(Math.round(v * 10) / 10);
  // "2 × 1 cup (158 g)", but "150 g" when the unit is itself a measure
  function foodAmount(amt, unit){
    if(unit === 'g' || unit === 'ml') return foodG(amt) + ' ' + unit;
    if(amt === 1 || !amt) return unit || '';
    return Math.round(amt * 100) / 100 + ' × ' + (unit || 'serving');
  }
  function foodSum(list){
    const t = {kcal:0, p:null, c:null, f:null, missing:0};
    list.forEach(e=>{
      t.kcal += e.kcal || 0;
      FOOD_MACROS.forEach(k=>{ if(e[k] != null) t[k] = (t[k] || 0) + e[k]; });
      if(e.kcal > 0 && FOOD_MACROS.some(k=>e[k] == null)) t.missing++;
    });
    return t;
  }

  /* ---- writing ---- */
  // the day's total, written where everything else in the tab reads it
  function syncFoodDay(ds){
    const list = foodsOn(ds), log = calorieLog(), at = log.findIndex(e=>e.date === ds);
    if(!list.length){ if(at >= 0) log.splice(at, 1); return; }
    const row = mergeFoodRow(ds, list);      // js/merge.js, which needs the same sum for two devices
    if(at >= 0) log[at] = row; else log.push(row);
  }
  /* Every change goes through here: it remembers the day for Undo, runs the change, then rewrites
     the total. A day that already had a typed total keeps it, as a row of its own under "Earlier
     total". Replacing 2,000 typed calories with the 440 of the first food logged would lose them. */
  function changeFoodDay(ds, msg, change){
    rollDayOver();
    const row = calorieLog().find(e=>e.date === ds);
    foodUndo = {msg, date:ds, entries:foodsOn(ds).map(e=>({...e})), row: row ? {...row} : null};
    if(row && row.kcal > 0 && !foodsOn(ds).length){
      foodLog().push({id:'total-' + ds, date:ds, meal:'', name:'Logged as a total', amt:1, unit:'', kcal:row.kcal,
        p:row.p ?? null, c:row.c ?? null, f:row.f ?? null});
    }
    change();
    syncFoodDay(ds);
    foodUndo.after = JSON.stringify(foodsOn(ds));
    const oldest = shiftDateStr(localDateStr(new Date()), -FOOD_KEEP_DAYS);
    state.fitness.foodLog = foodLog().filter(e=>e.date >= oldest || e.date === ds);
    commitFood();
  }
  function commitFood(){
    weightCalEditorFor = null;       // the same day may be open in the calendar editor
    save(); renderFitness();
  }
  // Undo puts the whole day back, so it is only on offer while the day is as this device left it:
  // another device may have added a food since (js/live.js), and that one isn't ours to remove.
  function foodUndoFor(ds){
    return foodUndo && foodUndo.date === ds && foodUndo.after === JSON.stringify(foodsOn(ds)) ? foodUndo : null;
  }
  function undoFood(){
    const u = foodUndo && foodUndoFor(foodUndo.date); if(!u) return;
    foodUndo = null;
    state.fitness.foodLog = foodLog().filter(e=>e.date !== u.date).concat(u.entries);
    state.fitness.calorieLog = calorieLog().filter(e=>e.date !== u.date);
    if(u.row) calorieLog().push(u.row);
    commitFood();
  }
  function addFood(rec, meal){
    const ds = foodDate(), m = meal || foodMeal();
    changeFoodDay(ds, 'Added ' + rec.name + ' to ' + foodMealLabel(m).toLowerCase(), ()=>{
      foodLog().push({id:uid(), date:ds, meal:m, name:rec.name, amt:rec.amt || 1, unit:rec.unit || '',
        kcal:Math.round(rec.kcal), p:rec.p ?? null, c:rec.c ?? null, f:rec.f ?? null});
    });
  }
  function savePreset(rec, id){
    // the same name twice is an update, or ticking the box every morning would fill the list
    const same = foodPresets().find(p=> id ? p.id === id : p.name.toLowerCase() === rec.name.toLowerCase());
    const data = {name:rec.name, unit:rec.unit || '', kcal:Math.round(rec.kcal), p:rec.p ?? null, c:rec.c ?? null, f:rec.f ?? null};
    if(same) Object.assign(same, data);
    else foodPresets().push({id:uid(), ...data});
  }

  /* ---- food databases -------------------------------------------------------------------------
     Three, asked together, because each knows what the others don't:
       USDA FoodData Central   everyday foods and home cooking, with household portions
       MenuStat (NYC Health)   the biggest US restaurant chains, item by item. Last published 2018.
       Open Food Facts         packaged products and barcodes. Crowd-sourced, so figures can be wrong.
     All three send permissive CORS, so the page calls them itself: no helper, no Edge Function.
     Their hosts must stay in sw.js's LIVE_DATA_HOSTS.

     It searches on Enter, never per keystroke: USDA's shared DEMO_KEY allows about ten requests an
     hour. Every source returns the same shape:
       {name, brand, note, portions:[{unit, amt, kcal, p, c, f}]}   figures are for ONE unit;
                                                                     amt is the amount to start at */
  const FOOD_SOURCES = [
    {key:'usda', label:'Everyday foods',      from:'USDA'},
    {key:'menu', label:'Restaurants',         from:'MenuStat, US menus 2017–18'},
    {key:'off',  label:'Packaged products',   from:'Open Food Facts'}
  ];
  const FOOD_SHOWN = 6;
  let foodSearch = null;       // {q, groups:{key:{state:'loading'|'ok'|'error', items, err, all}}}
  const foodSearchCache = {};  // per source and query, for this page load

  const foodWords = q => (q.toLowerCase().match(/[a-z0-9%]+/g) || []);
  // whole words, give or take a plural: "egg" finds "Eggs" but not "Eggplant"
  function foodHits(words, text){
    const have = foodWords(text).map(w=>w.replace(/e?s$/, ''));
    return words.filter(w=> have.includes(w.replace(/e?s$/, ''))).length;
  }
  function foodNum(v){ const n = parseFloat(v); return isFinite(n) && n >= 0 ? n : null; }
  function foodScale(per100, grams){
    const o = {};
    ['kcal'].concat(FOOD_MACROS).forEach(k=>{ o[k] = per100[k] == null ? null : per100[k] * grams / 100; });
    return o;
  }
  async function foodFetch(url, opts){
    const ctl = new AbortController(), timer = setTimeout(()=>ctl.abort(), 15000);
    try {
      const res = await fetch(url, {...opts, signal:ctl.signal});
      if(!res.ok){ const e = new Error('HTTP ' + res.status); e.status = res.status; throw e; }
      return await res.json();
    } finally { clearTimeout(timer); }
  }

  async function searchUsda(q){
    const key = (state.fitness.usdaKey || '').trim() || 'DEMO_KEY';
    const data = await foodFetch('https://api.nal.usda.gov/fdc/v1/foods/search?api_key=' + encodeURIComponent(key), {
      method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({query:q, pageSize:25, dataType:['Foundation','SR Legacy','Survey (FNDDS)']})
    });
    const words = foodWords(q), seen = {};
    return (data.foods || []).map(x=>{
      const n = {};
      (x.foodNutrients || []).forEach(i=>{ n[i.nutrientId] = i.value; });
      // 1008 is energy; Foundation foods carry it under the two Atwater ids instead
      const per = {kcal:foodNum(n[1008] ?? n[2048] ?? n[2047]), p:foodNum(n[1003]), c:foodNum(n[1005]), f:foodNum(n[1004])};
      const portions = (x.foodMeasures || []).filter(m=> m.gramWeight > 0 && m.disseminationText && !/not specified/i.test(m.disseminationText))
        .sort((a,b)=> (a.rank || 0) - (b.rank || 0))
        .map(m=>({unit:m.disseminationText + ' (' + Math.round(m.gramWeight) + ' g)', amt:1, ...foodScale(per, m.gramWeight)}));
      portions.push({unit:'g', amt:100, ...foodScale(per, 1)});
      return {name:x.description, brand:'', note:'USDA', portions, kcal:per.kcal, hits:foodHits(words, x.description)};
    }).filter(x=>{
      const k = x.name.toLowerCase();
      // USDA matches ANY word, so "starbucks mocha" comes back full of unrelated foods
      if(x.kcal == null || x.hits < words.length * .6 || seen[k]) return false;
      return seen[k] = true;
    }).sort((a,b)=> b.hits - a.hits);
  }

  /* "no whipped cream" has to be taken out of the query rather than searched for: MenuStat needs
     every word to match, and it writes that drink as the one WITHOUT "& Whipped Cream" in its name.
     So the phrase becomes a filter on the results instead. */
  function foodWithout(q){
    const not = [];
    const rest = q.replace(/(?:\bno|\bwithout|\bw\/o)\s+(whipped cream|whip\w*|[a-z]+)/gi, (m, what)=>{
      not.push(/^whip/i.test(what) ? 'whip' : what.toLowerCase()); return ' ';
    });
    return {rest, not};
  }
  async function searchMenu(q){
    const {rest, not} = foodWithout(q);
    const words = foodWords(rest).filter(w=> !/^(with|and|the|a|an|of|from|in|at)$/.test(w));
    if(!words.length) return [];
    const params = new URLSearchParams({
      $q: words.join(' '), $where:'calories IS NOT NULL', $limit:'100', $order:'year DESC',
      $select:'year,restaurant,item_name,serving_size,serving_size_unit,serving_size_household,calories,protein,carbohydrates,total_fat'
    });
    const rows = await foodFetch('https://data.cityofnewyork.us/resource/qgc5-ecnb.json?' + params);
    const seen = {};
    return rows.filter(r=>{
      const name = (r.item_name || '').toLowerCase(), k = r.restaurant + '|' + name;
      // newest year first, so the older copy of the same item is the one dropped
      if(seen[k] || not.some(w=> name.includes(w) && !name.includes('no ' + w))) return false;
      return seen[k] = true;
    }).map(r=>({
      name:r.item_name, brand:r.restaurant, note:'MenuStat ' + r.year,
      portions:[{unit: r.serving_size ? r.serving_size + ' ' + (r.serving_size_unit || '') : (r.serving_size_household || '1 serving'), amt:1,
        kcal:foodNum(r.calories), p:foodNum(r.protein), c:foodNum(r.carbohydrates), f:foodNum(r.total_fat)}],
      hits:foodHits(words, r.item_name)
    })).sort((a,b)=> b.hits - a.hits || a.name.length - b.name.length);
  }

  async function searchOff(q){
    const code = q.replace(/[\s-]/g, ''), fields = 'code,product_name,brands,nutriments,serving_size,serving_quantity,quantity';
    let list;
    if(foodIsCode(q)){
      try {
        const d = await foodFetch('https://world.openfoodfacts.org/api/v2/product/' + code + '.json?fields=' + fields);
        list = d.product ? [d.product] : [];
      } catch(e){ if(e.status !== 404) throw e; list = []; }
    } else {
      // the older /cgi/search.pl answers 503 most of the time; this one is their current service
      const d = await foodFetch('https://search.openfoodfacts.org/search?' + new URLSearchParams({q, page_size:'24', fields}));
      list = d.hits || [];
    }
    const seen = {};
    return list.map(x=>{
      const n = x.nutriments || {};
      const kj = foodNum(n['energy-kj_100g']);
      const per = {kcal:foodNum(n['energy-kcal_100g']) ?? (kj == null ? null : kj / 4.184),
        p:foodNum(n.proteins_100g), c:foodNum(n.carbohydrates_100g), f:foodNum(n.fat_100g)};
      const size = String(x.serving_size || ''), grams = foodNum(x.serving_quantity);
      const unit = /\d\s*(ml|cl|l)\b/i.test(size || String(x.quantity || '')) ? 'ml' : 'g';
      const portions = [];
      if(grams > 0) portions.push({unit: /[a-z]{3}/i.test(size) ? size : '1 serving (' + foodG(grams) + ' ' + unit + ')', amt:1, ...foodScale(per, grams)});
      portions.push({unit, amt:100, ...foodScale(per, 1)});
      const brand = [].concat(x.brands || [])[0] || '';
      return {name:x.product_name || '', brand:String(brand).split(',')[0].replace(/^[a-z]{2}:/, '').replace(/-/g, ' '),
        note:'Open Food Facts', portions, kcal:per.kcal};
    }).filter(x=>{
      const k = (x.brand + '|' + x.name).toLowerCase() + '|' + Math.round(x.kcal);   // one product, several barcodes
      if(!x.name || x.kcal == null || seen[k]) return false;
      return seen[k] = true;
    });
  }

  const foodIsCode = q => /^\d{8,14}$/.test(q.replace(/[\s-]/g, ''));
  const FOOD_FINDERS = {usda:searchUsda, menu:searchMenu, off:searchOff};
  function runFoodSearch(q){
    const isCode = foodIsCode(q), run = foodSearch = {q, groups:{}};
    FOOD_SOURCES.filter(s=> !isCode || s.key === 'off').forEach(s=>{
      const ck = s.key + '|' + q.toLowerCase(), g = run.groups[s.key] = {state:'loading', items:[]};
      if(foodSearchCache[ck]){ g.state = 'ok'; g.items = foodSearchCache[ck]; return; }
      FOOD_FINDERS[s.key](q).then(items=>{ g.state = 'ok'; g.items = foodSearchCache[ck] = items; },
        e=>{ g.state = 'error'; g.err = e; console.warn('food search', s.key, e); })
        .then(()=>{ if(foodSearch === run) renderFoodPicks(); });    // a newer search owns the list
    });
    renderFoodPicks();
  }

  /* ---- rendering ---- */
  const FOOD_ICON = {
    plus:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M5 12h14M12 5v14"/></svg>',
    edit:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4z"/></svg>',
    x:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>'
  };
  // escapeHtml() leaves double quotes alone, and food names have them (12" pizza)
  function foodAttr(s){ return escapeHtml(s).replace(/"/g, '&quot;'); }
  function foodMacroText(e){
    return [['p','P'],['c','C'],['f','F']].filter(([k])=> e[k] != null).map(([k,l])=> l + '\u00a0' + Math.round(e[k])).join(' · ');
  }

  function renderFood(){
    if(!el('foodSummary')) return;
    const ds = foodDate(), today = localDateStr(new Date()), name = fitLogDayName(ds);
    el('foodDayLbl').textContent = name.charAt(0).toUpperCase() + name.slice(1);
    el('foodNext').disabled = ds >= today;
    el('foodToday').style.display = ds === today ? 'none' : '';

    renderFoodSummary(ds);
    const meal = foodMeal();
    el('foodMeal').querySelectorAll('button').forEach(b=>{
      const on = b.dataset.meal === meal;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', String(on));
    });
    renderFoodStatus();
    renderFoodPicks();
    renderFoodList(ds);
    if(document.activeElement !== el('foodUsdaKey')) el('foodUsdaKey').value = state.fitness.usdaKey || '';
  }

  function renderFoodSummary(ds){
    const list = foodsOn(ds), row = calorieLog().find(e=>e.date === ds);
    const t = list.length ? foodSum(list) : {kcal:row ? row.kcal : 0, p:row?.p ?? null, c:row?.c ?? null, f:row?.f ?? null, missing:0};
    const target = fitnessCalorieTarget();
    let budget;
    if(target == null){
      budget = '<button type="button" class="fit-log-more" data-food-budget>Set up a daily budget</button>';
    } else {
      const left = Math.round(target) - Math.round(t.kcal), over = left < 0;
      // going over is only a miss when the plan is not to gain
      const bad = over && fitnessPaceWeekly() <= 0;
      budget = '<div class="food-left"><b>' + foodKc(Math.abs(left)) + '</b> ' + (over ? 'over' : 'left') + ' of ' + foodKc(target) + '</div>'
        + '<div class="food-bar' + (bad ? ' is-over' : '') + '"><i style="width:' + Math.min(100, Math.max(0, t.kcal / target * 100)).toFixed(1) + '%"></i></div>';
    }
    const energy = {p:(t.p || 0) * 4, c:(t.c || 0) * 4, f:(t.f || 0) * 9}, all = energy.p + energy.c + energy.f;
    const macros = [['p','Protein'],['c','Carbs'],['f','Fat']].map(([k,label])=>
      '<div class="food-macro"><dt>' + label + '</dt><dd>' + (t[k] == null ? '–' : Math.round(t[k]) + '<small> g</small>') + '</dd>'
      + '<span>' + (all && t[k] != null ? Math.round(energy[k] / all * 100) + '% of calories' : '&nbsp;') + '</span></div>').join('');
    let note = '';
    if(!list.length && row) note = 'This day has a total but no foods. Anything you add goes on top of it.';
    else if(t.missing) note = t.missing + (t.missing === 1 ? ' food has' : ' foods have') + ' no macros, so the real figures are higher.';
    el('foodSummary').innerHTML = '<div class="food-total"><span class="fit-hero-val">' + foodKc(t.kcal) + '</span><span class="fit-hero-unit">kcal</span></div>'
      + budget + '<dl class="food-macros">' + macros + '</dl>' + (note ? '<p class="food-note">' + note + '</p>' : '');
  }

  function renderFoodStatus(){
    const box = el('foodStatus'), u = foodUndoFor(foodDate());
    const html = u ? '<span>' + escapeHtml(u.msg) + '</span><button type="button" data-food-undo>Undo</button>' : '';
    // a live region announces on change, so it is only written when there is something new
    if(box._undo !== u){ box._undo = u; box.innerHTML = html; }
  }

  // one-tap rows: the whole row adds the food
  function foodPickRow(e, attr, editable){
    const sub = [foodAmount(e.amt || 1, e.unit), foodMacroText(e)].filter(Boolean).join(' · ');
    return '<li class="food-pick"><button type="button" class="food-pick-main" ' + attr + ' aria-label="' + foodAttr('Add ' + e.name + ', ' + foodKc(e.kcal) + ' kcal') + '">'
      + '<span class="food-pick-ic">' + FOOD_ICON.plus + '</span>'
      + '<span class="food-pick-tx"><b>' + escapeHtml(e.name) + '</b>' + (sub ? '<small>' + escapeHtml(sub) + '</small>' : '') + '</span>'
      + '<span class="food-pick-kc">' + foodKc(e.kcal) + '</span></button>'
      + (editable ? '<button type="button" class="food-ic-btn" data-food-preset-edit="' + foodAttr(e.id) + '" aria-label="' + foodAttr('Edit preset ' + e.name) + '">' + FOOD_ICON.edit + '</button>' : '')
      + '</li>';
  }
  // foods logged before, newest first and one per name: typing half a name finds yesterday's again
  function foodRecents(words){
    const seen = {};
    foodPresets().forEach(p=> seen[p.name.toLowerCase()] = true);
    return foodLog().slice().reverse().sort((a,b)=> b.date.localeCompare(a.date)).filter(e=>{
      const k = e.name.toLowerCase();
      if(!e.meal || seen[k] || !words.every(w=>k.includes(w))) return false;
      return seen[k] = true;
    }).slice(0, 5);
  }

  function renderFoodPicks(){
    const typed = el('foodSearch').value.trim(), words = typed.toLowerCase().split(/\s+/).filter(Boolean);
    if(foodSearch && foodSearch.q !== typed) foodSearch = null;     // results for something else
    let html = '';
    const presets = foodPresets().filter(p=> words.every(w=> (p.name + ' ' + p.unit).toLowerCase().includes(w)));
    if(presets.length || !typed){
      html += '<div class="food-grp-head"><h3>Presets</h3><button type="button" class="fit-log-more" data-food-new="preset">New preset</button></div>'
        + (presets.length ? '<ul class="food-picks">' + presets.map(p=> foodPickRow(p, 'data-food-preset="' + foodAttr(p.id) + '"', true)).join('') + '</ul>'
          : '<p class="food-note">Save the things you have often, and logging them takes one tap.</p>');
    }
    const recents = typed ? foodRecents(words) : [];
    if(recents.length) html += '<div class="food-grp-head"><h3>Logged before</h3></div><ul class="food-picks">'
      + recents.map(e=> foodPickRow(e, 'data-food-again="' + foodAttr(e.id) + '"')).join('') + '</ul>';

    if(foodSearch){
      const groups = FOOD_SOURCES.filter(s=> foodSearch.groups[s.key]).map(s=>({s, g:foodSearch.groups[s.key]}));
      // name a restaurant and its own menu comes first
      const menu = groups.findIndex(x=> x.s.key === 'menu' && x.g.items.length && foodHits(foodWords(typed), x.g.items[0].brand.replace(/'/g, '')));
      if(menu > 0) groups.unshift(groups.splice(menu, 1)[0]);
      const waiting = groups.filter(x=> x.g.state === 'loading');
      groups.forEach(({s, g})=>{
        if(g.state === 'error') html += '<p class="food-note is-err">' + foodErrorText(s, g.err) + '</p>';
        if(!g.items.length) return;
        const items = g.all ? g.items : g.items.slice(0, FOOD_SHOWN);
        html += '<div class="food-grp-head"><h3>' + s.label + '</h3><span>' + s.from + '</span></div><ul class="food-picks">'
          + items.map((x,i)=> foodResultRow(x, s.key + ':' + i)).join('') + '</ul>'
          + (items.length < g.items.length ? '<button type="button" class="fit-log-more" data-food-more="' + s.key + '">Show ' + (g.items.length - items.length) + ' more</button>' : '');
      });
      if(waiting.length) html += '<p class="food-note" role="status">Searching ' + waiting.map(x=>x.s.from.split(',')[0]).join(' and ') + '…</p>';
      else if(!groups.some(x=> x.g.items.length)) html += '<p class="food-note" role="status">'
        + (groups.some(x=> x.g.state === 'error') ? 'Nothing came back.' : 'No match for “' + escapeHtml(typed) + '”.')
        + ' Try fewer words, or add it by hand.</p>';
    }
    if(typed && !foodIsCode(typed)) html += '<button type="button" class="btn btn-ghost btn-sm food-hand" data-food-new="hand">Add “' + escapeHtml(typed) + '” by hand</button>';
    else html += '<button type="button" class="fit-log-more food-hand" data-food-new="hand">Add a food by hand</button>';
    el('foodPicks').innerHTML = html;
  }
  function foodResultRow(x, ref){
    const p = x.portions[0], sub = [x.brand, foodAmount(p.amt, p.unit)].filter(Boolean).join(' · ');
    return '<li class="food-pick"><button type="button" class="food-pick-main" data-food-result="' + ref + '">'
      + '<span class="food-pick-tx"><b>' + escapeHtml(x.name) + '</b><small>' + escapeHtml(sub) + '</small></span>'
      + '<span class="food-pick-kc">' + foodKc(p.kcal * p.amt) + '</span></button></li>';
  }
  function foodErrorText(s, e){
    const from = s.from.split(',')[0];
    if(s.key === 'usda' && e.status === 429) return 'The shared USDA limit is used up for this hour. <button type="button" class="fit-log-more" data-food-key>Use a free key of your own</button>';
    if(s.key === 'usda' && e.status === 403) return 'USDA didn’t accept that key. <button type="button" class="fit-log-more" data-food-key>Check it</button>';
    return navigator.onLine === false ? 'You’re offline, so ' + from + ' can’t be searched.' : from + ' didn’t answer. Search again to retry.';
  }

  function renderFoodList(ds){
    const list = foodsOn(ds);
    const html = [''].concat(FOOD_MEALS.map(m=>m.key)).map(key=>{
      const rows = list.filter(e=> (e.meal || '') === key);
      if(!rows.length) return '';
      return '<section class="food-meal"><div class="food-grp-head"><h3>' + foodMealLabel(key) + '</h3><span>' + foodKc(foodSum(rows).kcal) + ' kcal</span></div><ul class="food-picks">'
        + rows.map(e=>{
            const sub = [foodAmount(e.amt, e.unit), foodMacroText(e)].filter(Boolean).join(' · ');
            return '<li class="food-pick"><button type="button" class="food-pick-main" data-food-entry="' + foodAttr(e.id) + '">'
              + '<span class="food-pick-tx"><b>' + escapeHtml(e.name) + '</b>' + (sub ? '<small>' + escapeHtml(sub) + '</small>' : '') + '</span>'
              + '<span class="food-pick-kc">' + foodKc(e.kcal) + '</span></button>'
              + '<button type="button" class="food-ic-btn" data-food-del="' + foodAttr(e.id) + '" aria-label="' + foodAttr('Remove ' + e.name) + '">' + FOOD_ICON.x + '</button></li>';
          }).join('') + '</ul></section>';
    }).join('');
    el('foodList').innerHTML = html || '<p class="food-note">Nothing logged ' + (ds === localDateStr(new Date()) ? 'yet today' : 'on this day') + '.</p>';
  }

  /* ---- the dialog -----------------------------------------------------------------------------
     One form for four jobs: a search result, a food typed by hand, an entry already in the log, and
     a preset. `per` holds the figures for ONE unit and is the only truth: the boxes show per × amount,
     and typing in a box writes back to `per`. So correcting a figure and then changing the amount
     scales the corrected one. It is a native <dialog> at body level: focus trap and Escape for free. */
  const FOOD_BOXES = {kcal:'foodFKcal', p:'foodFP', c:'foodFC', f:'foodFF'};
  function openFoodDialog(d){
    foodDraft = d;
    d.amt = d.amt || 1;
    d.per = d.per || {kcal:null, p:null, c:null, f:null};
    const isPreset = d.mode === 'preset';
    el('foodDlgTitle').textContent = isPreset ? (d.id ? 'Edit preset' : 'New preset') : d.mode === 'entry' ? 'Edit food' : 'Add food';
    el('foodFName').value = d.name || '';
    // a database food offers its own portions; anything else just names its serving
    const pick = !!(d.portions && d.portions.length > 1);
    el('foodFUnit').style.display = pick ? 'none' : '';
    el('foodFPortion').style.display = pick ? '' : 'none';
    el('foodFUnitLbl').htmlFor = pick ? 'foodFPortion' : 'foodFUnit';
    if(pick) el('foodFPortion').innerHTML = d.portions.map((p,i)=> '<option value="' + i + '">' + escapeHtml(p.unit === 'g' ? 'grams' : p.unit) + '</option>').join('');
    el('foodFUnit').value = d.unit || '';
    el('foodFAmtWrap').style.display = isPreset ? 'none' : '';
    el('foodFMealWrap').style.display = isPreset ? 'none' : '';
    // a total carried over from before foods were logged belongs to no meal, and can stay that way
    el('foodFMeal').innerHTML = (d.meal === '' ? [{key:'', label:foodMealLabel('')}] : []).concat(FOOD_MEALS)
      .map(m=> '<option value="' + m.key + '">' + m.label + '</option>').join('');
    el('foodFMeal').value = d.meal == null ? foodMeal() : d.meal;
    el('foodFKeepWrap').style.display = isPreset ? 'none' : '';
    el('foodFKeep').checked = false;
    el('foodFDel').style.display = d.id ? '' : 'none';
    el('foodFDel').textContent = isPreset ? 'Delete preset' : 'Remove';
    el('foodFAmt').value = Math.round(d.amt * 100) / 100;
    fillFoodBoxes(); syncFoodDialog();
    el('foodDialog').showModal();
    // a blank name is the thing to type; otherwise the amount is, but never raise a phone's keypad
    if(!d.name) el('foodFName').focus();
    else if(finePointer() && !isPreset){ el('foodFAmt').focus(); el('foodFAmt').select(); }
    else el('foodDlgTitle').focus();
  }
  function fillFoodBoxes(except){
    Object.keys(FOOD_BOXES).forEach(k=>{
      if(k === except) return;
      const v = foodDraft.per[k];
      el(FOOD_BOXES[k]).value = v == null ? '' : k === 'kcal' ? Math.round(v * foodDraft.amt) : foodG(v * foodDraft.amt);
    });
  }
  function foodDraftRecord(){
    const d = foodDraft, rec = {name:el('foodFName').value.trim(), amt:d.amt, unit:d.portions && d.portions.length > 1 ? d.unit : el('foodFUnit').value.trim()};
    ['kcal'].concat(FOOD_MACROS).forEach(k=>{ rec[k] = d.per[k] == null ? null : Math.round(d.per[k] * d.amt * 10) / 10; });
    return rec;
  }
  function syncFoodDialog(){
    const d = foodDraft, rec = foodDraftRecord();
    const bad = Object.values(FOOD_BOXES).concat('foodFAmt').some(id=>{
      const v = el(id).value.trim();
      return v !== '' && isNaN(parseLogNumber(v));
    });
    const ok = !!rec.name && rec.kcal != null && rec.amt > 0 && !bad;
    const btn = el('foodFSave');
    btn.textContent = d.mode === 'preset' ? 'Save preset' : d.mode === 'entry' ? 'Save changes' : ok ? 'Add ' + foodKc(rec.kcal) + ' kcal' : 'Add';
    btn.setAttribute('aria-disabled', String(!ok));
    /* 4 / 4 / 9 kcal per gram. Crowd-sourced labels do go wrong, usually by a factor, so a big gap is
       worth saying out loud. Never a block: fibre, alcohol and sweeteners all make it differ honestly. */
    let note = d.note ? 'From ' + d.note + '.' : '';
    if(rec.kcal != null && FOOD_MACROS.every(k=>rec[k] != null)){
      const sum = rec.p * 4 + rec.c * 4 + rec.f * 9;
      if(Math.abs(sum - rec.kcal) > Math.max(40, rec.kcal * .25)) note += ' These macros add up to about ' + foodKc(sum) + ' kcal, so check the label.';
    }
    el('foodFNote').textContent = note.trim();
    return ok ? rec : null;
  }
  function closeFoodDialog(){ foodDraft = null; if(el('foodDialog').open) el('foodDialog').close(); }

  el('foodFName').addEventListener('input', syncFoodDialog);
  el('foodFUnit').addEventListener('input', syncFoodDialog);
  el('foodFPortion').addEventListener('change', ()=>{
    const p = foodDraft.portions[Number(el('foodFPortion').value)];
    foodDraft.per = {kcal:p.kcal, p:p.p, c:p.c, f:p.f}; foodDraft.unit = p.unit; foodDraft.amt = p.amt;
    el('foodFAmt').value = p.amt;
    fillFoodBoxes(); syncFoodDialog();
  });
  function setFoodAmt(v){ foodDraft.amt = v; fillFoodBoxes(); syncFoodDialog(); }
  el('foodFAmt').addEventListener('input', ()=>{
    const v = parseLogNumber(el('foodFAmt').value);
    if(v > 0) setFoodAmt(v); else syncFoodDialog();
  });
  [['foodFMinus',-1],['foodFPlus',1]].forEach(([id,dir])=> el(id).addEventListener('click', ()=>{
    // half a serving at a time, ten grams at a time
    const step = foodDraft.unit === 'g' || foodDraft.unit === 'ml' ? 10 : .5;
    const v = Math.max(step, Math.round((foodDraft.amt + dir * step) * 100) / 100);
    el('foodFAmt').value = v; setFoodAmt(v);
  }));
  Object.keys(FOOD_BOXES).forEach(k=> el(FOOD_BOXES[k]).addEventListener('input', ()=>{
    const v = parseLogNumber(el(FOOD_BOXES[k]).value);
    foodDraft.per[k] = isNaN(v) ? null : v / foodDraft.amt;
    syncFoodDialog();
  }));
  el('foodForm').addEventListener('submit', e=>{
    e.preventDefault();
    if(!foodDraft) return;
    const d = foodDraft, rec = syncFoodDialog();
    if(!rec){ el(!el('foodFName').value.trim() ? 'foodFName' : 'foodFKcal').focus(); return; }
    if(parseLogNumber(el('foodFAmt').value) !== d.amt && d.mode !== 'preset'){ el('foodFAmt').focus(); return; }
    // a preset is one tap for the whole amount, so "2 × 1 cup" becomes its serving
    if(d.mode !== 'preset' && el('foodFKeep').checked) savePreset({...rec, unit:foodAmount(rec.amt, rec.unit)});
    if(d.mode === 'preset'){ savePreset(rec, d.id); foodUndo = null; closeFoodDialog(); commitFood(); return; }
    const meal = el('foodFMeal').value;
    closeFoodDialog();
    if(d.mode === 'entry'){
      const cur = foodLog().find(x=>x.id === d.id); if(!cur) return;
      changeFoodDay(cur.date, 'Changed ' + rec.name, ()=> Object.assign(cur, rec, {kcal:Math.round(rec.kcal), meal}));
      return;
    }
    addFood(rec, meal);
    if(el('foodSearch').value){ el('foodSearch').value = ''; renderFoodPicks(); }
  });
  el('foodFDel').addEventListener('click', ()=>{
    const d = foodDraft; closeFoodDialog();
    if(d.mode === 'preset'){ state.fitness.foodPresets = foodPresets().filter(p=>p.id !== d.id); commitFood(); }
    else removeFood(d.id);
  });
  el('foodFCancel').addEventListener('click', closeFoodDialog);
  el('foodDialog').addEventListener('close', ()=>{ foodDraft = null; });
  // the padding belongs to the form, so a click whose target is the dialog itself is on the backdrop
  el('foodDialog').addEventListener('pointerdown', e=>{ if(e.target === el('foodDialog')) closeFoodDialog(); });

  function removeFood(id){
    const cur = foodLog().find(x=>x.id === id); if(!cur) return;
    changeFoodDay(cur.date, 'Removed ' + cur.name, ()=>{ state.fitness.foodLog = foodLog().filter(x=>x.id !== id); });
  }

  /* ---- the pane ---- */
  function enterFood(ds){
    foodDay = ds && ds !== localDateStr(new Date()) ? ds : '';
    foodMealPick = ''; foodUndo = null; foodSearch = null;
    el('foodSearch').value = '';
    renderFood();
  }
  // the way in from the log card and the calendar, on the day they were showing
  function openFoodDay(ds){ showFitnessSubTab('food'); enterFood(ds); }

  function stepFoodDay(days){
    const next = shiftDateStr(foodDate(), days), today = localDateStr(new Date());
    if(next > today) return;
    foodDay = next === today ? '' : next; foodUndo = null;
    renderFood();
  }
  el('foodPrev').addEventListener('click', ()=> stepFoodDay(-1));
  el('foodNext').addEventListener('click', ()=> stepFoodDay(1));
  el('foodToday').addEventListener('click', ()=>{ foodDay = ''; foodUndo = null; renderFood(); el('foodPrev').focus({preventScroll:true}); });
  el('foodMeal').addEventListener('click', e=>{
    const b = e.target.closest('[data-meal]'); if(!b) return;
    foodMealPick = b.dataset.meal; renderFood();
  });
  el('foodSearch').addEventListener('input', renderFoodPicks);
  el('foodSearchForm').addEventListener('submit', e=>{
    e.preventDefault();
    const q = el('foodSearch').value.trim();
    if(q.length < 2) return;
    runFoodSearch(q);
    if(!finePointer()) el('foodSearch').blur();       // the keyboard would cover the results
  });
  el('foodUsdaKey').addEventListener('change', ()=>{ state.fitness.usdaKey = el('foodUsdaKey').value.trim(); save(); });

  // every row is rebuilt on render, so the clicks are delegated from the pane
  el('fittab-food').addEventListener('click', e=>{
    const hit = name => { const b = e.target.closest('[data-food-' + name + ']'); return b && b.getAttribute('data-food-' + name); };
    let v;
    if(hit('undo') != null) undoFood();
    else if(hit('budget') != null) showFitnessSubTab('calories');
    else if(hit('key') != null){ el('foodSources').open = true; el('foodUsdaKey').focus(); }
    else if((v = hit('del'))) removeFood(v);
    else if((v = hit('preset-edit'))){
      const p = foodPresets().find(x=>x.id === v);
      if(p) openFoodDialog({mode:'preset', id:p.id, name:p.name, unit:p.unit, per:{kcal:p.kcal, p:p.p, c:p.c, f:p.f}});
    }
    else if((v = hit('preset'))){ const p = foodPresets().find(x=>x.id === v); if(p) addFood(p); }
    else if((v = hit('again'))){ const p = foodLog().find(x=>x.id === v); if(p) addFood(p); }
    else if((v = hit('entry'))){
      const x = foodLog().find(y=>y.id === v); if(!x) return;
      const per = {}; ['kcal'].concat(FOOD_MACROS).forEach(k=>{ per[k] = x[k] == null ? null : x[k] / (x.amt || 1); });
      openFoodDialog({mode:'entry', id:x.id, name:x.name, unit:x.unit, amt:x.amt, meal:x.meal, per});
    }
    else if((v = hit('result')) && foodSearch){
      const [key, i] = v.split(':'), x = foodSearch.groups[key].items[Number(i)], p = x.portions[0];
      openFoodDialog({mode:'add', name:(x.brand && !x.name.toLowerCase().includes(x.brand.toLowerCase()) ? x.brand + ' ' : '') + x.name,
        note:x.note, portions:x.portions, unit:p.unit, amt:p.amt, per:{kcal:p.kcal, p:p.p, c:p.c, f:p.f}});
    }
    else if((v = hit('more')) && foodSearch){ foodSearch.groups[v].all = true; renderFoodPicks(); }
    else if((v = hit('new'))) openFoodDialog({mode: v === 'preset' ? 'preset' : 'add', name: v === 'hand' && !foodIsCode(el('foodSearch').value) ? el('foodSearch').value.trim() : ''});
  });
