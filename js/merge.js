  /* ---------- merging two devices' edits ----------
     Pure functions, no DOM and no `state`: js/live.js calls them, scripts/merge-check.mjs tests them.

     mergeDocs(base, ours, theirs) is a three-way merge. `base` is the last copy both sides agreed
     on, so a difference from it is an edit, and only something edited on BOTH sides needs a rule:
       - lists are matched by record (id, or date for the dated logs), never by position
       - a record deleted on one side and edited on the other is kept: a delete can be repeated,
         an edit can't be recovered
       - bookkeeping the app writes by itself is settled quietly (mergeIsAuto / MERGE_MAX_KEYS)
       - anything else is a CLASH: the other device's value is used, ours goes in `clashes`, and
         js/live.js asks
     A path is an array of object keys and '#field=value' record tokens, see mergeSetAt(). */

  const mergeIsObj = v => !!v && typeof v === 'object' && !Array.isArray(v);
  const mergeClone = v => v === undefined ? undefined : JSON.parse(JSON.stringify(v));

  // Deep equality with JSON's idea of a missing key: { a: undefined } equals {}.
  function mergeSame(a, b){
    if(a === b) return true;
    if(Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i)=> mergeSame(x, b[i]));
    if(!mergeIsObj(a) || !mergeIsObj(b)) return false;
    for(const k in a) if(a[k] !== undefined && !mergeSame(a[k], b[k])) return false;
    for(const k in b) if(b[k] !== undefined && a[k] === undefined) return false;
    return true;
  }

  // Written by the app, not typed by anyone: whichever value wins is recomputed or refetched.
  const MERGE_AUTO_ROOTS = ['access','dailyActivity','habitDayTasks','lastLevelSeen','playSession','focus','games','valorant','tft',
    'xpFrom','quests','questDays','trophiesSeen','cosmetics','photoCards','firstMove','useLog','recapSeen','levelCurve'];
  const MERGE_AUTO_KEYS = /^(open|collapsed|activeId|last[A-Z]\w*|\w+At)$/;
  const MERGE_MAX_KEYS = /^(\w+At|missStreak|skipCount|failCount|undoCount|visits|lastResetKey)$/;
  function mergeIsAuto(path){
    if(MERGE_AUTO_ROOTS.includes(path[0])) return true;
    if(path[0] === 'finance' && /^(rates|netWorthHistory)/.test(path[1] || '')) return true;
    return MERGE_AUTO_KEYS.test(path[path.length - 1]);
  }

  // Both sides changed one value, to different things.
  function mergePick(o, t, path, clashes){
    if(o === undefined) return t;
    if(t === undefined) return o;
    if(typeof o === 'boolean' && typeof t === 'boolean') return o;
    const key = path[path.length - 1];
    if(key === 'id') return t;
    if(MERGE_MAX_KEYS.test(key) && typeof o === typeof t && o !== null && t !== null) return o > t ? o : t;
    if(mergeIsAuto(path)) return o;
    clashes.push({ path: path.slice(), mine: mergeClone(o), theirs: mergeClone(t) });
    return t;
  }

  function mergeVal(b, o, t, path, clashes){
    if(mergeSame(o, t)) return o;
    if(mergeSame(o, b)) return t;
    if(mergeSame(t, b)) return o;
    if(mergeIsObj(o) && mergeIsObj(t)) return mergeObj(mergeIsObj(b) ? b : {}, o, t, path, clashes);
    if(Array.isArray(o) && Array.isArray(t)) return mergeList(Array.isArray(b) ? b : [], o, t, path, clashes);
    return mergePick(o, t, path, clashes);
  }

  function mergeObj(b, o, t, path, clashes){
    const kind = path.map(p=> p[0] === '#' ? '#' : p).join('.');
    if(kind === 'checklists.#') [b, o, t] = mergeAlignPeriod(b, o, t);
    const out = {};
    for(const k of Object.keys(t).concat(Object.keys(o).filter(x=> !(x in t)))){
      const v = mergeVal(b[k], o[k], t[k], path.concat(k), clashes);
      if(v !== undefined) out[k] = v;
    }
    if(kind === 'finance.accounts.#') mergeBalance(b, o, t, out, path, clashes);
    // two Pinterest refreshes are two different picks: one of them, not both
    if(kind === 'motivation.categories.#' && out.source === 'pinterest'
      && !mergeSame(o.images, b.images) && !mergeSame(t.images, b.images)){
      out.images = t.images; out.seenIds = t.seenIds;
    }
    return out;
  }

  /* `balance` is a stored total that every transaction also moves, so two transactions made on two
     devices would leave it holding only one of them. The part transactions don't explain (the
     opening amount, a typed correction) is merged as a value and the merged list is added back. */
  function mergeBalance(b, o, t, out, path, clashes){
    const num = v => parseFloat(v) || 0;
    const moved = a => (a.transactions || []).reduce((sum, x)=> sum + num(x.amount), 0);
    const round = v => Math.round(v * 1e6) / 1e6;
    const rest = a => round(num(a.balance) - moved(a));
    const at = path.concat('balance');
    const own = clashes.findIndex(c=> mergeSame(c.path, at)); // the plain field merge knows no better
    if(own >= 0) clashes.splice(own, 1);
    const rb = b.balance === undefined ? undefined : rest(b), ro = rest(o), rt = rest(t);
    let r = rt;
    if(ro !== rt && rt === rb) r = ro;
    else if(ro !== rt && ro !== rb) clashes.push({ path: at, mine: o.balance, theirs: t.balance });
    out.balance = round(r + moved(out));
  }

  /* A daily list is wiped when its period rolls over, which each device does by itself. Compared
     naively, "wiped" looks like un-ticking everything, and could undo a tick made since. So both
     sides, and the base, are first put in the same period: the newest one. */
  const MERGE_PERIOD_FIELDS = ['done','failed','failedDate','missStreak','undoCount'];
  function mergeAlignPeriod(b, o, t){
    const kb = b.lastResetKey, ko = o.lastResetKey, kt = t.lastResetKey;
    if(!kb || !ko || !kt || (ko === kb && kt === kb) || o.resetFreq !== t.resetFreq) return [b, o, t];
    const into = (list, from)=> Object.assign({}, list, { items: (list.items || []).map(it=>{
      const src = from && (from.items || []).find(x=> x.id === it.id);
      const fresh = { done: false, failed: false };
      if(src) MERGE_PERIOD_FIELDS.forEach(k=>{ fresh[k] = src[k]; });
      return Object.assign({}, it, fresh);
    }) });
    if(ko === kt) return [into(b, null), o, t];
    const newer = ko === kb ? t : kt === kb ? o : ko > kt ? o : t;
    return newer === o ? [into(b, o), o, into(t, o)] : [into(b, t), into(o, t), t];
  }

  // How the records of a list are told apart: a function giving each one a token, or null.
  function mergeKeyOf(lists, path){
    const all = [].concat(...lists);
    const unique = fn => lists.every(l=> new Set(l.map(fn)).size === l.length);
    if(all.every(x=> typeof x === 'string' || typeof x === 'number')){
      const fn = x => typeof x + ':' + x;
      return unique(fn) ? fn : null;
    }
    if(!all.every(mergeIsObj)) return null;
    for(const f of ['id','date','uuid','vp']){
      if(!all.every(x=> typeof x[f] === 'string' || typeof x[f] === 'number')) continue;
      // each device gives an imported TFT game its own id; srcKey is the game itself
      const fn = x => (path[0] === 'tft' && x.srcKey) ? '#srcKey=' + x.srcKey : '#' + f + '=' + x[f];
      if(unique(fn)) return fn;
    }
    return null;
  }

  function mergeList(b, o, t, path, clashes){
    const key = mergeKeyOf([b, o, t], path);
    if(!key) return mergePick(o, t, path, clashes);
    const byKey = l => new Map(l.map(x=> [key(x), x]));
    const B = byKey(b), O = byKey(o), T = byKey(t);
    const kept = new Map();
    for(const k of new Set([...T.keys(), ...O.keys()])){
      const inO = O.has(k), inT = T.has(k);
      if(inO && inT){ kept.set(k, mergeVal(B.get(k), O.get(k), T.get(k), path.concat(k), clashes)); continue; }
      const only = inO ? O.get(k) : T.get(k);
      if(!B.has(k) || !mergeSame(only, B.get(k))) kept.set(k, only); // added, or edited after the other side deleted it
    }
    // Order: whoever moved something decides, ours first. The other side's additions keep their neighbour.
    const common = (from, inn)=> [...from.keys()].filter(k=> inn.has(k)).join('\n');
    const oursMoved = common(O, B) !== common(B, O);
    const first = oursMoved ? O : T, second = oursMoved ? T : O;
    const order = [...first.keys()].filter(k=> kept.has(k));
    const placed = new Set(order);
    let before = null;
    for(const k of second.keys()){
      if(!kept.has(k)) continue;
      if(!placed.has(k)){ order.splice(before === null ? 0 : order.indexOf(before) + 1, 0, k); placed.add(k); }
      before = k;
    }
    const out = order.map(k=> kept.get(k));
    if(out.length && order[0].startsWith('#date=')){
      const asc = l => l.every((x, i)=> !i || l[i-1].date <= x.date);
      if(asc(o) && asc(t)) out.sort((x, y)=> x.date < y.date ? -1 : x.date > y.date ? 1 : 0);
    }
    return out;
  }

  /* XP moves with every tick, so two devices ticking two different items must add up, while the
     same tick seen from both sides must count once. */
  function mergeExp(b, o, t){
    const eb = b.checklistExp, eo = o.checklistExp, et = t.checklistExp;
    if([eb, eo, et].some(v=> typeof v !== 'number')) return eo === undefined ? et : eo;
    const items = d => { const m = new Map(); (d.checklists || []).forEach(c=> (c.items || []).forEach(i=> m.set(c.id + '/' + i.id, { c, done: !!i.done }))); return m; };
    const B = items(b), O = items(o), T = items(t);
    let both = 0;
    O.forEach((x, k)=>{
      const y = T.get(k), was = B.get(k);
      if(!y || x.done !== y.done || x.c.lastResetKey !== y.c.lastResetKey) return;
      const old = !!was && was.done && was.c.lastResetKey === x.c.lastResetKey;
      if(old !== x.done) both += x.done ? 1 : -1; // CHECKLIST_ITEM_EXP
    });
    return Math.max(0, eo + et - eb - both);
  }

  // The VOD review tally: a tap on each device is two taps, even when both land on the same number.
  function mergeTally(b, o, t, doc){
    const days = (d, id) => { const v = d.valorant && d.valorant.vod; const m = ((v && v.mistakes) || []).find(x=> x.id === id); return (m && m.days) || null; };
    const v = doc.valorant && doc.valorant.vod;
    ((v && v.mistakes) || []).forEach(m=>{
      const B = days(b, m.id), O = days(o, m.id), T = days(t, m.id);
      if(!B || !O || !T || !m.days) return;
      new Set([...Object.keys(O), ...Object.keys(T)]).forEach(k=>{
        const n = (O[k]||0) + (T[k]||0) - (B[k]||0);
        if(n > 0) m.days[k] = n; else delete m.days[k];
      });
    });
  }

  // A day's total, worked out from its foods. js/food.js writes the calorieLog row with it too.
  function mergeFoodRow(date, foods){
    const row = { date, kcal: Math.round(foods.reduce((sum, x)=> sum + (x.kcal || 0), 0)) };
    ['p','c','f'].forEach(k=>{
      const known = foods.filter(x=> x[k] != null);
      if(known.length) row[k] = Math.round(known.reduce((sum, x)=> sum + x[k], 0) * 10) / 10;
    });
    return row;
  }
  /* The calorieLog row of a day with foods on it is a stored total: two devices logging one food each
     would clash over it, and either answer would be short. So it is worked out again from the merged
     foods. A total typed on one side while the other logged foods is kept the way js/food.js keeps
     one, as a row of its own; the fixed id is what stops both devices adding it. */
  function mergeFoodDays(b, o, t, doc, clashes){
    const fit = d => d.fitness || {};
    if(!fit(doc).foodLog || !fit(doc).calorieLog) return;
    const on = (d, ds)=> (fit(d).foodLog || []).filter(x=> x.date === ds);
    const row = (d, ds)=> (fit(d).calorieLog || []).find(x=> x.date === ds);
    const dates = new Set([].concat(fit(o).foodLog || [], fit(t).foodLog || []).map(x=> x.date));
    dates.forEach(ds=>{
      const had = on(doc, ds).length > 0;
      // gone because one side let old foods go: its total is meant to stay
      if(!had && !(on(o, ds).length && on(t, ds).length)) return;
      if(had) [o, t].forEach(side=>{
        const typed = row(side, ds);
        if(!typed || on(side, ds).length || mergeSame(typed, row(b, ds))) return;
        const kept = on(doc, ds).find(x=> x.meal === '');
        if(kept) kept.kcal = typed.kcal;
        else doc.fitness.foodLog.push({ id: 'total-' + ds, date: ds, meal: '', name: 'Logged as a total', amt: 1, unit: '', kcal: typed.kcal, p: null, c: null, f: null });
      });
      const log = doc.fitness.calorieLog, at = log.findIndex(x=> x.date === ds);
      if(had){ const next = mergeFoodRow(ds, on(doc, ds)); if(at < 0) log.push(next); else log[at] = next; }
      else if(at >= 0) log.splice(at, 1);
      for(let i = clashes.length - 1; i >= 0; i--){
        const p = clashes[i].path;
        if(p[0] === 'fitness' && p[1] === 'calorieLog' && p[2] === '#date=' + ds) clashes.splice(i, 1);
      }
    });
  }

  // Returns { doc, clashes }. None of the three arguments is changed, and doc shares nothing with them.
  function mergeDocs(base, ours, theirs){
    const clashes = [];
    const doc = mergeClone(mergeVal(base, ours, theirs, [], clashes)) || {};
    const exp = mergeExp(base || {}, ours || {}, theirs || {});
    if(exp !== undefined) doc.checklistExp = exp;
    mergeTally(base || {}, ours || {}, theirs || {}, doc);
    mergeFoodDays(base || {}, ours || {}, theirs || {}, doc, clashes);
    clashes.forEach(c=>{ c.label = mergeLabel(theirs, c.path) || mergeLabel(ours, c.path); });
    return { doc, clashes };
  }

  function mergeStep(at, token){
    if(at === undefined || at === null) return undefined;
    if(!Array.isArray(at)) return at[token];
    const cut = token.indexOf('=');
    return at.find(x=> x && String(x[token.slice(1, cut)]) === token.slice(cut + 1));
  }
  // What to call a clash: the name of the innermost record that has one.
  function mergeLabel(doc, path){
    let at = doc, label = '';
    for(const token of path){
      at = mergeStep(at, token);
      if(Array.isArray(at)) continue;
      if(!mergeIsObj(at)) break;
      const name = at.title || at.name || at.text || at.label || at.company || at.person || at.site || at.date;
      if(typeof name === 'string' && name.trim()) label = name.trim();
    }
    return label;
  }
  // Puts one value back into a doc. False when what held it is gone.
  function mergeSetAt(doc, path, value){
    let at = doc;
    for(const token of path.slice(0, -1)) at = mergeStep(at, token);
    if(!at || typeof at !== 'object') return false;
    const last = path[path.length - 1];
    if(Array.isArray(at)) return false;
    if(value === undefined) delete at[last]; else at[last] = value;
    return true;
  }

  /* Makes `old` say what `next` says while staying the same objects, records matched by id. Code
     that is holding a record across an await (a rank fetch, an upload) keeps holding the real one,
     instead of writing its result into a copy `state` no longer contains. */
  function mergeGraft(old, next){
    if(Array.isArray(old) && Array.isArray(next)){
      const byId = new Map();
      old.forEach(x=>{ if(mergeIsObj(x) && x.id !== undefined) byId.set(x.id, x); });
      const list = next.map(x=> mergeIsObj(x) && byId.has(x.id) ? mergeGraft(byId.get(x.id), x) : x);
      old.length = 0;
      list.forEach(x=> old.push(x));
      return old;
    }
    if(mergeIsObj(old) && mergeIsObj(next)){
      Object.keys(old).forEach(k=>{ if(!(k in next)) delete old[k]; });
      Object.keys(next).forEach(k=>{ old[k] = mergeGraft(old[k], next[k]); });
      return old;
    }
    return next;
  }
