// Hack-mas Opportunity Scout v2 — a personal agent on a Fly.io Sprite.
// Connectors are auto-discovered from the Sprites gateway
// (GET http://sprite.internal/v1/gateway/list); credentials never enter
// the Sprite. GitHub is connected today; Box/Pinecone/Deepgram hooks
// activate automatically once those connectors are attached.
const http = require('http');
const fs = require('fs');
const path = require('path');

const VERSION = '2.0.0';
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

const page = `<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hack-mas Opportunity Scout</title>
<style>
:root{--bg:#0b1020;--card:#151b33;--line:#2a3560;--text:#e8ecf8;--muted:#9aa7c7;--link:#7dd3fc;--accent:#2563eb;--bar:#38bdf8}
html[data-theme=light]{--bg:#f4f6fc;--card:#ffffff;--line:#d5dcf0;--text:#16203c;--muted:#5a6a8f;--link:#0369a1;--accent:#2563eb;--bar:#0284c7}
*{box-sizing:border-box}body{font-family:system-ui;background:var(--bg);color:var(--text);margin:0;padding:24px;transition:background .2s,color .2s}
main{max-width:820px;margin:auto}h1{font-size:28px;margin:8px 0}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin:12px 0}
a{color:var(--link)}button{background:var(--accent);color:#fff;border:0;border-radius:10px;padding:10px 16px;cursor:pointer}
.tools{float:right;display:flex;gap:8px}.tools button{background:var(--card);color:var(--text);border:1px solid var(--line);padding:8px 12px}
.badge{display:inline-block;border:1px solid var(--line);border-radius:999px;padding:2px 10px;margin:2px 4px 2px 0;font-size:13px;color:var(--muted)}
.badge.on{color:var(--text);border-color:var(--bar)}
.controls{display:flex;flex-wrap:wrap;gap:10px;align-items:center}.controls select,.controls input[type=search]{background:var(--card);color:var(--text);border:1px solid var(--line);border-radius:10px;padding:9px}
.score{float:right;font-weight:700}.bar{height:8px;background:var(--line);border-radius:99px;overflow:hidden;margin:8px 0}
.bar i{display:block;height:100%;background:var(--bar)}.muted{color:var(--muted);font-size:14px}.stats{display:flex;gap:12px;flex-wrap:wrap}
.stats div{flex:1;min-width:120px;text-align:center}.stats b{font-size:24px;display:block}
</style></head>
<body><main>
<div class="tools"><button id="themeBtn" onclick="toggleTheme()">☀</button><button id="langBtn" onclick="toggleLang()">EN</button></div>
<h1>🎄 Hack-mas Opportunity Scout</h1><p id="desc" class="muted"></p>
<div id="conn"></div>
<div class="card controls">
 <button id="runBtn" onclick="run(true)"></button>
 <select id="cat" onchange="render()"></select>
 <label class="muted"><span id="minLbl"></span> <input id="minScore" type="range" min="0" max="90" value="0" oninput="render()"> <b id="minVal">0</b></label>
 <input id="q" type="search" oninput="render()">
</div>
<div id="out"></div></main>
<script>
const T={id:{desc:'Agen pribadi di Fly.io Sprite. Connector ditemukan otomatis lewat gateway Sprites — kunci tidak pernah masuk Sprite. Ia memantau repo pemiliknya dan memindai peluang hackathon/bounty/agen, memberi skor, dan mencatat riwayat tiap pemindaian.',run:'Pindai ulang',scan:'Memindai…',owner:'Pemilik',checked:'Dicek',recent:'Repo terbaru pemilik',btn:'EN',all:'Semua kategori',min:'Skor min',search:'Cari repo…',opps:'Peluang',top:'Skor tertinggi',fresh:'Baru sejak pindaian lalu',runs:'Pindaian tercatat',connected:'Connector terhubung',available:'Partner siap dipasang',history:'Riwayat pindaian',none:'Tidak ada yang cocok dengan filter.'},
en:{desc:'A personal agent on a Fly.io Sprite. Connectors are auto-discovered through the Sprites gateway — keys never enter the Sprite. It watches its owner\\'s repos and scans hackathon/bounty/agent opportunities, scores them, and records every run.',run:'Rescan',scan:'Scanning…',owner:'Owner',checked:'Checked',recent:'Owner\\'s latest repos',btn:'ID',all:'All categories',min:'Min score',search:'Search repos…',opps:'Opportunities',top:'Top score',fresh:'New since last run',runs:'Runs recorded',connected:'Connected connectors',available:'Partners ready to attach',history:'Scan history',none:'Nothing matches the filter.'}};
let lang=localStorage.getItem('scout-lang')||'id';
let theme=localStorage.getItem('scout-theme')||'dark';
let data=null,history=[];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function apply(){document.documentElement.lang=lang;document.documentElement.dataset.theme=theme;
 desc.textContent=T[lang].desc;runBtn.textContent=T[lang].run;langBtn.textContent=T[lang].btn;
 themeBtn.textContent=theme==='dark'?'☀':'☾';minLbl.textContent=T[lang].min;q.placeholder=T[lang].search;
 const cats=['',...new Set((data?.opportunities||[]).flatMap(r=>r.categories))];
 cat.innerHTML=cats.map(c=>'<option value="'+esc(c)+'">'+esc(c||T[lang].all)+'</option>').join('');
 if(data)render();}
function toggleLang(){lang=lang==='id'?'en':'id';localStorage.setItem('scout-lang',lang);apply();}
function toggleTheme(){theme=theme==='dark'?'light':'dark';localStorage.setItem('scout-theme',theme);apply();}
function render(){const d=data,t=T[lang];minVal.textContent=minScore.value;
 conn.innerHTML='<div class=card><b>'+t.connected+':</b> '+d.connectors.connected.map(c=>'<span class="badge on">'+esc(c.provider)+' · '+esc(c.name)+'</span>').join('')+
 '<br><span class=muted>'+t.available+':</span> '+d.connectors.partners_available.map(p=>'<a class=badge href="'+esc(p.setup_url)+'">'+esc(p.provider)+'</a>').join('')+'</div>';
 const list=d.opportunities.filter(r=>(!cat.value||r.categories.includes(cat.value))&&r.score>=+minScore.value&&(!q.value||(r.name+' '+r.desc).toLowerCase().includes(q.value.toLowerCase())));
 out.innerHTML='<div class="card stats"><div><b>'+d.summary.opportunities+'</b>'+t.opps+'</div><div><b>'+d.summary.top_score+'</b>'+t.top+'</div><div><b>'+d.summary.new_since_last+'</b>'+t.fresh+'</div><div><b>'+d.summary.runs_recorded+'</b>'+t.runs+'</div></div>'+
 '<div class=card><b>'+t.owner+':</b> '+esc(d.owner)+' · <b>'+t.checked+':</b> '+esc(d.checked_at)+'</div>'+
 (list.length?list.map(r=>'<div class=card><span class=score>'+r.score+'</span><a href="'+esc(r.url)+'"><b>'+esc(r.name)+'</b></a> ★'+r.stars+' ⑂'+r.forks+(r.language?' · '+esc(r.language):'')+
 '<div class=bar><i style="width:'+r.score+'%"></i></div><div class=muted>'+esc(r.desc)+'</div>'+
 r.categories.map(c=>'<span class=badge>'+esc(c)+'</span>').join('')+r.topics.map(c=>'<span class=badge>'+esc(c)+'</span>').join('')+'</div>').join('')
 :'<div class=card>'+t.none+'</div>')+
 '<div class=card><h3>'+t.history+'</h3>'+history.slice(-7).reverse().map(h=>'<p class=muted>'+esc(h.checked_at)+' · '+h.total+' '+t.opps.toLowerCase()+' · +'+h.new_since_last+'</p>').join('')+'</div>'+
 '<div class=card><h3>'+t.recent+'</h3>'+d.recent_repos.map(r=>'<p><a href="'+esc(r.url)+'">'+esc(r.name)+'</a>'+(r.language?' <span class=muted>'+esc(r.language)+'</span>':'')+'</p>').join('')+'</div>';}
async function run(fresh){out.innerHTML='<div class=card>'+T[lang].scan+'</div>';
 data=await(await fetch('/api/scout'+(fresh?'?fresh=1':''))).json();
 history=await(await fetch('/api/history')).json();apply();}
apply();run(false);</script></body></html>`;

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
