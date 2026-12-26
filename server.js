// Hack-mas Opportunity Scout v3 — a personal agent on a Fly.io Sprite.
// Connectors are auto-discovered from the Sprites gateway
// (GET http://sprite.internal/v1/gateway/list); credentials never enter
// the Sprite. GitHub is connected today; Box/Pinecone/Deepgram hooks
// activate automatically once those connectors are attached.
const http = require('http');
const fs = require('fs');
const path = require('path');

const VERSION = '3.0.0';
const GATEWAY_LIST = 'http://sprite.internal/v1/gateway/list';
const FALLBACK_GITHUB = 'http://sprite.internal/v1/gateway/github/mMBE9K8awJ7WMedYPd783w';
const HISTORY_FILE = path.join(process.env.HOME || __dirname, 'scout-history.json');
const PARTNERS = ['box', 'pinecone', 'deepgram'];
const CACHE_MS = 10 * 60 * 1000;
let cache = { at: 0, data: null };
let connectorsCache = { at: 0, data: null };

async function discoverConnectors() {
  if (Date.now() - connectorsCache.at < CACHE_MS && connectorsCache.data) return connectorsCache.data;
  let out = { connected: [], partners_available: [], gateway: 'unreachable' };
  try {
    const r = await fetch(GATEWAY_LIST, { signal: AbortSignal.timeout(5000) });
    if (!r.ok) throw new Error('gateway ' + r.status);
    const d = await r.json();
    out = {
      gateway: 'sprite.internal',
      connected: (d.connections || []).map(c => ({
        provider: c.provider, name: c.display_name || c.name || c.provider,
        id: c.id || c.connection_id, base: c.gateway_base_url,
      })),
      partners_available: (d.available || [])
        .filter(a => PARTNERS.includes(a.provider))
        .map(a => ({ provider: a.provider, auth_kind: a.auth_kind, setup_url: a.setup_url })),
      available_total: (d.available || []).length,
    };
  } catch (e) { out.error = String(e); }
  connectorsCache = { at: Date.now(), data: out };
  return out;
}

async function githubBase() {
  const c = await discoverConnectors();
  const gh = c.connected.find(x => x.provider === 'github' && x.base);
  return gh ? gh.base : FALLBACK_GITHUB;
}

async function gh(p) {
  const base = await githubBase();
  const r = await fetch(base + p, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'hackmas-agent' }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error('GitHub ' + r.status + ' ' + p);
  return r.json();
}

const CATEGORIES = {
  hackathon: 'hackathon agent',
  bounty: 'bug bounty',
  agents: 'ai agent framework',
  web3: 'web3 hackathon',
};
const KEYWORDS = ['agent', 'hackathon', 'bounty', 'prize', 'reward', 'competition', 'challenge', 'grant'];
const OWNER_LANGS = ['JavaScript', 'TypeScript', 'Python', 'HTML', 'CSS', 'Shell', 'Solidity'];

function scoreRepo(r, now) {
  const text = ((r.description || '') + ' ' + (r.topics || []).join(' ') + ' ' + r.full_name).toLowerCase();
  const ageDays = Math.max(0, (now - Date.parse(r.pushed_at || r.updated_at)) / 86400000);
  const parts = {
    stars: Math.min(30, Math.round(Math.log10((r.stargazers_count || 0) + 1) * 12)),
    freshness: ageDays < 1 ? 25 : ageDays < 3 ? 20 : ageDays < 7 ? 15 : ageDays < 30 ? 8 : 2,
    forks: Math.min(10, Math.round(Math.log10((r.forks_count || 0) + 1) * 6)),
    keywords: Math.min(20, KEYWORDS.filter(k => text.includes(k)).length * 5),
    prize_signal: /\$|prize|reward|usd|usdc/.test(text) ? 10 : 0,
    owner_fit: OWNER_LANGS.includes(r.language) ? 5 : 0,
  };
  return { score: Object.values(parts).reduce((a, b) => a + b, 0), parts };
}

function loadHistory() {
  try { return JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8')); } catch { return []; }
}
function saveHistory(entry) {
  const h = loadHistory();
  h.push(entry);
  try { fs.writeFileSync(HISTORY_FILE, JSON.stringify(h.slice(-50), null, 2)); } catch {}
  return h.slice(-50);
}

async function scout(opts = {}) {
  if (!opts.fresh && cache.data && Date.now() - cache.at < CACHE_MS) return cache.data;
  const now = Date.now();
  const since = new Date(now - 30 * 86400000).toISOString().slice(0, 10);
  const [me, repos, connectors] = await Promise.all([
    gh('/user'),
    gh('/user/repos?sort=updated&per_page=8'),
    discoverConnectors(),
  ]);
  const seen = new Map();
  for (const [cat, q0] of Object.entries(CATEGORIES)) {
    const q = encodeURIComponent(q0 + ' stars:>20 pushed:>' + since);
    try {
      const found = await gh('/search/repositories?q=' + q + '&sort=updated&per_page=8');
      for (const r of found.items || []) {
        if (seen.has(r.full_name)) { seen.get(r.full_name).categories.push(cat); continue; }
        const { score, parts } = scoreRepo(r, now);
        seen.set(r.full_name, {
          name: r.full_name, url: r.html_url, desc: r.description || '',
          stars: r.stargazers_count, forks: r.forks_count, language: r.language,
          topics: (r.topics || []).slice(0, 6), updated: r.pushed_at || r.updated_at,
          categories: [cat], score, score_parts: parts,
        });
      }
    } catch (e) { /* one category failing must not sink the scout */ }
  }
  const opportunities = [...seen.values()].sort((a, b) => b.score - a.score);
  const prev = loadHistory().slice(-1)[0];
  const prevNames = new Set(prev ? (prev.names || prev.top) : []);
  for (const r of opportunities) r.is_new = !prevNames.has(r.name);
  const entry = {
    checked_at: new Date(now).toISOString(),
    total: opportunities.length,
    top: opportunities.slice(0, 10).map(r => r.name),
    names: opportunities.map(r => r.name),
    new_since_last: opportunities.filter(r => !prevNames.has(r.name)).length,
  };
  const history = opts.record === false ? loadHistory() : saveHistory(entry);
  const data = {
    agent: 'Hack-mas Opportunity Scout', version: VERSION, owner: me.login,
    checked_at: entry.checked_at,
    connectors: {
      gateway: connectors.gateway,
      connected: connectors.connected.map(c => ({ provider: c.provider, name: c.name })),
      partners_available: connectors.partners_available,
      available_total: connectors.available_total || null,
    },
    summary: {
      opportunities: opportunities.length,
      top_score: opportunities[0] ? opportunities[0].score : 0,
      new_since_last: entry.new_since_last,
      runs_recorded: history.length,
    },
    opportunities,
    // Back-compat with v1 consumers (daily automation, earlier demo links):
    fresh_hackathon_repos: opportunities.slice(0, 5).map(r => ({ name: r.name, stars: r.stars, updated: r.updated, url: r.url, desc: r.desc, score: r.score })),
    recent_repos: repos.map(r => ({ name: r.full_name, updated: r.updated_at, url: r.html_url, stars: r.stargazers_count, language: r.language })),
  };
  cache = { at: now, data };
  return data;
}

const page = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hack-mas Opportunity Scout 🎄</title>
<meta name="description" content="A personal agent on a Fly.io Sprite hunting hackathons, bounties and agent opportunities.">
<style>
:root{--bg:#070d1f;--bg2:#0d1b3e;--card:rgba(21,27,51,.82);--card2:#1a2347;--line:#2e3c74;--text:#eef1ff;--muted:#a5b1d6;--link:#7dd3fc;--accent:#e11d48;--accent2:#16a34a;--gold:#fbbf24;--bar:#38bdf8;--shadow:0 18px 50px rgba(0,0,0,.45);--glass:rgba(13,20,45,.72)}
html[data-theme=light]{--bg:#eef4ff;--bg2:#dbeafe;--card:rgba(255,255,255,.88);--card2:#ffffff;--line:#c3d2f2;--text:#15224a;--muted:#54648f;--link:#0369a1;--accent:#dc2626;--accent2:#15803d;--gold:#b45309;--bar:#0284c7;--shadow:0 18px 44px rgba(30,58,138,.18);--glass:rgba(255,255,255,.75)}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{font-family:ui-rounded,system-ui,-apple-system,"Segoe UI",sans-serif;background:radial-gradient(1100px 520px at 85% -10%,rgba(225,29,72,.28),transparent 60%),radial-gradient(900px 500px at -10% 10%,rgba(22,163,74,.25),transparent 55%),linear-gradient(180deg,var(--bg2),var(--bg) 340px);color:var(--text);margin:0;padding:0 18px 56px;min-height:100vh;transition:background .3s,color .3s;overflow-x:hidden}
#snow{position:fixed;inset:0;pointer-events:none;z-index:1}
main{max-width:900px;margin:auto;position:relative;z-index:2}
a{color:var(--link);text-decoration:none}a:hover{text-decoration:underline}
button{font:inherit;cursor:pointer}
:focus-visible{outline:3px solid var(--gold);outline-offset:2px;border-radius:8px}
/* string lights */
#lights{display:flex;justify-content:space-between;max-width:900px;margin:0 auto;padding:0 4px;position:relative;z-index:2}
#lights::before{content:"";position:absolute;left:0;right:0;top:0;height:14px;border-top:2px solid rgba(120,140,200,.55);border-radius:50%}
.bulb{width:11px;height:11px;border-radius:50% 50% 50% 50%/60% 60% 40% 40%;margin-top:9px;position:relative;animation:twinkle 1.6s ease-in-out infinite alternate}
.bulb::before{content:"";position:absolute;top:-7px;left:3px;width:5px;height:7px;background:#334155;border-radius:2px}
@keyframes twinkle{from{opacity:.45;filter:brightness(.8)}to{opacity:1;filter:brightness(1.5) drop-shadow(0 0 7px currentColor)}}
/* hero */
.hero{text-align:center;padding:26px 10px 8px;position:relative}
.tree{font-size:64px;line-height:1;display:inline-block;animation:sway 4s ease-in-out infinite;transform-origin:50% 90%;filter:drop-shadow(0 10px 22px rgba(22,163,74,.45))}
@keyframes sway{0%,100%{transform:rotate(-2.4deg)}50%{transform:rotate(2.4deg)}}
h1{font-size:clamp(30px,6vw,46px);margin:10px 0 6px;letter-spacing:-.02em;background:linear-gradient(92deg,#fda4af,#fbbf24 38%,#4ade80 68%,#7dd3fc);-webkit-background-clip:text;background-clip:text;color:transparent}
.tagline{color:var(--muted);max-width:640px;margin:0 auto;font-size:16px;line-height:1.55}
.tools{display:flex;gap:8px;justify-content:center;margin:18px 0 4px;flex-wrap:wrap}
.tools button{background:var(--glass);color:var(--text);border:1px solid var(--line);border-radius:999px;padding:9px 16px;backdrop-filter:blur(8px);transition:transform .15s,border-color .15s}
.tools button:hover{transform:translateY(-2px);border-color:var(--gold)}
.tools button[aria-pressed=true]{background:repeating-linear-gradient(45deg,#b91c1c 0 10px,#15803d 10px 20px,#facc15 20px 26px);color:#fff;font-weight:700;text-shadow:0 1px 3px rgba(0,0,0,.6)}
.count{display:inline-flex;gap:14px;margin-top:16px;background:var(--glass);border:1px dashed var(--gold);border-radius:16px;padding:10px 20px;backdrop-filter:blur(8px)}
.count div{text-align:center;min-width:52px}.count b{font-size:24px;display:block;font-variant-numeric:tabular-nums}.count span{font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.08em}
.countLbl{color:var(--muted);font-size:13px;margin-top:8px}
/* cards & controls */
.card{background:var(--card);border:1px solid var(--line);border-radius:18px;padding:18px;margin:14px 0;box-shadow:var(--shadow);backdrop-filter:blur(10px)}
.controls{position:sticky;top:10px;z-index:5;display:flex;flex-wrap:wrap;gap:10px;align-items:center;background:var(--glass)}
.controls select,.controls input[type=search]{background:var(--card2);color:var(--text);border:1px solid var(--line);border-radius:12px;padding:10px}
.controls input[type=search]{flex:1;min-width:140px}
#runBtn{background:linear-gradient(135deg,var(--accent),#9f1239);color:#fff;border:0;border-radius:12px;padding:11px 20px;font-weight:700;box-shadow:0 8px 22px rgba(225,29,72,.4);transition:transform .15s}
#runBtn:hover{transform:translateY(-2px) scale(1.02)}#runBtn:active{transform:scale(.97)}
#runBtn:disabled{opacity:.6;cursor:wait}
input[type=range]{accent-color:var(--accent)}
.check{display:inline-flex;gap:6px;align-items:center;color:var(--muted);font-size:14px}
.check input{accent-color:var(--accent2);width:17px;height:17px}
.badge{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 10px;margin:2px 4px 2px 0;font-size:12.5px;color:var(--muted)}
.badge.on{color:var(--text);border-color:var(--accent2);background:rgba(22,163,74,.14)}
.badge.new{color:#fff;background:var(--accent);border-color:var(--accent);font-weight:700;animation:pulse 1.4s ease-in-out infinite}
@keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.12)}}
.cat-hackathon{border-color:#f59e0b;color:#f59e0b}.cat-bounty{border-color:#e11d48;color:#fb7185}
.cat-agents{border-color:#38bdf8;color:#38bdf8}.cat-web3{border-color:#a78bfa;color:#a78bfa}
.muted{color:var(--muted);font-size:14px;line-height:1.5}
.stats{display:flex;gap:12px;flex-wrap:wrap;text-align:center}
.stats div{flex:1;min-width:120px}.stats b{font-size:30px;display:block;font-variant-numeric:tabular-nums}
.stats .ico{font-size:20px;display:block}
/* opportunity cards */
.opp{position:relative;overflow:hidden;opacity:0;transform:translateY(22px);transition:opacity .5s,transform .5s,border-color .2s;transform-style:preserve-3d;will-change:transform}
.opp.in{opacity:1;transform:translateY(0)}
.opp:hover{border-color:var(--gold)}
.opp::before{content:"";position:absolute;inset:0 0 auto 0;height:5px;background:repeating-linear-gradient(90deg,#dc2626 0 18px,#f8fafc 18px 26px,#16a34a 26px 44px,#f8fafc 44px 52px)}
.opp .head{display:flex;gap:14px;align-items:flex-start}
.opp .grow{flex:1;min-width:0}
.opp .name{font-size:18px;font-weight:750;word-break:break-word}
.rank{position:absolute;top:14px;right:16px;font-size:22px;filter:drop-shadow(0 4px 8px rgba(0,0,0,.35))}
.meta{color:var(--muted);font-size:13.5px;margin:4px 0}
.verdict{font-weight:700}
.v-hot{color:#fb7185}.v-warm{color:#fbbf24}.v-mild{color:#7dd3fc}.v-cold{color:#a5b4fc}
.ring{flex:none;width:66px;height:66px;position:relative}
.ring svg{transform:rotate(-90deg)}
.ring .track{stroke:var(--line)}.ring .prog{stroke:url(#grad);stroke-linecap:round;transition:stroke-dashoffset 1s ease}
.ring b{position:absolute;inset:0;display:grid;place-items:center;font-size:19px}
.opp .acts{display:flex;gap:8px;margin-top:10px;flex-wrap:wrap}
.opp .acts button,.opp .acts a{background:var(--card2);color:var(--text);border:1px solid var(--line);border-radius:10px;padding:7px 13px;font-size:13.5px}
.opp .acts button:hover,.opp .acts a:hover{border-color:var(--gold);text-decoration:none}
.breakdown{display:none;margin-top:12px;border-top:1px dashed var(--line);padding-top:12px}
.breakdown.open{display:block;animation:fade .35s}
@keyframes fade{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
.brow{display:grid;grid-template-columns:130px 1fr 44px;gap:10px;align-items:center;font-size:13px;color:var(--muted);margin:6px 0}
.brow .bar{height:9px;background:var(--line);border-radius:99px;overflow:hidden}
.brow .bar i{display:block;height:100%;width:0;border-radius:99px;background:linear-gradient(90deg,var(--accent2),var(--gold),var(--accent));transition:width .8s ease}
.brow b{color:var(--text);text-align:right;font-variant-numeric:tabular-nums}
/* skeleton */
.skel{height:118px;border-radius:18px;margin:14px 0;background:linear-gradient(100deg,var(--card) 40%,var(--card2) 50%,var(--card) 60%);background-size:200% 100%;animation:shimmer 1.2s infinite linear;border:1px solid var(--line)}
@keyframes shimmer{to{background-position:-200% 0}}
.hist{display:flex;align-items:flex-end;gap:5px;height:64px;margin-top:10px}
.hist i{flex:1;background:linear-gradient(180deg,var(--gold),var(--accent));border-radius:5px 5px 0 0;min-height:6px;transition:height .6s}
footer{text-align:center;color:var(--muted);font-size:13px;margin-top:30px;line-height:1.7}
.confetti{position:fixed;top:-14px;z-index:50;pointer-events:none;border-radius:2px}
/* 🧶 Ugliest Sweater mode */
html.sweater body{background:repeating-linear-gradient(0deg,#7f1d1d 0 46px,#14532d 46px 92px,#713f12 92px 110px)}
html.sweater h1{background:none;color:#fef08a;text-shadow:3px 3px 0 #dc2626,-2px -2px 0 #16a34a;transform:rotate(-1.6deg)}
html.sweater .card{border:4px dashed #facc15;border-radius:34px 6px 34px 6px;background:repeating-linear-gradient(45deg,rgba(185,28,28,.88) 0 26px,rgba(21,128,61,.88) 26px 52px,rgba(120,53,15,.9) 52px 64px);color:#fff8e1}
html.sweater .card .muted,html.sweater .meta,html.sweater .brow{color:#fef9c3}
html.sweater .opp:nth-child(odd){transform:rotate(-1.1deg)}html.sweater .opp:nth-child(even){transform:rotate(1deg)}
html.sweater .opp.in:nth-child(odd){transform:rotate(-1.1deg)}html.sweater .opp.in:nth-child(even){transform:rotate(1deg)}
html.sweater .badge{background:#fef08a;color:#7f1d1d;border-color:#7f1d1d;font-weight:700}
html.sweater a{color:#fde68a}
html.sweater .tree{animation:sway .7s ease-in-out infinite}
html.sweater .controls{position:static}
@media(max-width:560px){.brow{grid-template-columns:96px 1fr 40px}.count{gap:8px;padding:10px 12px}.count div{min-width:44px}}
@media(prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}.opp{opacity:1;transform:none}}
</style></head>
<body>
<canvas id="snow" aria-hidden="true"></canvas>
<div id="lights" aria-hidden="true"></div>
<main>
<header class="hero">
 <span class="tree" aria-hidden="true">🎄</span>
 <h1>Hack-mas Opportunity Scout</h1>
 <p class="tagline" id="desc"></p>
 <div class="tools">
  <button id="sweaterBtn" onclick="toggleSweater()" aria-pressed="false">🧶 <span id="sweaterLbl"></span></button>
  <button id="themeBtn" onclick="toggleTheme()"></button>
  <button id="langBtn" onclick="toggleLang()"></button>
 </div>
 <div class="count" role="timer" aria-label="countdown">
  <div><b id="cdD">–</b><span id="cdDl"></span></div>
  <div><b id="cdH">–</b><span id="cdHl"></span></div>
  <div><b id="cdM">–</b><span id="cdMl"></span></div>
  <div><b id="cdS">–</b><span id="cdSl"></span></div>
 </div>
 <div class="countLbl" id="countLbl"></div>
</header>
<div id="conn"></div>
<div class="card controls">
 <button id="runBtn" onclick="run(true)"></button>
 <select id="cat" onchange="render()" aria-label="category"></select>
 <select id="sort" onchange="render()" aria-label="sort"></select>
 <label class="check"><span id="minLbl"></span><input id="minScore" type="range" min="0" max="90" value="0" oninput="render()"><b id="minVal">0</b></label>
 <label class="check"><input id="onlyNew" type="checkbox" onchange="render()"><span id="newLbl"></span></label>
 <input id="q" type="search" oninput="render()">
</div>
<div id="out" aria-live="polite"></div>
<footer id="foot"></footer>
</main>
<svg width="0" height="0" aria-hidden="true"><defs><linearGradient id="grad" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#16a34a"/><stop offset=".55" stop-color="#fbbf24"/><stop offset="1" stop-color="#e11d48"/></linearGradient></defs></svg>
<script>
const T={id:{desc:'Agen pribadi yang tinggal di Fly.io Sprite dan berburu peluang: hackathon, bounty, framework agen, dan event web3. Connector ditemukan otomatis lewat gateway Sprites — kunci tidak pernah masuk Sprite.',run:'🎁 Pindai ulang',scan:'Memindai…',owner:'Pemilik',checked:'Dicek',recent:'Repo terbaru pemilik',btn:'🇬🇧 EN',themeDark:'☀️ Terang',themeLight:'🌙 Gelap',sweater:'Mode Sweater',all:'Semua kategori',min:'Skor min',search:'Cari repo…',opps:'Peluang',top:'Skor tertinggi',fresh:'Baru sejak pindaian lalu',runs:'Pindaian tercatat',connected:'Connector terhubung',available:'Partner siap dipasang',history:'Riwayat pindaian',none:'Tidak ada yang cocok dengan filter. Coba longgarkan, jangan sampai peluangnya kedinginan. 🥶',newOnly:'Baru saja',newBadge:'BARU',sortScore:'Urut: skor',sortStars:'Urut: bintang',sortFresh:'Urut: terbaru',sortName:'Urut: nama',why:'Kenapa skor ini?',visit:'Buka repo ↗',copy:'Salin tautan',copied:'Tersalin ✓',ago:'lalu',today:'hari ini',d:'hari',h:'jam',m:'mnt',s:'dtk',count:'menuju batas submit Hack-mas (1 Jan tengah malam PST)',countDone:'Hack-mas sudah tutup — terima kasih sudah berburu! 🎄',foot:'Dibangun selama Fly.io Hack-mas 2026 · jalan di Sprite · connector GitHub lewat gateway, kunci tidak pernah masuk Sprite · tanpa resource luar',parts:{stars:'Bintang',freshness:'Kesegaran',forks:'Fork',keywords:'Kata kunci peluang',prize_signal:'Sinyal hadiah',owner_fit:'Cocok stack pemilik'},verdicts:['☕ Cokelat panas — sikat!','🔥 Hangat — layak dikejar','🧣 Lumayan — pantau dulu','❄️ Tertimbun salju — lewati']},
en:{desc:'A personal agent living on a Fly.io Sprite, hunting opportunities: hackathons, bounties, agent frameworks and web3 events. Connectors are auto-discovered through the Sprites gateway — keys never enter the Sprite.',run:'🎁 Rescan',scan:'Scanning…',owner:'Owner',checked:'Checked',recent:"Owner's latest repos",btn:'🇮🇩 ID',themeDark:'☀️ Light',themeLight:'🌙 Dark',sweater:'Sweater mode',all:'All categories',min:'Min score',search:'Search repos…',opps:'Opportunities',top:'Top score',fresh:'New since last run',runs:'Runs recorded',connected:'Connected connectors',available:'Partners ready to attach',history:'Scan history',none:'Nothing matches the filter. Loosen it before the opportunity freezes. 🥶',newOnly:'New only',newBadge:'NEW',sortScore:'Sort: score',sortStars:'Sort: stars',sortFresh:'Sort: freshest',sortName:'Sort: name',why:'Why this score?',visit:'Open repo ↗',copy:'Copy link',copied:'Copied ✓',ago:'ago',today:'today',d:'days',h:'hrs',m:'min',s:'sec',count:'until Hack-mas submissions close (Jan 1, midnight PST)',countDone:'Hack-mas has closed — thanks for hunting! 🎄',foot:'Built during Fly.io Hack-mas 2026 · runs on a Sprite · GitHub connector via gateway, keys never enter the Sprite · zero external resources',parts:{stars:'Stars',freshness:'Freshness',forks:'Forks',keywords:'Opportunity keywords',prize_signal:'Prize signal',owner_fit:"Owner stack fit"},verdicts:['☕ Hot cocoa — go get it!','🔥 Warm — worth chasing','🧣 Lukewarm — keep watching','❄️ Snowed under — skip']}};
const MAXP={stars:30,freshness:25,forks:10,keywords:20,prize_signal:10,owner_fit:5};
let lang=localStorage.getItem('scout-lang')||'id';
let theme=localStorage.getItem('scout-theme')||'dark';
let sweater=localStorage.getItem('scout-sweater')==='1';
let data=null,history=[];
const $=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
/* string lights */
(function(){const cols=['#f87171','#fbbf24','#4ade80','#38bdf8','#e879f9'];let h='';for(let i=0;i<26;i++){const c=cols[i%5];h+='<span class=bulb style="background:'+c+';color:'+c+';animation-delay:'+(i*0.13)+'s"></span>';}$('lights').innerHTML=h;})();
/* snow */
(function(){if(reduced)return;const cv=$('snow'),ctx=cv.getContext('2d');let W,H,flakes=[];
function size(){W=cv.width=innerWidth;H=cv.height=innerHeight;const n=Math.min(90,Math.floor(W/14));flakes=Array.from({length:n},()=>({x:Math.random()*W,y:Math.random()*H,r:1+Math.random()*2.6,s:.35+Math.random()*1.1,ph:Math.random()*6.28}));}
size();addEventListener('resize',size);
(function tick(t){requestAnimationFrame(tick);if(document.hidden)return;ctx.clearRect(0,0,W,H);ctx.fillStyle=theme==='dark'?'rgba(255,255,255,.85)':'rgba(100,140,220,.55)';
for(const f of flakes){f.y+=f.s;f.x+=Math.sin(t/900+f.ph)*.35;if(f.y>H+4){f.y=-4;f.x=Math.random()*W;}ctx.beginPath();ctx.arc(f.x,f.y,f.r,0,6.29);ctx.fill();}})(0);})();
/* countdown to Jan 1 midnight PST = Jan 2 08:00 UTC */
const DEADLINE=Date.parse('2027-01-02T08:00:00Z');
function tickCount(){const t=T[lang];let ms=DEADLINE-Date.now();
$('cdDl').textContent=t.d;$('cdHl').textContent=t.h;$('cdMl').textContent=t.m;$('cdSl').textContent=t.s;
if(ms<=0){$('cdD').textContent=$('cdH').textContent=$('cdM').textContent=$('cdS').textContent='0';$('countLbl').textContent=t.countDone;return;}
const s=Math.floor(ms/1000);$('cdD').textContent=Math.floor(s/86400);$('cdH').textContent=String(Math.floor(s/3600)%24).padStart(2,'0');
$('cdM').textContent=String(Math.floor(s/60)%60).padStart(2,'0');$('cdS').textContent=String(s%60).padStart(2,'0');
$('countLbl').textContent='⏳ '+t.count;}
setInterval(tickCount,1000);
function confetti(){if(reduced)return;const cols=['#dc2626','#16a34a','#fbbf24','#38bdf8','#f8fafc'];
for(let i=0;i<42;i++){const el=document.createElement('div');el.className='confetti';const sz=5+Math.random()*7;
el.style.cssText='left:'+(Math.random()*100)+'vw;width:'+sz+'px;height:'+(sz*1.7)+'px;background:'+cols[i%5];
document.body.appendChild(el);el.animate([{transform:'translateY(0) rotate(0)',opacity:1},{transform:'translateY('+(innerHeight+60)+'px) rotate('+(360+Math.random()*540)+'deg)',opacity:.85}],{duration:1700+Math.random()*1400,easing:'cubic-bezier(.2,.7,.4,1)'}).onfinish=()=>el.remove();}}
function apply(){const t=T[lang];document.documentElement.lang=lang;document.documentElement.dataset.theme=theme;
document.documentElement.classList.toggle('sweater',sweater);
$('desc').textContent=t.desc;$('runBtn').textContent=t.run;$('langBtn').textContent=t.btn;
$('themeBtn').textContent=theme==='dark'?t.themeDark:t.themeLight;
$('sweaterLbl').textContent=t.sweater;$('sweaterBtn').setAttribute('aria-pressed',sweater);
$('minLbl').textContent=t.min;$('newLbl').textContent=t.newOnly;$('q').placeholder=t.search;$('foot').textContent=t.foot;
const curCat=$('cat').value,curSort=$('sort').value||'score';
const cats=['',...new Set((data?.opportunities||[]).flatMap(r=>r.categories))];
$('cat').innerHTML=cats.map(c=>'<option value="'+esc(c)+'">'+esc(c||t.all)+'</option>').join('');$('cat').value=curCat;
$('sort').innerHTML=[['score',t.sortScore],['stars',t.sortStars],['fresh',t.sortFresh],['name',t.sortName]].map(o=>'<option value="'+o[0]+'">'+o[1]+'</option>').join('');$('sort').value=curSort;
tickCount();if(data)render();}
function toggleLang(){lang=lang==='id'?'en':'id';localStorage.setItem('scout-lang',lang);apply();}
function toggleTheme(){theme=theme==='dark'?'light':'dark';localStorage.setItem('scout-theme',theme);apply();}
function toggleSweater(){sweater=!sweater;localStorage.setItem('scout-sweater',sweater?'1':'0');apply();if(sweater)confetti();}
function verdict(score){const t=T[lang];return score>=70?[t.verdicts[0],'v-hot']:score>=50?[t.verdicts[1],'v-warm']:score>=35?[t.verdicts[2],'v-mild']:[t.verdicts[3],'v-cold'];}
function ago(iso){const t=T[lang],days=Math.floor((Date.now()-Date.parse(iso))/86400000);return days<=0?t.today:days+' '+t.d+' '+t.ago;}
function countUp(el,to){if(reduced){el.textContent=to;return;}const t0=performance.now();
(function step(now){const p=Math.min(1,(now-t0)/800);el.textContent=Math.round(to*(1-Math.pow(1-p,3)));if(p<1)requestAnimationFrame(step);})(t0);}
const io=('IntersectionObserver'in window&&!reduced)?new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target);}}),{threshold:.08}):null;
function render(){const d=data,t=T[lang];$('minVal').textContent=$('minScore').value;
$('conn').innerHTML='<div class=card><b>🔌 '+t.connected+':</b> '+d.connectors.connected.map(c=>'<span class="badge on">✓ '+esc(c.provider)+' · '+esc(c.name)+'</span>').join('')+
'<br><span class=muted>'+t.available+':</span> '+d.connectors.partners_available.map(p=>'<a class=badge href="'+esc(p.setup_url)+'">＋ '+esc(p.provider)+'</a>').join('')+'</div>';
let list=d.opportunities.filter(r=>(!$('cat').value||r.categories.includes($('cat').value))&&r.score>=+$('minScore').value&&(!$('onlyNew').checked||r.is_new)&&(!$('q').value||(r.name+' '+r.desc+' '+(r.topics||[]).join(' ')).toLowerCase().includes($('q').value.toLowerCase())));
const by={score:(a,b)=>b.score-a.score,stars:(a,b)=>b.stars-a.stars,fresh:(a,b)=>Date.parse(b.updated)-Date.parse(a.updated),name:(a,b)=>a.name.localeCompare(b.name)};
list=[...list].sort(by[$('sort').value]||by.score);
const medals=['🥇','🥈','🥉'];
const maxHist=Math.max(1,...history.map(h=>h.total||0));
$('out').innerHTML='<div class="card stats">'+
[['🎁',d.summary.opportunities,t.opps],['🏆',d.summary.top_score,t.top],['✨',d.summary.new_since_last,t.fresh],['🛷',d.summary.runs_recorded,t.runs]]
.map(s=>'<div><span class=ico>'+s[0]+'</span><b data-count="'+s[1]+'">0</b>'+s[2]+'</div>').join('')+'</div>'+
'<div class=card><b>'+t.owner+':</b> '+esc(d.owner)+' · <b>'+t.checked+':</b> '+esc(new Date(d.checked_at).toLocaleString(lang==='id'?'id-ID':'en-US'))+' · v'+esc(d.version)+'</div>'+
(list.length?list.map((r,i)=>{const v=verdict(r.score),C=163.36,off=C*(1-Math.min(100,r.score)/100);
return '<article class="card opp">'+(i<3?'<span class=rank>'+medals[i]+'</span>':'')+
'<div class=head><div class=ring><svg width="66" height="66"><circle class=track cx="33" cy="33" r="26" fill="none" stroke-width="7"/><circle class=prog cx="33" cy="33" r="26" fill="none" stroke-width="7" stroke-dasharray="'+C+'" stroke-dashoffset="'+C+'" data-off="'+off+'"/></svg><b>'+r.score+'</b></div>'+
'<div class=grow><a class=name href="'+esc(r.url)+'" target="_blank" rel="noopener">'+esc(r.name)+'</a>'+(r.is_new?' <span class="badge new">'+t.newBadge+'</span>':'')+
'<div class=meta>★ '+r.stars.toLocaleString()+' · ⑂ '+r.forks+(r.language?' · '+esc(r.language):'')+' · 🕐 '+ago(r.updated)+' · <span class="verdict '+v[1]+'">'+v[0]+'</span></div>'+
'<div class=muted>'+esc(r.desc)+'</div><div style="margin-top:7px">'+
r.categories.map(c=>'<span class="badge cat-'+esc(c)+'">'+esc(c)+'</span>').join('')+(r.topics||[]).map(c=>'<span class=badge>'+esc(c)+'</span>').join('')+'</div>'+
'<div class=acts><a href="'+esc(r.url)+'" target="_blank" rel="noopener">'+t.visit+'</a><button onclick="copyLink(this,\\''+esc(r.url)+'\\')">'+t.copy+'</button><button aria-expanded="false" onclick="toggleWhy(this)">'+t.why+'</button></div>'+
'<div class=breakdown>'+Object.keys(MAXP).map(k=>{const val=(r.score_parts||{})[k]||0;return '<div class=brow><span>'+t.parts[k]+'</span><span class=bar><i data-w="'+Math.round(val/MAXP[k]*100)+'"></i></span><b>'+val+'/'+MAXP[k]+'</b></div>';}).join('')+'</div>'+
'</div></div></article>';}).join('')
:'<div class=card>'+t.none+'</div>')+
'<div class=card><h3>📈 '+t.history+'</h3><div class=hist>'+history.slice(-24).map(h=>'<i style="height:'+Math.max(8,Math.round((h.total||0)/maxHist*100))+'%" title="'+esc(h.checked_at)+' · '+h.total+'"></i>').join('')+'</div>'+
history.slice(-5).reverse().map(h=>'<p class=muted>'+esc(new Date(h.checked_at).toLocaleString(lang==='id'?'id-ID':'en-US'))+' · '+h.total+' '+t.opps.toLowerCase()+' · +'+h.new_since_last+' ✨</p>').join('')+'</div>'+
'<div class=card><h3>🧑‍💻 '+t.recent+'</h3>'+d.recent_repos.map(r=>'<p><a href="'+esc(r.url)+'" target="_blank" rel="noopener">'+esc(r.name)+'</a>'+(r.language?' <span class=muted>'+esc(r.language)+'</span>':'')+'</p>').join('')+'</div>';
document.querySelectorAll('[data-count]').forEach(el=>countUp(el,+el.dataset.count));
document.querySelectorAll('.opp').forEach((el,i)=>{el.style.transitionDelay=Math.min(i*55,440)+'ms';
if(io)io.observe(el);else el.classList.add('in');
const prog=el.querySelector('.prog');requestAnimationFrame(()=>requestAnimationFrame(()=>{prog.style.strokeDashoffset=prog.dataset.off;}));});
if(matchMedia('(hover:hover) and (pointer:fine)').matches&&!reduced){
document.querySelectorAll('.opp').forEach(el=>{el.addEventListener('mousemove',e=>{if(sweater)return;const r=el.getBoundingClientRect();
const x=(e.clientX-r.left)/r.width-.5,y=(e.clientY-r.top)/r.height-.5;
el.style.transform='perspective(900px) rotateX('+(-y*4)+'deg) rotateY('+(x*4)+'deg) translateY(-2px)';});
el.addEventListener('mouseleave',()=>{el.style.transform='';});});}}
function toggleWhy(btn){const bd=btn.closest('.opp').querySelector('.breakdown');const open=bd.classList.toggle('open');
btn.setAttribute('aria-expanded',open);
if(open)bd.querySelectorAll('.bar i').forEach(i=>requestAnimationFrame(()=>{i.style.width=i.dataset.w+'%';}));}
async function copyLink(btn,url){try{await navigator.clipboard.writeText(url);}catch(e){const ta=document.createElement('textarea');ta.value=url;document.body.appendChild(ta);ta.select();document.execCommand('copy');ta.remove();}
const old=btn.textContent;btn.textContent=T[lang].copied;setTimeout(()=>btn.textContent=old,1600);}
async function run(fresh){const btn=$('runBtn');btn.disabled=true;btn.textContent='🛷 '+T[lang].scan;
if(!data)$('out').innerHTML='<div class=skel></div><div class=skel></div><div class=skel></div>';
try{data=await(await fetch('/api/scout'+(fresh?'?fresh=1':''))).json();
history=await(await fetch('/api/history')).json();apply();if(fresh)confetti();}
finally{btn.disabled=false;btn.textContent=T[lang].run;}}
apply();run(false);
</script></body></html>`;

http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const json = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj, null, 2)); };
  try {
    if (u.pathname === '/api/scout') return json(200, await scout({ fresh: u.searchParams.get('fresh') === '1' }));
    if (u.pathname === '/api/history') return json(200, loadHistory());
    if (u.pathname === '/api/connectors') return json(200, await discoverConnectors());
    if (u.pathname === '/health') {
      const c = await discoverConnectors();
      return json(200, { ok: true, version: VERSION, connectors: c.connected.map(x => x.provider) });
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(page);
  } catch (e) { json(502, { error: String(e) }); }
}).listen(8080, () => console.log('hackmas-agent v' + VERSION + ' on :8080'));
