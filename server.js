const http=require('http'),fs=require('fs'),path=require('path'),crypto=require('crypto');
const {WebSocketServer}=require('ws');
const DIR=process.env.DATA_DIR||__dirname;try{fs.mkdirSync(DIR,{recursive:true})}catch{}
const DB=path.join(DIR,'users.json'),ADMIN=process.env.ADMIN_USER||'Ahmadkraker';
let users=Object.create(null);try{Object.assign(users,JSON.parse(fs.readFileSync(DB)))}catch{}
const RU=(process.env.UPSTASH_REDIS_REST_URL||'').replace(/\/$/,''),RT=process.env.UPSTASH_REDIS_REST_TOKEN||'';
const rcmd=c=>fetch(RU,{method:'POST',headers:{Authorization:'Bearer '+RT,'Content-Type':'application/json'},body:JSON.stringify(c)}).then(r=>r.json());
let busy=0,dirty=0;
function remote(){if(!RU)return;if(busy){dirty=1;return}busy=1;dirty=0;rcmd(['SET','mafia:users',JSON.stringify(users)]).catch(e=>console.error('remote save failed',e.message)).finally(()=>{busy=0;if(dirty)remote()})}
const save=()=>{try{fs.writeFileSync(DB+'.tmp',JSON.stringify(users));fs.renameSync(DB+'.tmp',DB)}catch(e){console.error('save failed',e.message)}remote()};
const sha=t=>crypto.createHash('sha256').update(t).digest('hex');
const tok=u=>{const t=crypto.randomBytes(24).toString('hex');users[u].tk=(users[u].tk||[]).concat(sha(t)).slice(-5);save();return t};
const hash=(p,s)=>crypto.scryptSync(p,s,32).toString('hex');
const mk=(u,p)=>{const s=crypto.randomBytes(8).toString('hex');users[u]={s,h:hash(p,s),tk:(users[u]&&users[u].tk)||[]};save()};
const ready=(async()=>{if(RU){try{const r=await rcmd(['GET','mafia:users']);if(r.result)Object.assign(users,JSON.parse(r.result));console.log('users loaded from Upstash')}catch(e){console.error('FATAL: cannot load users from Upstash',e.message);process.exit(1)}}
if(process.env.ADMIN_PASS)mk(ADMIN,process.env.ADMIN_PASS)})();
const srv=http.createServer((q,r)=>{if(q.url==='/ping')return r.end('ok');r.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});fs.createReadStream(path.join(__dirname,'index.html')).on('error',()=>r.end('index.html not found')).pipe(r)});
const wss=new WebSocketServer({server:srv}),socks=Object.create(null),rooms=Object.create(null),where=Object.create(null),fails=Object.create(null),banned=Object.create(null);
const send=(u,m)=>{const s=socks[u];s&&s.readyState===1&&s.send(JSON.stringify(m))};
const err=(u,e)=>send(u,{t:'err',e});
const MAF=r=>r==='kill'||r==='silence';
const live=R=>R.mem.filter(u=>R.ps[u]&&R.ps[u].alive);
const note=(R,text,to)=>R.chat.push({u:'🎙️ الراوي',text,vis:'all',to});
const sees=(m,p,u)=>m.to?m.to===u:m.vis==='all'||(m.vis==='mafia'&&p&&p.alive&&MAF(p.role))||(m.vis==='dead'&&(!p||!p.alive))||(m.vis==='self'&&m.u===u);
const plist=()=>{const l=Object.keys(users).map(u=>({u,on:!!socks[u]}));Object.keys(socks).forEach(u=>send(u,{t:'pl',l}))};
function abil(R,u){const p=R.ps[u];if(!p)return[];if(R.phase==='gb')return p.out?['take']:[];if(!p.alive)return[];const a=[];
if(R.phase==='night'){const has=r=>live(R).some(x=>R.ps[x].role===r);
if(p.role==='kill'||(p.role==='silence'&&!has('kill')))a.push('kill');if(p.role==='silence'||(p.role==='kill'&&R.hasSil&&!has('silence')))a.push('silence');
if(p.role==='doctor')a.push('protect');if(p.role==='detective')a.push('ask');if(p.role==='sniper'&&!p.shot)a.push('snipe')}
else if(R.phase!=='lobby'&&R.phase!=='over'){if(p.role==='mayor'&&R.rev!==u)a.push('reveal')}
if(R.phase==='vote'||R.phase==='change')a.push('vote');return a}
const spk=R=>['talk','choose','ask'].includes(R.phase)?R.q[R.i]:R.phase==='answer'?R.target:R.phase==='defense'?R.acc:null;
function heard(R,p){if(R.phase==='night')return p&&p.alive&&MAF(p.role)?live(R).filter(x=>MAF(R.ps[x].role)):[];return['talk','ask','answer','defense'].includes(R.phase)?[spk(R)]:[]}
function snap(R,u){const p=R.ps[u],g=R.phase!=='lobby';
return{sp:heard(R,p),turn:g?spk(R)||null:null,target:R.target,acc:R.acc,code:R.code,host:R.host,cfg:R.cfg,phase:R.phase,win:R.win,left:R.end?Math.max(0,(R.end-Date.now())/1000):0,
mem:R.mem.map(x=>({u:x,on:!!socks[x],alive:g?R.ps[x].alive:true,mayor:R.rev===x,sil:g&&!!R.ps[x].silenced})),
me:p?{role:p.role,alive:p.alive,ab:abil(R,u),acted:p.acts,found:p.found}:null,
mates:p&&MAF(p.role)?R.mem.filter(x=>MAF(R.ps[x].role)).map(x=>({u:x,r:R.ps[x].role})):null,
roles:R.phase==='over'?Object.fromEntries(R.mem.map(x=>[x,R.ps[x].role])):null,
chat:R.chat.filter(m=>sees(m,p,u)).slice(-80).map(m=>({u:m.u,text:m.text,x:m.x}))}}
const push=R=>R.mem.forEach(u=>send(u,{t:'room',r:snap(R,u)}));
function go(R,ph,s){clearTimeout(R.t);R.phase=ph;R.end=s?Date.now()+s*1000:0;if(s)R.t=setTimeout(()=>{const f={night:endNight,talk:nextTalk,choose:nextChoose,ask:toAnswer,answer:nextChoose,vote:endVote,defense:startChange,change:r=>endVote(r,1),gb:endGb}[R.phase];f&&f(R);push(R)},s*1000)}
function die(R,u){R.ps[u].alive=false}
function win(R){const a=live(R),m=a.filter(u=>MAF(R.ps[u].role)).length,w=!m?'citizens':m>=a.length-m?'mafia':null;
if(w){R.win=w;go(R,'over');note(R,w==='mafia'?'🕴️ فازت المافيا!':'🏙️ فاز المواطنون!')}return w}
function startNight(R){R.day++;R.mem.forEach(u=>{R.ps[u].acts={};R.ps[u].silenced=0;R.ps[u].found=null});note(R,`🌙 بدأت الليلة ${R.day}. نامت المدينة...`);go(R,'night',R.cfg.t.night)}
function pick(R,k){const t=live(R).filter(u=>abil(R,u).includes(k)).map(u=>R.ps[u].acts[k]);return t.length&&t.every(x=>x&&x===t[0])?t[0]:null}
function endNight(R){const K=pick(R,'kill'),S=pick(R,'silence'),D=pick(R,'protect');
const shots=live(R).filter(u=>abil(R,u).includes('snipe')&&R.ps[u].acts.snipe).map(u=>[u,R.ps[u].acts.snipe]);
if(K&&K!==D){die(R,K);note(R,`🔪 قُتل ${K} هالليلة.`)}else note(R,'ما حدا انقتل هالليلة.');
if(D)note(R,K===D?'💉 حماية الدكتور صح!':'💉 حماية الدكتور غلط.');
for(const[u,t]of shots){R.ps[u].shot=1;die(R,t);if(MAF(R.ps[t].role))note(R,`🎯 القناص أصاب! ${t} كان مافيا وطلع.`);else{die(R,u);note(R,`🎯 القناص أخطأ! ${t} مواطن، طلع هو والقناص ${u} معه.`)}}
if(S&&R.ps[S].alive){R.ps[S].silenced=1;note(R,`🤐 تم تسكيت ${S} لهذا النهار.`)}
R.mem.forEach(u=>{if(R.ps[u].role==='doctor')R.ps[u].lastProt=D||null});
if(!win(R)){note(R,'☀️ طلع النهار. ابدأ النقاش.');R.q=live(R).filter(u=>!R.ps[u].silenced);R.i=-1;nextTalk(R)}}
const ok=(R,u)=>R.ps[u]&&R.ps[u].alive&&!R.ps[u].silenced;
function startVote(R){go(R,'vote',R.cfg.t.vote)}
function nextTalk(R){do R.i++;while(R.i<R.q.length&&!ok(R,R.q[R.i]));if(R.i<R.q.length)return go(R,'talk',50);R.i=-1;R.askEnd=Date.now()+R.cfg.t.talk*1000;nextChoose(R)}
const rest=(R,s)=>Math.max(1,Math.min(s,(R.askEnd-Date.now())/1000));
function nextChoose(R){do R.i++;while(R.i<R.q.length&&!ok(R,R.q[R.i]));if(R.i<R.q.length&&Date.now()<R.askEnd-1000)go(R,'choose',rest(R,30));else startVote(R)}
function toAnswer(R){if(Date.now()>=R.askEnd-1000)return startVote(R);if(ok(R,R.target))go(R,'answer',rest(R,30));else nextChoose(R)}
function startChange(R){live(R).forEach(u=>delete R.ps[u].acts.keep);go(R,'change',R.cfg.t.vote)}
function endVote(R,fin){const c={};live(R).forEach(u=>{const t=R.ps[u].acts.vote;if(t&&R.ps[t].alive)c[t]=(c[t]||0)+(R.rev===u?3:1)});
const e=Object.entries(c).sort((a,b)=>b[1]-a[1]),top=e[0];
const skip=live(R).reduce((n,u)=>n+(R.ps[u].acts.vote===''?(R.rev===u?3:1):0),0);
if(top&&skip>top[1]){note(R,`🗳️ التخطي أكتر (${skip} أصوات)، ما حدا طلع.`);return startNight(R)}
if(!top||(e[1]&&e[1][1]===top[1])){note(R,'🗳️ تعادل بالتصويت، ما حدا طلع.');return startNight(R)}
const u=top[0],p=R.ps[u];if(!fin&&!p.silenced){R.acc=u;note(R,`⚖️ أكتر الأصوات على ${u}، معه ٣٠ ثانية يبرر.`);return go(R,'defense',30)}die(R,u);note(R,`🗳️ طلع ${u} بالتصويت (${top[1]} أصوات)!`);
if(win(R))return;if(p.role==='goodboy'){p.out=1;note(R,'😇 ولد صالح طلع! عنده فرصة ياخد واحد معه.');R.gbT=0;return go(R,'gb',20)}startNight(R)}
function endGb(R){if(R.gbT){die(R,R.gbT);note(R,`😇 ولد صالح أخذ ${R.gbT} معه.`)}R.gbT=0;if(!win(R))startNight(R)}
function leave(U,force,quit){const R=rooms[where[U]];if(!R)return;
const g=R.phase!=='lobby'&&R.phase!=='over';
if(!quit&&R.phase!=='lobby'&&!(R.phase==='over'&&force))return;
const cur=g?spk(R):null,p=R.ps[U];
delete where[U];R.mem=R.mem.filter(x=>x!==U);if(R.v)R.v.delete(U);send(U,{t:'room',r:null});
if(!R.mem.length){clearTimeout(R.t);delete rooms[R.code];return}if(R.host===U)R.host=R.mem[0];
if(g&&p){const was=p.alive;p.alive=false;note(R,`🚪 ${U} خرج من اللعبة.`);
if(was&&!win(R)){if(R.phase==='gb'&&p.out)endGb(R);else if(cur===U)advance(R);else early(R)}}push(R)}
function advance(R){const f={talk:nextTalk,choose:nextChoose,ask:toAnswer,answer:nextChoose,defense:startChange}[R.phase];f&&f(R)}
function start(R){const n=R.mem.length,ro=R.cfg.roles,l=[];
if(n<4)return'لازم ٤ لاعبين على الأقل';if(ro.kill<1)return'لازم مافيا قتل واحدة على الأقل';
for(const k in ro)for(let i=0;i<ro[k];i++)l.push(k);if(l.length>n)return'عدد الأدوار أكبر من عدد اللاعبين';
while(l.length<n)l.push('citizen');l.sort(()=>Math.random()-.5);R.ps={};R.mem.forEach((u,i)=>R.ps[u]={role:l[i],alive:true,acts:{}});
R.day=0;R.hasSil=ro.silence>0;R.acc=R.target=null;R.rev=0;R.win=0;R.chat=[];note(R,'🎭 بدأت اللعبة! كل واحد شاف دوره.');startNight(R)}
const early=R=>{if(R.phase==='night'&&live(R).every(u=>abil(R,u).every(k=>R.ps[u].acts[k]!==undefined))){go(R,R.phase,0);endNight(R)}else if(R.phase==='vote'&&live(R).every(u=>R.ps[u].acts.vote!==undefined)){go(R,R.phase,0);endVote(R)}else if(R.phase==='change'&&live(R).every(u=>R.ps[u].acts.keep)){go(R,R.phase,0);endVote(R,1)}};
function handle(U,m){const R=rooms[where[U]],p=R&&R.ps[U];
switch(m.t){
case'create':{if(R)return;let c;do c=Math.random().toString(36).slice(2,6).toUpperCase();while(rooms[c]);
rooms[c]={code:c,host:U,mem:[U],phase:'lobby',chat:[],ps:{},day:0,cfg:{roles:{kill:1,silence:0,sniper:0,doctor:1,detective:1,goodboy:0,mayor:0},t:{night:45,talk:180,vote:40}}};where[U]=c;return push(rooms[c])}
case'join':{const r=rooms[String(m.code||'').toUpperCase()];if(!r)return err(U,'الغرفة مو موجودة');if(r.phase!=='lobby'&&!r.mem.includes(U))return err(U,'اللعبة بدأت');
if(R&&R!==r){leave(U,1);if(where[U])return err(U,'أنت داخل لعبة شغّالة، ما بتقدر تنتقل')}if(!r.mem.includes(U))r.mem.push(U);where[U]=r.code;return push(r)}
case'invite':if(R&&R.host===U&&users[m.to])send(m.to,{t:'inv',from:U,code:R.code});return;
case'leave':return leave(U,1,1);
case'voice':{if(!R)return;R.v=R.v||new Set();const e=process.env,ice=[{urls:'stun:stun.l.google.com:19302'}];if(e.TURN_URL)ice.push({urls:e.TURN_URL,username:e.TURN_USER,credential:e.TURN_PASS});send(U,{t:'peers',l:[...R.v].filter(x=>x!==U&&socks[x]),ice});R.v.add(U);return}
case'sig':if(R&&R.mem.includes(m.to))send(m.to,{t:'sig',from:U,d:m.d,ice:m.ice});return;
case'turn':{if(!p||spk(R)!==U)return;if(R.phase==='choose'){if(m.a==='vote')nextChoose(R);else if(m.a==='ask'&&m.target!==U&&ok(R,m.target)){R.target=m.target;note(R,`❓ ${U} عنده سؤال لـ ${m.target}`);go(R,'ask',rest(R,30))}else return}else advance(R);return push(R)}
case'logout':{const o=users[U];if(o&&o.tk){o.tk=o.tk.filter(x=>x!==sha(String(m.k||'')));save()}return}
case'cfg':{if(!R||R.host!==U||R.phase!=='lobby')return;const c=R.cfg;
for(const k in c.roles)c.roles[k]=Math.max(0,Math.min(5,+(m.roles||{})[k]||0));
for(const k in c.t)c.t[k]=Math.max(10,Math.min(600,+(m.tm||{})[k]||c.t[k]));return push(R)}
case'start':{if(!R||R.host!==U||R.phase!=='lobby')return;const e=start(R);return e?err(U,e):push(R)}
case'skip':if(R&&R.host===U&&['talk','choose','ask','answer'].includes(R.phase)){startVote(R);push(R)}return;
case'again':if(R&&R.host===U&&R.phase==='over'){R.phase='lobby';R.ps={};R.chat=[];push(R)}return;
case'kick':if(U===ADMIN&&m.u!==ADMIN&&socks[m.u]){const s=socks[m.u];banned[m.u]=Date.now()+60000;s.send(JSON.stringify({t:'kicked'}));delete socks[m.u];gone(m.u,1);s.close();plist()}return;
case'del':{if(U!==ADMIN||!m.u||m.u===ADMIN||!users[m.u])return;const s=socks[m.u];delete users[m.u];save();if(s){s.send(JSON.stringify({t:'kicked'}));delete socks[m.u];gone(m.u,1);s.close()}plist();return}
case'chat':{const x=String(m.text||'').trim().slice(0,200);if(!R||!x)return;let vis='all',xx;
if(R.phase!=='lobby'&&R.phase!=='over'&&p){if(!p.alive){vis='dead';xx=1}else if(R.phase==='night'){if(!MAF(p.role))return;vis='mafia'}else if(p.silenced){vis='self';xx=1}}
R.chat.push({u:U,text:x,vis,x:xx});if(R.chat.length>300)R.chat.splice(0,100);return push(R)}
case'act':{if(!p)return;const k=m.k,t=String(m.target||'');if(k!=='keep'&&!abil(R,U).includes(k))return;
if(k==='reveal'){R.rev=U;note(R,`🎩 ${U} كشف أنه العمدة! تصويته بـ ٣.`);return push(R)}
if(k==='keep'){if(R.phase!=='change')return;p.acts.keep=1;early(R);return push(R)}
if(!abil(R,U).includes(k))return;if(t&&!(R.ps[t]&&R.ps[t].alive))return;if(t===U&&k!=='protect'&&k!=='silence')return;
if(k==='kill'&&t&&MAF(R.ps[t].role))return;if(k==='vote'&&R.phase==='change')p.acts.keep=1;
if(k==='protect'&&t&&t===p.lastProt)return err(U,'ما بتقدر تحمي نفس الشخص مرتين ورا بعض');
if(k==='take'){if(!t)return;R.gbT=t;clearTimeout(R.t);endGb(R);return push(R)}
p.acts[k]=t;if(k==='ask'&&t)p.found=`${t}: ${MAF(R.ps[t].role)?'مافيا':'مو مافيا'}`;
early(R);return push(R)}}}
function gone(U,force){leave(U,force);const R=rooms[where[U]];if(R){if(R.mem.every(x=>!socks[x])){clearTimeout(R.t);R.mem.forEach(x=>delete where[x]);delete rooms[R.code]}else push(R)}}
wss.on('connection',(ws,req)=>{let U=null;ws.live=true;ws.on('pong',()=>ws.live=true);
const ip=String(req.headers['x-forwarded-for']||req.socket.remoteAddress||'').split(',')[0].trim();
ws.on('error',()=>{});
ws.on('message',d=>{try{let m;try{m=JSON.parse(d)}catch{return}if(!m||typeof m!=='object')return;
if(!U){if(m.t!=='login'&&m.t!=='reg'&&m.t!=='resume')return;const u=String(m.u||'').trim().slice(0,16),p=String(m.p||'').slice(0,100),bad=e=>ws.send(JSON.stringify({t:'err',e})),k=ip+'|'+u,fail=e=>{const g=fails[k]||(fails[k]={n:0,until:0});g.n++;g.until=Date.now()+60000;return bad(e)};
let f=fails[k];if(f&&Date.now()>=f.until)f=fails[k]=null;
if(f&&f.n>=5)return bad('محاولات كثيرة، جرّب بعد دقيقة');
if(banned[u]&&Date.now()<banned[u])return bad('تم طردك مؤقتاً، جرّب بعد دقيقة');
if(!u||p.length<4)return m.t==='resume'?bad('انتهت الجلسة'):bad('اسم أو كلمة سر غير صالحة (٤ أحرف على الأقل)');
if(m.t==='reg'){if(users[u]||u===ADMIN)return bad('الاسم مأخوذ');mk(u,p)}
else if(m.t==='resume'){if(!users[u]||!(users[u].tk||[]).includes(sha(p)))return fail('انتهت الجلسة، سجّل دخول من جديد')}
else if(!users[u]||hash(p,users[u].s)!==users[u].h)return fail('الاسم أو كلمة السر غلط');
delete fails[k];
if(socks[u]&&socks[u]!==ws){const o=socks[u];delete socks[u];o.close()}
socks[u]=ws;U=u;send(U,{t:'me',u,admin:u===ADMIN,tk:m.t==='resume'?undefined:tok(u)});plist();const R=rooms[where[u]];R?push(R):0;return}
handle(U,m)}catch(e){console.error('msg error',e)}});
ws.on('close',()=>{if(U&&socks[U]===ws){delete socks[U];gone(U);plist()}})});
setInterval(()=>wss.clients.forEach(w=>{if(!w.live)return w.terminate();w.live=false;w.ping()}),30000);
setInterval(()=>{const n=Date.now();for(const k in fails)if(!fails[k]||n>=fails[k].until)delete fails[k];for(const k in banned)if(n>=banned[k])delete banned[k]},60000);
ready.then(()=>srv.listen(process.env.PORT||3000,()=>console.log('Mafia server up')));
