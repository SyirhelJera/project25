// supabase/functions/push-reminders/index.ts
//
// The app's reminders: at most two notifications a day, sent while it is closed. js/reminders.js
// switches them on and off, sw.js shows them, message.mjs decides what they say (README, "Reminders").
//
// Subscriptions live in public.push_subscriptions, which no browser role can read: whoever holds one
// can send to that phone. Only this function, with the service role, touches the table.
//
// Actions a browser may call: key, subscribe, unsubscribe, test. `tick` is the scheduled run
// (supabase/setup-push-reminders.sql) and needs the PUSH_CRON_SECRET header.
//
// Secrets: PUSH_VAPID_PUBLIC, PUSH_VAPID_PRIVATE, PUSH_VAPID_SUBJECT (mailto:you@example.com),
// PUSH_CRON_SECRET. `node scripts/push-keys.mjs` makes all of them.

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendPush, validSubscription } from "./webpush.mjs";
import { buildMessage, dueKinds, localTime } from "./message.mjs";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};
const MAX_SUBSCRIPTIONS = 10; // one person's devices; also what a stranger could add at most
const TEST_GAP_MS = 30_000;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const vapid = {
  publicKey: Deno.env.get("PUSH_VAPID_PUBLIC") ?? "",
  privateKey: Deno.env.get("PUSH_VAPID_PRIVATE") ?? "",
  subject: Deno.env.get("PUSH_VAPID_SUBJECT") ?? "",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  try {
    if (!vapid.publicKey || !vapid.privateKey || !vapid.subject) return json({ error: "Reminders aren't set up on the server yet." }, 503);
    const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const subs = () => db.from("push_subscriptions");
    const body = await req.json().catch(() => ({}));

    if (body.action === "key") return json({ publicKey: vapid.publicKey });

    if (body.action === "subscribe") {
      const s = body.subscription;
      if (!validSubscription(s)) return json({ error: "That isn't a subscription this can send to." }, 400);
      if (!TIME_RE.test(body.morning) || !TIME_RE.test(body.evening)) return json({ error: "Pick two times." }, 400);
      try { localTime(new Date(), body.tz); } catch { return json({ error: "Unknown time zone." }, 400); }
      const { data: known, error: readError } = await subs().select("endpoint");
      if (readError) throw readError;
      if (known.length >= MAX_SUBSCRIPTIONS && !known.some((k) => k.endpoint === s.endpoint)) return json({ error: "Too many devices already have reminders on." }, 409);
      const { error } = await subs().upsert({
        endpoint: s.endpoint, p256dh: s.keys.p256dh, auth: s.keys.auth, tz: body.tz, morning: body.morning, evening: body.evening,
      });
      if (error) throw error;
      return json({ ok: true });
    }

    if (body.action === "unsubscribe") {
      const { error } = await subs().delete().eq("endpoint", String(body.endpoint));
      if (error) throw error;
      return json({ ok: true });
    }

    if (body.action === "test") {
      const { data: s, error } = await subs().select("*").eq("endpoint", String(body.endpoint)).maybeSingle();
      if (error) throw error;
      if (!s) return json({ error: "Turn reminders off and on again." }, 404);
      if (s.tested_at && Date.now() - Date.parse(s.tested_at) < TEST_GAP_MS) return json({ error: "One was just sent." }, 429);
      await subs().update({ tested_at: new Date().toISOString() }).eq("endpoint", s.endpoint);
      const status = await sendPush(s, { title: "Reminders are on", body: "This is what they look like." }, vapid);
      return status < 300 ? json({ ok: true }) : json({ error: `The push service answered ${status}.` }, 502);
    }

    if (body.action === "tick") {
      const secret = Deno.env.get("PUSH_CRON_SECRET") ?? "";
      if (!secret || req.headers.get("x-cron-secret") !== secret) return json({ error: "Not allowed" }, 403);
      return json(await tick(db));
    }
    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    console.error(err);
    return json({ error: "Unexpected error" }, 500);
  }
});

// deno-lint-ignore no-explicit-any
async function tick(db: any) {
  const now = new Date();
  const { data: all, error } = await db.from("push_subscriptions").select("*");
  if (error) throw error;
  // deno-lint-ignore no-explicit-any
  const due = all.map((s: any) => ({ s, at: localTime(now, s.tz) })).map((x: any) => ({ ...x, kinds: dueKinds(x.s, x.at) })).filter((x: any) => x.kinds.length);
  if (!due.length) return { sent: 0 }; // most runs end here, without reading the row

  // just the keys message.mjs reads: the row is large and this runs all day
  const { data: row, error: rowError } = await db.from("app_data")
    .select("checklists:data->checklists, dayPictures:data->dayPictures, dailyActivity:data->dailyActivity, protectedDays:data->protectedDays, firstMove:data->firstMove, fitness:data->fitness")
    .eq("id", "shared").maybeSingle();
  if (rowError) throw rowError;
  if (!row) return { sent: 0 };

  let sent = 0;
  for (const { s, at, kinds } of due) {
    for (const kind of kinds) {
      const message = buildMessage(kind, row, at);
      if (!message) continue; // not marked: it may become worth sending within the hour
      // claimed before it is sent, and only if nobody else has: two overlapping runs send once
      const last = "last_" + kind;
      const { data: mine, error: claimError } = await db.from("push_subscriptions").update({ [last]: at.day })
        .eq("endpoint", s.endpoint).or(`${last}.is.null,${last}.neq.${at.day}`).select("endpoint");
      if (claimError || !mine.length) continue;
      try {
        const status = await sendPush(s, message, vapid);
        if (status === 404 || status === 410) await db.from("push_subscriptions").delete().eq("endpoint", s.endpoint);
        else if (status < 300) sent++;
        else console.error(`push service answered ${status}`);
      } catch (e) { console.error("push failed", e); }
    }
  }
  return { sent };
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
}
