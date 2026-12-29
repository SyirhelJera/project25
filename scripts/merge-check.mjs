/* Tests for js/merge.js — `node scripts/merge-check.mjs`. Node built-ins only, no network.
 *
 * Run it after any change to js/merge.js: a wrong merge is silent, and it is written to every
 * device. Exit code 1 if something is wrong.
 */
import { readFileSync } from 'node:fs';
import { deepStrictEqual as eq, ok } from 'node:assert';
import vm from 'node:vm';

const src = readFileSync(new URL('../js/merge.js', import.meta.url), 'utf8');
const { mergeDocs, mergeSetAt, mergeGraft, mergeSame } = vm.runInThisContext(
  `(()=>{${src}\nreturn { mergeDocs, mergeSetAt, mergeGraft, mergeSame };})()`);

let failed = 0, run = 0;
const test = (name, fn) => { run++; try { fn(); } catch (e) { failed++; console.error('✗ ' + name + '\n  ' + e.message); } };
const copy = (v) => JSON.parse(JSON.stringify(v));
// edits base twice, merges, and also checks that swapping the two devices keeps the same data
const merge = (base, a, b) => {
  const o = copy(base), t = copy(base);
  a(o); b(t);
  const frozen = JSON.stringify([base, o, t]);
  const out = mergeDocs(base, o, t);
  eq(JSON.stringify([base, o, t]), frozen, 'the inputs were changed');
  return out;
};

const goals = { goals: [{ id: 'a', title: 'Run', subtasks: [{ id: 's1', done: false }, { id: 's2', done: false }] }, { id: 'b', title: 'Read' }, { id: 'c', title: 'Save' }] };

test('edits to different records are both kept', () => {
  const m = merge(goals, (o) => { o.goals[0].title = 'Run 5k'; }, (t) => { t.goals[1].title = 'Read more'; });
  eq(m.doc.goals.map((g) => g.title), ['Run 5k', 'Read more', 'Save']); eq(m.clashes, []);
});
test('edits to different fields of one record are both kept', () => {
  const m = merge(goals, (o) => { o.goals[0].title = 'Run 5k'; o.goals[0].subtasks[0].done = true; }, (t) => { t.goals[0].starred = true; t.goals[0].subtasks[1].done = true; });
  eq(m.doc.goals[0], { id: 'a', title: 'Run 5k', starred: true, subtasks: [{ id: 's1', done: true }, { id: 's2', done: true }] }); eq(m.clashes, []);
});
test('the same field on both is a clash: theirs shown, ours kept', () => {
  const m = merge(goals, (o) => { o.goals[0].title = 'Mine'; }, (t) => { t.goals[0].title = 'Theirs'; });
  eq(m.doc.goals[0].title, 'Theirs'); eq(m.clashes.length, 1);
  eq(m.clashes[0].mine, 'Mine'); eq(m.clashes[0].label, 'Theirs');
  ok(mergeSetAt(m.doc, m.clashes[0].path, m.clashes[0].mine)); eq(m.doc.goals[0].title, 'Mine');
});
test('the same edit on both is not a clash', () => {
  const m = merge(goals, (o) => { o.goals[0].title = 'X'; }, (t) => { t.goals[0].title = 'X'; });
  eq(m.doc.goals[0].title, 'X'); eq(m.clashes, []);
});
test('additions on both sides, and a delete', () => {
  const m = merge(goals, (o) => { o.goals.push({ id: 'mine' }); o.goals.splice(1, 1); }, (t) => { t.goals.unshift({ id: 'theirs' }); });
  eq(m.doc.goals.map((g) => g.id), ['theirs', 'a', 'c', 'mine']);
});
test('deleted here, edited there: kept, and the other way round', () => {
  eq(merge(goals, (o) => { o.goals.splice(0, 1); }, (t) => { t.goals[0].title = 'Z'; }).doc.goals.length, 3);
  eq(merge(goals, (o) => { o.goals[0].title = 'Z'; }, (t) => { t.goals.splice(0, 1); }).doc.goals.length, 3);
});
test('a reorder survives an edit and an addition elsewhere', () => {
  for (const flip of [false, true]) {
    const move = (d) => { d.goals.reverse(); }, add = (d) => { d.goals.splice(1, 0, { id: 'n' }); d.goals[0].title = 'E'; };
    const m = flip ? merge(goals, add, move) : merge(goals, move, add);
    eq(m.doc.goals.filter((g) => g.id !== 'n').map((g) => g.id), ['c', 'b', 'a']);
    eq(m.doc.goals.find((g) => g.id === 'a').title, 'E'); ok(m.doc.goals.some((g) => g.id === 'n'));
  }
});

const money = { finance: { accounts: [{ id: 'x', name: 'Bank', balance: 1000, transactions: [{ id: 't0', amount: 200 }] }] } };
const pay = (id, amount) => (d) => { const a = d.finance.accounts[0]; a.transactions.push({ id, amount }); a.balance += amount; };
test('two transactions both count, even for the same amount', () => {
  for (const [a, b] of [[-100, 50], [100, 100]]) {
    const m = merge(money, pay('t1', a), pay('t2', b));
    eq(m.doc.finance.accounts[0].balance, 1000 + a + b); eq(m.doc.finance.accounts[0].transactions.length, 3); eq(m.clashes, []);
  }
});
test('one transaction seen from both sides counts once', () => {
  const m = merge(money, (d) => { pay('t1', 100)(d); pay('t3', 7)(d); }, (d) => { pay('t1', 100)(d); pay('t2', 5)(d); });
  eq(m.doc.finance.accounts[0].balance, 1112);
});
test('a typed balance plus a transaction elsewhere', () => {
  for (const flip of [false, true]) {
    const typed = (d) => { d.finance.accounts[0].balance = 5000; };
    const m = flip ? merge(money, pay('t1', 10), typed) : merge(money, typed, pay('t1', 10));
    eq(m.doc.finance.accounts[0].balance, 5010); eq(m.clashes, []);
  }
});
test('two typed balances clash once', () => {
  const m = merge(money, (d) => { d.finance.accounts[0].balance = 1; }, (d) => { d.finance.accounts[0].balance = 2; });
  eq(m.doc.finance.accounts[0].balance, 2); eq(m.clashes.length, 1); eq(m.clashes[0].mine, 1);
});

const item = (id, done) => ({ id, text: id, done, missStreak: 0 });
const daily = { checklistExp: 10, checklists: [{ id: 'l', name: 'Dailies', resetFreq: 'daily', lastResetKey: '2026-12-25', items: [item('p', true), item('q', false), item('r', false)] }] };
const tick = (i) => (d) => { d.checklists[0].items[i].done = true; d.checklistExp++; };
const roll = (d) => { const c = d.checklists[0]; c.lastResetKey = '2026-12-26'; c.items.forEach((i) => { i.missStreak = i.done ? 0 : i.missStreak + 1; i.done = false; }); };
const ticks = (m) => m.doc.checklists[0].items.map((i) => i.done);
test('ticks on two devices add up in XP', () => {
  const m = merge(daily, tick(1), tick(2)); eq(ticks(m), [true, true, true]); eq(m.doc.checklistExp, 12);
});
test('the same tick on both counts once', () => {
  const m = merge(daily, tick(1), tick(1)); eq(m.doc.checklistExp, 11);
});
test('both rolled over, one ticked since: the tick stays', () => {
  for (const flip of [false, true]) {
    const a = roll, b = (d) => { roll(d); tick(0)(d); };
    const m = flip ? merge(daily, b, a) : merge(daily, a, b);
    eq(ticks(m), [true, false, false]); eq(m.doc.checklistExp, 11); eq(m.doc.checklists[0].items[1].missStreak, 1);
  }
});
test("yesterday's tick does not land on today's list", () => {
  for (const flip of [false, true]) {
    const m = flip ? merge(daily, tick(1), roll) : merge(daily, roll, tick(1));
    eq(ticks(m), [false, false, false]); eq(m.doc.checklists[0].lastResetKey, '2026-12-26');
  }
});

test('dated logs merge by day and stay in order', () => {
  const m = merge({ fitness: { weightLog: [{ date: '2026-12-20', kg: 70 }] } }, (o) => { o.fitness.weightLog.push({ date: '2026-12-25', kg: 71 }); }, (t) => { t.fitness.weightLog.push({ date: '2026-12-22', kg: 69 }); });
  eq(m.doc.fitness.weightLog.map((w) => w.date), ['2026-12-20', '2026-12-22', '2026-12-25']);
});
test('habit days: a tick and an un-tick', () => {
  const m = merge({ habits: [{ id: 'h', completions: { d1: true } }] }, (o) => { delete o.habits[0].completions.d1; }, (t) => { t.habits[0].completions.d2 = true; });
  eq(m.doc.habits[0].completions, { d2: true });
});
test('app bookkeeping never asks', () => {
  const m = merge({ access: { log: [{ id: 'e', visits: 1 }] }, games: { active: 'tft' }, dailyActivity: { d: { done: 1 } }, finance: { rates: { PHP: 1 } } },
    (o) => { o.access.log[0].visits = 3; o.dailyActivity.d.done = 2; o.finance.rates.PHP = 2; o.lastLevelSeen = 4; }, (t) => { t.access.log[0].visits = 2; t.dailyActivity.d.done = 3; t.finance.rates.PHP = 3; t.lastLevelSeen = 5; });
  eq(m.clashes, []); eq(m.doc.access.log[0].visits, 3);
});
test('a TFT game imported on both devices is one game', () => {
  const m = merge({ tft: { entries: [] } }, (o) => { o.tft.entries.push({ id: 'o1', srcKey: 'g', lp: 1 }); }, (t) => { t.tft.entries.push({ id: 't1', srcKey: 'g', lp: 1 }, { id: 't2', srcKey: 'h', lp: 2 }); });
  eq(m.doc.tft.entries.map((e) => e.srcKey), ['g', 'h']); eq(m.clashes, []);
});
test('engagement records: both devices kept, and nobody is asked', () => {
  const m = merge({ xpFrom: '2026-01-01', focusLog: [], playTimes: [], quests: null, trophiesSeen: {}, cosmetics: { accent: '' }, useLog: { d: { a: { ms: 1 } } } },
    (o) => { o.focusLog.push({ id: 'f1', min: 25 }); o.quests = { day: 'd', picks: [{ kind: 'weigh', ref: '' }] }; o.trophiesSeen.x = 'earlier'; o.cosmetics.accent = 'rose'; o.useLog.d.a.ms = 5; },
    (t) => { t.focusLog.push({ id: 'f2', min: 50 }); t.quests = { day: 'd', picks: [{ kind: 'save', ref: 'm' }] }; t.trophiesSeen.x = 'd'; t.cosmetics.accent = 'plum'; t.useLog.d.b = { ms: 9 }; });
  eq(m.doc.focusLog.map((x) => x.id).sort(), ['f1', 'f2']); eq(m.doc.useLog.d, { a: { ms: 5 }, b: { ms: 9 } }); eq(m.clashes, []);
});
test('VOD taps on both devices add up', () => {
  const m = merge({ valorant: { vod: { mistakes: [{ id: 'm', days: { d: 2 } }] } } }, (o) => { o.valorant.vod.mistakes[0].days.d = 3; }, (t) => { t.valorant.vod.mistakes[0].days.d = 3; t.valorant.vod.mistakes.push({ id: 'n', days: {} }); });
  eq(m.doc.valorant.vod.mistakes[0].days.d, 4);
});
test('notes: a move here, typing there', () => {
  const base = { notes: [{ id: '1', title: 'A' }, { id: '2', title: 'B' }] };
  const m = merge(base, (o) => { o.notes[1].parentId = '1'; }, (t) => { t.notes[1].body = 'text'; });
  eq(m.doc.notes[1], { id: '2', title: 'B', body: 'text', parentId: '1' });
});
test('graft keeps the same objects', () => {
  const live = copy(goals), held = live.goals[2], list = live.goals;
  mergeGraft(live, { goals: [{ id: 'c', title: 'New' }, { id: 'z' }] });
  ok(live.goals === list && live.goals[0] === held); eq(live, { goals: [{ id: 'c', title: 'New' }, { id: 'z' }] });
});

const food = (id, kcal, p = null, meal = 'lunch', date = 'd1') => ({ id, date, meal, name: id, amt: 1, unit: '', kcal, p, c: null, f: null });
const fit = (foodLog, calorieLog) => ({ fitness: { foodLog, calorieLog } });
const eat = (x, kcal, p) => (d) => { d.fitness.foodLog.push(x); d.fitness.calorieLog = [{ date: 'd1', kcal, ...(p == null ? {} : { p }) }]; };
test('a food logged on each device: both count, and nobody is asked', () => {
  const m = merge(fit([food('a', 100, 5)], [{ date: 'd1', kcal: 100, p: 5 }]), eat(food('b', 200, 1), 300, 6), eat(food('c', 40, 2), 140, 7));
  eq(m.doc.fitness.foodLog.length, 3); eq(m.doc.fitness.calorieLog, [{ date: 'd1', kcal: 340, p: 8 }]); eq(m.clashes, []);
});
test('a typed total carried over on both devices counts once', () => {
  const both = (x, n) => (d) => { d.fitness.foodLog.push({ ...food('total-d1', 2000), meal: '' }); eat(x, 2000 + n)(d); };
  const m = merge(fit([], [{ date: 'd1', kcal: 2000 }]), both(food('b', 200), 200), both(food('c', 40), 40));
  eq(m.doc.fitness.calorieLog, [{ date: 'd1', kcal: 2240 }]); eq(m.clashes, []);
});
test('a total typed here while foods were logged there is kept', () => {
  for (const flip of [false, true]) {
    const typed = (d) => { d.fitness.calorieLog = [{ date: 'd1', kcal: 1500 }]; }, ate = eat(food('b', 200), 200);
    const m = flip ? merge(fit([], []), ate, typed) : merge(fit([], []), typed, ate);
    eq(m.doc.fitness.calorieLog, [{ date: 'd1', kcal: 1700 }]); eq(m.clashes, []);
  }
});
test('each device removes one of the last two foods: the day is empty', () => {
  const cut = (id, left) => (d) => { d.fitness.foodLog = d.fitness.foodLog.filter((x) => x.id !== id); d.fitness.calorieLog = [{ date: 'd1', kcal: left }]; };
  const m = merge(fit([food('a', 100), food('b', 50)], [{ date: 'd1', kcal: 150 }]), cut('a', 50), cut('b', 100));
  eq(m.doc.fitness.foodLog, []); eq(m.doc.fitness.calorieLog, []); eq(m.clashes, []);
});
test('old foods let go on one device keep their total', () => {
  const m = merge(fit([food('a', 100)], [{ date: 'd1', kcal: 100 }]), (o) => { o.fitness.foodLog = []; }, (t) => { t.fitness.x = 1; });
  eq(m.doc.fitness.foodLog, []); eq(m.doc.fitness.calorieLog, [{ date: 'd1', kcal: 100 }]);
});

// random edits: nothing either side added may vanish, and both devices must agree on which records exist
test('random edits lose nothing', () => {
  let seed = 7; const rnd = (n) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
  for (let i = 0; i < 3000; i++) {
    const base = { goals: Array.from({ length: rnd(8) }, (_, k) => ({ id: 'g' + k, title: 't' + k, n: 0 })) };
    const added = [], edited = new Set();
    const edit = (who) => (d) => { for (let k = rnd(5); k > 0; k--) { const op = rnd(4), at = rnd(d.goals.length || 1);
      if (op === 0) { const id = who + i + k; added.push(id); d.goals.splice(at, 0, { id, title: id, n: 0 }); }
      else if (!d.goals[at]) continue;
      else if (op === 1) { if (added.includes(d.goals[at].id)) continue; d.goals.splice(at, 1); }
      else if (op === 2) { d.goals[at][who] = 1; edited.add(who + d.goals[at].id); }
      else d.goals.push(d.goals.splice(at, 1)[0]); } };
    const o = copy(base), t = copy(base); edit('o')(o); edit('t')(t);
    const m = mergeDocs(base, o, t), w = mergeDocs(base, t, o);
    const ids = m.doc.goals.map((g) => g.id);
    eq(new Set(ids).size, ids.length); for (const id of added) ok(ids.includes(id), 'lost ' + id);
    for (const [who, d] of [['o', o], ['t', t]]) for (const g of d.goals) if (g[who]) ok(m.doc.goals.some((x) => x.id === g.id && x[who]), 'lost an edit');
    eq([...ids].sort(), w.doc.goals.map((g) => g.id).sort()); eq(m.clashes, []);
    ok(mergeSame(mergeDocs(o, o, t).doc, t) && mergeSame(mergeDocs(t, o, t).doc, o));
  }
});

if (failed) { console.error(`${failed} of ${run} failed`); process.exit(1); }
console.log(`✓ ${run} merge checks passed`);
