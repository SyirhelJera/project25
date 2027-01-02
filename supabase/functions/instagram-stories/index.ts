// supabase/functions/instagram-stories/index.ts
//
// The Social Media tab's story viewer (js/social.js). Two actions:
//
//   { action: 'find', username, key, runId? } -> { stories } | { pending, runId } | { reason }
//     Runs an Apify actor that reads a PUBLIC account's current stories. No Instagram login of the
//     user's is involved, which is why no view is recorded from them.
//   { action: 'media', url } -> the file's bytes
//     For when the browser isn't allowed to read a file from Instagram's file server itself.
//
// The Apify key comes with each request and is NOT a Supabase secret on purpose: anyone can call this
// function with the app's public key, so a stored one would let strangers spend it. Never log it.
// Nothing is stored here, and no username is logged.

const ACTOR = "intropix~instagram-stories-scraper";
const API = "https://api.apify.com/v2";
const MAX_STORIES = 30;          // per lookup
const MAX_COST_USD = "0.10";     // hard cap per lookup, enforced by Apify
const WAIT_SECONDS = 50;         // then the page asks again, so no request outlives the function
const MAX_BYTES = 80 * 1024 * 1024;

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS_HEADERS });
  try {
    const body = await req.json();
    if (body.action === "find") return await find(body);
    if (body.action === "media") return await media(body.url);
    return json({ error: "Unknown action" }, 400);
  } catch (err) {
    console.error("instagram-stories:", err instanceof Error ? err.message : "failed");
    return json({ error: "Unexpected error" }, 500);
  }
});

async function find(body: { username?: unknown; key?: unknown; runId?: unknown }) {
  const { username, key, runId } = body;
  if (typeof username !== "string" || !/^[a-z0-9._]{1,30}$/.test(username)) return json({ error: "Invalid username" }, 400);
  if (typeof key !== "string" || !/^[\w-]{20,200}$/.test(key)) return json({ reason: "bad_key" });
  if (runId !== undefined && (typeof runId !== "string" || !/^[A-Za-z0-9]{8,40}$/.test(runId))) return json({ error: "Invalid runId" }, 400);

  const auth = { Authorization: `Bearer ${key}` };
  const res = runId
    ? await fetch(`${API}/actor-runs/${runId}?waitForFinish=${WAIT_SECONDS}`, { headers: auth })
    : await fetch(`${API}/actors/${ACTOR}/runs?waitForFinish=${WAIT_SECONDS}&maxTotalChargeUsd=${MAX_COST_USD}`, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ usernames: [username], maxResults: MAX_STORIES }),
    });
  if (res.status === 401) return json({ reason: "bad_key" });
  if (res.status === 402 || res.status === 403) return json({ reason: "no_credit" });
  if (!res.ok) return json({ reason: "busy" });

  const run = (await res.json()).data;
  if (["READY", "RUNNING"].includes(run.status)) return json({ pending: true, runId: run.id });

  const items = await fetch(`${API}/datasets/${run.defaultDatasetId}/items?clean=true`, { headers: auth })
    .then((r) => r.ok ? r.json() : []);
  const stories = (Array.isArray(items) ? items : [])
    // is_private: the actor leaves private accounts out, and this holds if that ever changes
    .filter((s) => s && s.is_private !== true && isInstagramFile(s.media_url))
    .map((s) => ({ url: s.media_url, video: s.media_type === "video", takenAt: s.taken_at || "" }))
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  if (stories.length) return json({ stories });

  // Nothing came back: "no stories up" and "couldn't look" have to read differently.
  const summary = await fetch(`${API}/key-value-stores/${run.defaultKeyValueStoreId}/records/OUTPUT`, { headers: auth })
    .then((r) => r.ok ? r.text() : "");
  if (/"private"/.test(summary)) return json({ reason: "private" });
  if (/not_found/.test(summary)) return json({ reason: "not_found" });
  if (/free_capacity|charge_limit|run_limit/.test(summary)) return json({ reason: "no_credit" });
  if (run.status !== "SUCCEEDED" || /temporarily_unavailable|"denied"/.test(summary)) return json({ reason: "busy" });
  return json({ stories: [] });
}

// Only Instagram's own file servers, or this would fetch any address for anyone.
function isInstagramFile(u: unknown): u is string {
  if (typeof u !== "string") return false;
  try {
    const { protocol, hostname, port, username } = new URL(u);
    return protocol === "https:" && !port && !username && /\.(cdninstagram\.com|fbcdn\.net)$/.test(hostname);
  } catch {
    return false;
  }
}

async function media(url: unknown) {
  if (!isInstagramFile(url)) return json({ error: "Invalid url" }, 400);
  const res = await fetch(url, { redirect: "error" });
  if (!res.ok || !res.body) return json({ error: "File unavailable" }, 502);
  if (!/^(image|video)\//.test(res.headers.get("content-type") || "")) return json({ error: "Not a photo or video" }, 502);
  if (Number(res.headers.get("content-length") || 0) > MAX_BYTES) return json({ error: "File too large" }, 413);
  // octet-stream, because that is the type supabase-js hands back as a Blob instead of as text
  return new Response(res.body, { headers: { ...CORS_HEADERS, "Content-Type": "application/octet-stream", "Cache-Control": "no-store" } });
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } });
}
