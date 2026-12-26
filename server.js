const http=require('http');
const GW='http://sprite.internal/v1/gateway/github/mMBE9K8awJ7WMedYPd783w';
async function gh(p){const r=await fetch(GW+p,{headers:{accept:'application/vnd.github+json','user-agent':'hackmas-agent'}});if(!r.ok)throw new Error('GitHub '+r.status);return r.json();}
async function scout(){
  const me=await gh('/user');
  const repos=await gh('/user/repos?sort=updated&per_page=5');
  const q=encodeURIComponent('hackathon agent stars:>50 pushed:>2026-12-01');
  const found=await gh('/search/repositories?q='+q+'&sort=updated&per_page=5');
  return {agent:'Hack-mas Opportunity Scout',owner:me.login,checked_at:new Date().toISOString(),
    recent_repos:repos.map(r=>({name:r.full_name,updated:r.updated_at,url:r.html_url})),
    fresh_hackathon_repos:found.items.map(r=>({name:r.full_name,stars:r.stargazers_count,updated:r.updated_at,url:r.html_url,desc:r.description}))};
}
const page=`<!doctype html><html lang="id"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Hack-mas Opportunity Scout</title>
<style>body{font-family:system-ui;background:#0b1020;color:#e8ecf8;margin:0;padding:24px}main{max-width:760px;margin:auto}h1{font-size:28px}.card{background:#151b33;border:1px solid #2a3560;border-radius:14px;padding:16px;margin:12px 0}a{color:#7dd3fc}button{background:#2563eb;color:#fff;border:0;border-radius:10px;padding:10px 16px;cursor:pointer}.lang{float:right;background:#151b33;border:1px solid #2a3560}</style></head>
<body><main><button class="lang" id="langBtn" onclick="toggleLang()">EN</button><h1>🎄 Hack-mas Opportunity Scout</h1><p id="desc"></p>
<button id="runBtn" onclick="run()"></button><div id="out"></div></main>
<script>
const T={id:{desc:'Agen pribadi di Fly.io Sprite. Ia memakai connector GitHub (kunci tidak pernah masuk Sprite) untuk memantau repo terbaru pemiliknya dan repo hackathon agen yang baru diperbarui.',run:'Jalankan scout',scan:'Memindai…',owner:'Pemilik',checked:'Dicek',fresh:'Repo hackathon segar',recent:'Repo terbaru pemilik',btn:'EN'},
en:{desc:'A personal agent on a Fly.io Sprite. It uses the GitHub connector (keys never enter the Sprite) to watch its owner\\'s latest repos and freshly updated agent hackathon repos.',run:'Run scout',scan:'Scanning…',owner:'Owner',checked:'Checked',fresh:'Fresh hackathon repos',recent:'Owner\\'s latest repos',btn:'ID'}};
let lang=localStorage.getItem('scout-lang')||'id';let data=null;
function apply(){document.documentElement.lang=lang;desc.textContent=T[lang].desc;runBtn.textContent=T[lang].run;langBtn.textContent=T[lang].btn;if(data)render();}
function toggleLang(){lang=lang==='id'?'en':'id';localStorage.setItem('scout-lang',lang);apply();}
function render(){const d=data;out.innerHTML='<div class=card><b>'+T[lang].owner+':</b> '+d.owner+'<br><b>'+T[lang].checked+':</b> '+d.checked_at+'</div>'+
'<div class=card><h3>'+T[lang].fresh+'</h3>'+d.fresh_hackathon_repos.map(r=>'<p><a href="'+r.url+'">'+r.name+'</a> ★'+r.stars+'<br>'+(r.desc||'')+'</p>').join('')+'</div>'+
'<div class=card><h3>'+T[lang].recent+'</h3>'+d.recent_repos.map(r=>'<p><a href="'+r.url+'">'+r.name+'</a></p>').join('')+'</div>';}
async function run(){out.innerHTML='<div class=card>'+T[lang].scan+'</div>';data=await(await fetch('/api/scout')).json();render();}
apply();run();</script></body></html>`;
http.createServer(async(req,res)=>{
  if(req.url==='/api/scout'){try{res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(await scout(),null,2));}catch(e){res.writeHead(502,{'content-type':'application/json'});res.end(JSON.stringify({error:String(e)}));}return;}
  if(req.url==='/health'){res.writeHead(200,{'content-type':'application/json'});res.end('{"ok":true}');return;}
  res.writeHead(200,{'content-type':'text/html; charset=utf-8'});res.end(page);
}).listen(8080,()=>console.log('hackmas-agent on :8080'));
