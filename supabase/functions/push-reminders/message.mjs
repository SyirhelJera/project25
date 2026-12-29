// What to say, and whether to say anything. Pure, no network: scripts/reminders-check.mjs tests it.
// It reads the shared row, so its rules are copies of the app's: which dailies are left
// (buildDailiesQueue, js/checklists.js), protected days (js/protecteddays.js) and the day picture's
// pieces (js/daypicture.js). Change one there and change it here.

const PIECES = 30;
export const WINDOW_MIN = 60; // a reminder more than an hour late is worse than none

// { day: 'YYYY-MM-DD', mins } on the clock of that time zone
export function localTime(now, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, mins: Number(p.hour) * 60 + Number(p.minute) };
}
const toMins = (hhmm) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

// A list whose reset has passed still holds yesterday's ticks until the app is opened.
function periodKey(freq, day) {
  if (freq === "daily") return day;
  if (freq === "monthly") return day.slice(0, 7);
  if (freq === "yearly") return day.slice(0, 4);
  if (freq === "weekly") {
    const d = new Date(day + "T00:00:00Z");
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 6) % 7);
    return d.toISOString().slice(0, 10);
  }
  return null;
}
export function openDailies(state, day) {
  const open = [];
  let total = 0;
  for (const c of state.checklists || []) {
    if ((c.group || "").trim().toLowerCase() !== "dailies") continue;
    const key = periodKey(c.resetFreq, day);
    const stale = key !== null && c.lastResetKey && c.lastResetKey !== key;
    for (const it of c.items || []) {
      total++;
      if (stale || (!it.done && !(it.failed && it.failedDate === day))) open.push(it);
    }
  }
  return { open, total };
}

function nextPiece(state, day) {
  const p = (state.dayPictures || []).filter((x) => !x.doneOn).pop();
  if (!p || day < p.from) return 0;
  const done = Object.entries(state.dailyActivity || {}).filter(([k, r]) => k >= p.from && k < day && r.total && r.done >= r.total).length;
  return done < PIECES ? done + 1 : 0;
}
function pastBedtime(goal, mins) {
  if (!/^\d{2}:\d{2}$/.test(goal || "")) return false;
  const bed = toMins(goal);
  return bed >= 720 ? mins >= bed || mins < 300 : mins >= bed && mins < 300;
}

// `kind` is 'morning' or 'evening'. Null when the day gives no reason to interrupt anyone.
export function buildMessage(kind, state, { day, mins }) {
  if ((state.protectedDays || []).some((p) => day >= p.startDate && day <= (p.endDate || p.startDate))) return null;
  if (pastBedtime((state.fitness || {}).sleepBedGoal, mins)) return null;
  const { open, total } = openDailies(state, day);
  if (!total || !open.length) return null;
  const piece = nextPiece(state, day), n = open.length;
  const few = n === 1 ? "1 daily" : `${n} dailies`;
  if (kind === "evening") {
    if (n > 3) return null;
    return { title: `${few} left`, body: piece ? `Finish to open piece ${piece}.` : "Finish for a perfect day.", left: n };
  }
  const pick = state.firstMove && state.firstMove.day === day ? open.find((i) => i.id === state.firstMove.itemId) : null;
  return { title: piece ? `Piece ${piece} opens today` : `${few} today`, body: `First up: ${String((pick || open[0]).text).slice(0, 80)}`, left: n };
}

// which reminders one subscription is owed right now
export function dueKinds(sub, { day, mins }) {
  return ["morning", "evening"].filter((k) => {
    const late = mins - toMins(sub[k]);
    return late >= 0 && late < WINDOW_MIN && sub["last_" + k] !== day;
  });
}
