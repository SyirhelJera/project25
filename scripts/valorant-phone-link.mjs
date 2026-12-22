#!/usr/bin/env node
// scripts/valorant-phone-link.mjs
//
// Hands the Riot sessions saved on this PC to your iPhone, so valorant-iphone-store.js can check
// the store without the PC. Shows one QR code per account; scan it with the iPhone's Camera and
// Scriptable opens and asks to save it. Run it once to set the phone up, and again whenever the
// phone says a session has expired (sign in on the PC first, see valorant-login.mjs).
//
//   node scripts/valorant-phone-link.mjs            (every saved account)
//   node scripts/valorant-phone-link.mjs main       (just that one)
//
// THE CODE IS THE SESSION. Anyone who photographs it can act as that Riot account until it
// expires. So it exists only on this screen: the page is served from memory to 127.0.0.1 at an
// unguessable address, nothing is written to disk or sent anywhere, and it stops after five
// minutes, or as soon as you press Done.

import http from 'node:http';
import crypto from 'node:crypto';
import { loadSessions, openInDefaultBrowser } from './valorant-lib.mjs';
import { qrSvg } from './qr.mjs';

const SCRIPT_NAME = 'valorant-iphone-store'; // the file's name inside Scriptable
const OPEN_FOR_MS = 5 * 60 * 1000;

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// Only the two cookies known to matter (see SESSION_COOKIE_NAMES in valorant-lib.mjs): every extra
// character makes the squares smaller and the code harder to scan.
function phoneLink(label, session){
  const q = { scriptName: SCRIPT_NAME, label, ssid: session.ssid };
  if (session.clid) q.clid = session.clid;
  return 'scriptable:///run?' + Object.entries(q).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

function page(accounts, token){
  const cards = accounts.map(([label, session], i) => `
    <section${i ? ' hidden' : ''}>
      <h1>${esc(label)}${accounts.length > 1 ? ` <small>${i + 1} of ${accounts.length}</small>` : ''}</h1>
      <div class="qr">${qrSvg(phoneLink(label, session))}</div>
    </section>`).join('');
  return `<!DOCTYPE html><html lang="en"><meta charset="utf-8"><title>Send to iPhone</title>
<style>
  body{font:16px/1.5 system-ui,sans-serif;background:#0f1923;color:#ece8e1;margin:0;padding:20px;text-align:center}
  h1{font-size:20px;margin:0 0 12px} small{font-weight:400;opacity:.7}
  .qr{background:#fff;padding:8px;border-radius:8px;width:min(88vw,calc(100vh - 230px));min-width:320px;margin:0 auto}
  .qr svg{display:block;width:100%;height:auto}
  p{max-width:60ch;margin:12px auto} button{font:inherit;padding:8px 20px;margin:0 4px;border:0;border-radius:6px;background:#ff4655;color:#0f1923;font-weight:600;cursor:pointer}
</style>
<main>${cards}
<p>Point the iPhone's Camera at the code and tap the Scriptable link. Keep this screen to yourself: the code is your Riot sign-in.</p>
${accounts.length > 1 ? '<button id="next">Next account</button>' : ''}<button id="done">Done</button></main>
<script>
  const cards=[...document.querySelectorAll('section')];let at=0;
  document.getElementById('next')?.addEventListener('click',()=>{cards[at].hidden=true;at=(at+1)%cards.length;cards[at].hidden=false;});
  const finish=()=>{document.querySelector('main').innerHTML='<h1>Done</h1><p>The codes are gone. You can close this tab.</p>';};
  document.getElementById('done').addEventListener('click',()=>{finish();fetch('/${token}/done',{method:'POST'}).catch(()=>{});});
  setTimeout(finish,${OPEN_FOR_MS});
</script></html>`;
}

async function main(){
  const wanted = (process.argv[2] || '').trim();
  const accounts = Object.entries(loadSessions()).filter(([label, s]) => s && s.ssid && (!wanted || label === wanted));
  if (!accounts.length) {
    console.error(wanted ? `No saved session for "${wanted}".` : 'No saved session found. Run `node scripts/valorant-login.mjs` first.');
    process.exitCode = 1;
    return;
  }

  const token = crypto.randomBytes(24).toString('hex');
  const html = page(accounts, token);
  const server = http.createServer((req, res) => {
    const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' };
    if (req.method === 'GET' && req.url === `/${token}`) {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' }).end(html);
    } else if (req.method === 'POST' && req.url === `/${token}/done`) {
      res.writeHead(204, headers).end(() => stop('Done.'));
    } else {
      res.writeHead(404, headers).end();
    }
  });
  const timer = setTimeout(() => stop('Closed after five minutes. Run this again for new codes.'), OPEN_FOR_MS);
  function stop(why){
    clearTimeout(timer);
    console.log(why);
    server.close();
    server.closeAllConnections();
  }

  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const url = `http://127.0.0.1:${server.address().port}/${token}`;
  await openInDefaultBrowser(url);
  // always printed: the OS can accept the request and still open nothing
  console.log(`Scan the code in your browser with your iPhone. If no page opened, go to this address on this PC:\n  ${url}`);
}

main().catch(err => { console.error(err.message); process.exitCode = 1; });
