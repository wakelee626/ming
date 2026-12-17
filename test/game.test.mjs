import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,mkdir,writeFile,readFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {initial,validateAction,validateRequest,simulate,settle,validateResult,parseAiJson,chat,applyChat,applyOffice,applyArmy,applyRivalAction,applyPolicy,applyAssignment,applyExam,applyProvinceAction,initialFactions,testAiConnectivity,officeDuties,eventForSeason,triggeredEvent,TOKEN_BUDGET,TURN_TOKEN_COST} from '../engine.mjs';
import {createGameServer,validateAiBaseUrl} from '../server.mjs';
const action=s=>({gameId:s.id,revision:s.revision,requestId:crypto.randomUUID(),mode:'ai',decree:'例行朝议'});
const result=()=>({title:'赈济奏报',narrative:'赈粮送达，士绅有所抵制。',summary:'已经赈灾。',delta:[-6,8,0,-2],reactions:['百姓稍安'],delayed:[{after:1,text:'农事恢复',delta:[3,2,0,0]}]});
test('free decree with AI mode requires a server key',async()=>{let s=initial(),a={...action(s),policy:undefined,decree:'赈济陕西'};assert.equal(validateAction(s,a),true);await assert.rejects(simulate(s,a),/配置并测试/)});
test('schema rejects wrong dimensions, non-finite values and invalid delay',()=>{for(const patch of [{delta:[1,2]},{delta:[NaN,0,0,0]},{delayed:[{after:0,text:'a',delta:[0,0,0,0]}]},{title:' '},{reactions:null}])assert.throws(()=>validateResult({...result(),...patch}));const clamped=validateResult({...result(),delta:[18,18,18,18]});assert.ok(clamped.delta[1]+clamped.delta[2]+clamped.delta[3]<=18)});
test('delayed event resolves once on next year, year changes bounded',async()=>{let s=initial(),a=action(s);s=settle(s,a,validateResult(result()),{skipEvents:true,skipFinance:true});assert.equal(s.pending.length,1);const next=settle(s,action(s),{...result(),delta:[0,0,0,0],delayed:[]},{skipEvents:true,skipFinance:true});assert.deepEqual(next.stats,s.stats.map((v,i)=>v+[3,2,0,0][i]));assert.equal(next.pending.length,0);assert.deepEqual(next.log.at(-1).due,['农事恢复'])});
test('AI adapter sends server context and parses JSON without leaking key',async()=>{let called=false;const s=initial(),a={...action(s),mode:'ai',policy:undefined,decree:'削减宗室开支'};const r=await simulate(s,a,{DEEPSEEK_API_KEY:'test-secret'},async(url,options)=>{called=true;assert.equal(url,'https://api.deepseek.com/chat/completions');assert.equal(options.headers.Authorization,'Bearer test-secret');let b=JSON.parse(options.body);assert.match(b.messages[1].content,/削减宗室/);assert.ok(!options.body.includes('test-secret'));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})});assert.ok(called);assert.equal(r.title,'赈济奏报')});
test('provider error, truncated, empty, malformed and timeout responses do not resolve',async()=>{for(const fake of [async()=>new Response('',{status:401}),async()=>Response.json({choices:[{finish_reason:'length',message:{content:'{}'}}]}),async()=>Response.json({choices:[{finish_reason:'stop',message:{content:' '}}]}),async()=>Response.json({choices:[{finish_reason:'stop',message:{content:'oops'}}]}),async()=>{throw Error('test-secret')}])await assert.rejects(simulate(initial(),{mode:'ai',decree:'赈灾'},{DEEPSEEK_API_KEY:'test-secret'},fake),e=>!e.message.includes('test-secret'))});
test('testAiConnectivity reports ok, no-key, invalid, timeout and malformed',async()=>{assert.equal((await testAiConnectivity({},async()=>{})).ok,false);const ok=await testAiConnectivity({DEEPSEEK_API_KEY:'k'},async()=>Response.json({choices:[{finish_reason:'stop',message:{content:'{"ok":true}'}}]}));assert.equal(ok.ok,true);const invalid=await testAiConnectivity({DEEPSEEK_API_KEY:'k'},async()=>new Response('',{status:401}));assert.equal(invalid.ok,false);assert.match(invalid.error,/无效/);const timeout=await testAiConnectivity({DEEPSEEK_API_KEY:'k'},async()=>{throw Object.assign(Error('t'),{name:'TimeoutError'})});assert.equal(timeout.ok,false);assert.match(timeout.error,/超时/);const malformed=await testAiConnectivity({DEEPSEEK_API_KEY:'k'},async()=>Response.json({choices:[{finish_reason:'length',message:{content:'{}'}}]}));assert.equal(malformed.ok,false);assert.match(malformed.error,/响应异常/)});
test('all simulated runs terminate and stats stay in range',async()=>{const fake=async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]});for(let k=0;k<50;k++){let s=initial();while(!s.ending){let a={...action(s),policy:(s.turn+k)%6};s=settle(s,a,await simulate(s,a,{DEEPSEEK_API_KEY:'k'},fake));assert.ok(s.stats[0]>=0&&s.stats.slice(1).every(v=>v>=0&&v<=100));assert.ok(s.turn<=68)}assert.ok(s.ending)}});
test('HTTP persistence, idempotency, CSRF, concurrency, retry and restart',async()=>{
 await mkdir('.test-data',{recursive:true}); const dir=await mkdtemp(path.resolve('.test-data/ming-test-'));let release;let failProvider=false;let block=false;
 const fetcher=async()=>{if(failProvider)return new Response('',{status:500});if(block)await new Promise(resolve=>release=resolve);return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})};
 let server;const boot=async()=>{server=await createGameServer({dataDir:dir,env:{DEEPSEEK_API_KEY:'test-secret'},fetcher});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`};
 const stop=()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)});
 try{let base=await boot();let get=()=>fetch(base+'/api/game').then(r=>r.json());let post=(route,a,extra={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(a)});let s=(await get()).state;const a=action(s);
 assert.equal((await post('/api/turn',a,{Origin:'https://evil.example'})).status,403);
 assert.equal((await fetch(base+'/.env')).status,404);
 assert.equal((await post('/api/turn',a)).status,200);
 assert.equal((await post('/api/turn',a)).status,200);s=(await get()).state;assert.equal(s.turn,1);
 assert.equal((await post('/api/turn',{...a,requestId:'different'})).status,409);
 block=true;const ai={...action(s),mode:'ai'};const pending=post('/api/turn',ai);while(!release)await new Promise(r=>setTimeout(r,5));
 assert.equal((await post('/api/reset',{gameId:s.id,revision:s.revision})).status,409);assert.equal((await post('/api/turn',ai)).status,409);release();assert.equal((await pending).status,200);s=(await get()).state;assert.equal(s.turn,2);
 failProvider=true;const bad={...action(s),mode:'ai'};assert.equal((await post('/api/turn',bad)).status,502);assert.equal((await get()).state.turn,2);
 await stop();base=await boot();assert.equal((await get()).state.turn,2);assert.equal((await post('/api/turn',ai)).status,200);assert.equal((await get()).state.turn,2);
 assert.equal((await post('/api/reset',{gameId:s.id,revision:s.revision})).status,200);assert.equal((await get()).state.turn,0);
  }finally{if(server?.listening)await stop();await rm(dir,{recursive:true,force:true})}
});
test('multi-user AI: per-user key required, verified by connectivity test',async()=>{
  await mkdir('.test-data',{recursive:true});const dir=await mkdtemp(path.resolve('.test-data/ming-auth-'));let failProvider=false;
  const fetcher=async()=>{if(failProvider)return new Response('',{status:401});return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})};
  let server;const boot=async()=>{server=await createGameServer({dataDir:dir,requireAuth:true,env:{DEEPSEEK_API_KEY:'server-secret'},fetcher});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));return `http://127.0.0.1:${server.address().port}`};
  const stop=()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve)});
  try{
    const base=await boot();const post=(route,a,extra={})=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...extra},body:JSON.stringify(a)});const json=r=>r.json();
    const su=await post('/api/signup',{username:'崇祯',password:'secret123'});assert.equal(su.status,200);
    const {token}=await json(su);const auth={Authorization:'Bearer '+token};
    const game=async()=>json(await fetch(base+'/api/game',{headers:auth}));
    const st=(await game()).state;assert.equal((await game()).aiConfigured,false);assert.equal((await game()).aiVerified,false);
    assert.equal((await post('/api/turn',{...action(st)},auth)).status,403);
    assert.equal((await post('/api/chat',{gameId:st.id,revision:st.revision,requestId:crypto.randomUUID(),ministerId:'sunchengzong',message:'辽东如何？'},auth)).status,403);
    failProvider=true;const bad=await json(await post('/api/aitest',{apiKey:'user-key'},auth));assert.equal(bad.ok,false);assert.match(bad.error,/无效/);assert.equal((await game()).aiVerified,false);
    failProvider=false;const good=await json(await post('/api/aitest',{apiKey:'user-key'},auth));assert.equal(good.ok,true);
    const after=await game();assert.equal(after.aiVerified,true);assert.equal(after.aiConfigured,true);assert.equal(after.hasOwnAi,true);assert.equal(after.aiModel,'deepseek-v4-pro');
    assert.equal((await post('/api/turn',{...action(after.state)},auth)).status,200);
  }finally{if(server?.listening)await stop();await rm(dir,{recursive:true,force:true})}
});
test('v2 schema: initial carries provinces, ministers, offices and empty trees',()=>{const s=initial();assert.ok(s.provinces.length>=15);assert.ok(s.ministers.length>=30);assert.ok(s.offices.length>=1);assert.deepEqual(s.tech.unlocked,[]);assert.deepEqual(s.civic.unlocked,[]);assert.equal(s.tokensUsed,0)});
test('v2 settle applies province, minister and tech progress changes',()=>{const s=initial();const r=validateResult({...result(),delta:[0,0,0,0],provinces:[{id:'shaanxi',delta:[-5,2,0,-1],note:'赈灾'}],ministers:[{id:'huangdaozhou',loyaltyDelta:5,relationDelta:2}],tech:{progress:[{id:'farm-tun',gain:40}],unlock:[]}});const n=settle(s,action(s),r,{skipEvents:true});assert.equal(n.provinces.find(p=>p.id==='shaanxi').tax,30);assert.equal(n.ministers.find(m=>m.id==='huangdaozhou').loyalty,85);assert.equal(n.tech.progress['farm-tun'],40)});
test('v2 tech unlock requires satisfied prerequisites',()=>{const s=initial();const r=validateResult({...result(),tech:{progress:[],unlock:['farm-crop']}});const n=settle(s,action(s),r);assert.ok(!n.tech.unlocked.includes('farm-crop'))});
test('v2 validateResult skips invalid province/minister entries',()=>{const r=validateResult({...result(),provinces:[{id:'shaanxi',delta:[20,0,0,0]},{id:'nowhere',delta:[1,0,0,0]}],ministers:[{id:'huangdaozhou',loyaltyDelta:99}]});assert.deepEqual(r.provinces,[]);assert.deepEqual(r.ministers,[])});
test('validateRequest dedupes receipts and rejects stale revision',()=>{const s=initial();const a={gameId:s.id,revision:0,requestId:crypto.randomUUID()};assert.equal(validateRequest(s,a),true);const n=settle(s,action(s),validateResult(result()));assert.equal(validateRequest(n,{gameId:s.id,revision:1,requestId:crypto.randomUUID()}),true);assert.equal(validateRequest(n,{gameId:s.id,revision:1,requestId:n.receipts[0]}),false);assert.throws(()=>validateRequest(n,{gameId:s.id,revision:0,requestId:crypto.randomUUID()}),/已结算/)});
test('chat requires an AI key and rejects unknown ministers',async()=>{await assert.rejects(chat(initial(),'huangdaozhou','陛下有何示下？'),/配置并测试/);await assert.rejects(chat(initial(),'nobody','问好'),/大臣/)});
test('chat AI grounds minister persona and does not leak key',async()=>{let called=false;const r=await chat(initial(),'huangdaozhou','卿如何看待辽东战局？',{DEEPSEEK_API_KEY:'secret'},async(url,opt)=>{called=true;assert.equal(opt.headers.Authorization,'Bearer secret');const b=JSON.parse(opt.body);assert.match(b.messages[0].content,/黄道周/);assert.ok(!opt.body.includes('secret'));return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify({reply:'臣以为当以守为攻。',loyaltyDelta:2,relationDelta:1})}}]})});assert.ok(called);assert.equal(r.reply,'臣以为当以守为攻。');assert.equal(r.loyaltyDelta,2)});
test('applyChat mutates only relation and loyalty, bumps revision and receipt',()=>{const s=initial();const a={gameId:s.id,revision:0,requestId:crypto.randomUUID(),ministerId:'huangdaozhou'};const n=applyChat(s,a,{reply:'x',relationDelta:3,loyaltyDelta:-4});assert.equal(n.ministers.find(m=>m.id==='huangdaozhou').relation,60);assert.equal(n.ministers.find(m=>m.id==='huangdaozhou').loyalty,76);assert.equal(n.revision,1);assert.ok(n.receipts.includes(a.requestId))});
test('applyChat records counsel to opinion book',()=>{const s=initial();const n=applyChat(s,{gameId:s.id,revision:0,requestId:crypto.randomUUID(),ministerId:'sunchengzong',message:'辽东如何？'},{reply:'宜守不宜攻',relationDelta:1,loyaltyDelta:1});assert.equal(n.counsel.length,1);assert.equal(n.counsel[0].ministerId,'sunchengzong');assert.equal(n.counsel[0].message,'辽东如何？');assert.equal(n.counsel[0].reply,'宜守不宜攻')});
test('admin endpoint lists users and decisions with valid key',async()=>{await mkdir('.test-data',{recursive:true});const dir=await mkdtemp(path.resolve('.test-data/ming-admin-'));const server=await createGameServer({dataDir:dir,requireAuth:true,env:{ADMIN_KEY:'secret123'}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;const post=(route,a)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(a)});try{await post('/api/signup',{username:'张三',password:'123456'});assert.equal((await post('/api/admin',{adminKey:'wrong'})).status,403);const r=await post('/api/admin',{adminKey:'secret123'});assert.equal(r.status,200);const d=await r.json();assert.ok(d.users.length>=1);assert.equal(d.users[0].username,'张三');assert.ok(Array.isArray(d.users[0].decisions))}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true})}});
test('orders require a living minister, valid target and bounded count',()=>{const s=initial(),base=action(s);assert.throws(()=>validateAction(s,{...base,orders:[{ministerId:'nobody',task:'查粮'}]}),/大臣/);assert.throws(()=>validateAction(s,{...base,orders:[{ministerId:'weizhongxian',task:'查粮'}]}),/大臣/);assert.throws(()=>validateAction(s,{...base,orders:[{ministerId:'huangdaozhou',task:'查粮',target:'nowhere'}]}),/省份/);assert.throws(()=>validateAction(s,{...base,orders:[0,1,2,3].map(()=>({ministerId:'huangdaozhou',task:'查粮'}))}),/命令格式/)});
test('applyOffice create cost and seat limit; appoint/dismiss/remove consistent',()=>{const s=initial();assert.ok(officeDuties.includes('边'));let n=applyOffice(s,{action:'create',title:'辽东海道总督',duty:'边'});assert.equal(n.offices.length,s.offices.length+1);assert.equal(n.stats[0],s.stats[0]-30);const off=n.offices.at(-1);n=applyOffice(n,{action:'appoint',officeId:off.id,ministerId:'sunchengzong'});assert.equal(n.ministers.find(m=>m.id==='sunchengzong').office,off.id);assert.equal(n.offices.find(o=>o.id===off.id).holder,'sunchengzong');n=applyOffice(n,{action:'dismiss',officeId:off.id});assert.equal(n.offices.find(o=>o.id===off.id).holder,null);assert.equal(n.ministers.find(m=>m.id==='sunchengzong').office,null);n=applyOffice(n,{action:'remove',officeId:off.id});assert.equal(n.offices.find(o=>o.id===off.id),undefined);assert.throws(()=>applyOffice({...s,stats:[65,60,55,0]},{action:'create',title:'超额官职',duty:'户'}),/上限/)});
test('deriveStats aggregates provinces and ministers into national stats',()=>{const s=initial();assert.equal(s.stats[1],Math.round(s.provinces.reduce((a,p)=>a+p.popular,0)/s.provinces.length));assert.equal(s.stats[2],Math.round(s.provinces.reduce((a,p)=>a+p.garrison,0)/s.provinces.length));const alive=s.ministers.filter(m=>m.alive);assert.equal(s.stats[3],Math.round(alive.reduce((a,m)=>a+m.loyalty,0)/alive.length))});
test('frontier manchu grows per turn and border office holds the line',()=>{const s=initial();const wb=initial();wb.offices.find(o=>o.id==='liaodongdushi').holder='sunchengzong';wb.ministers.find(m=>m.id==='sunchengzong').office='liaodongdushi';const r=validateResult({...result(),delta:[0,0,0,0],delayed:[]});const a=settle(s,action(s),r);const b=settle(wb,action(wb),r);assert.equal(a.frontier.manchu,s.frontier.manchu+1);assert.equal(b.frontier.manchu,wb.frontier.manchu)});
test('frontier breakout at manchu>=100 penalizes Liaodong and treasury',()=>{const s=initial();s.frontier.manchu=99;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.equal(n.frontier.manchu,70);assert.ok(n.provinces.find(p=>p.id==='liaodong').garrison<s.provinces.find(p=>p.id==='liaodong').garrison)});
test('eventForSeason returns spring historical events and seasonal minor events',()=>{assert.equal(eventForSeason({turn:0,flags:[]}).id,'drought-1628');assert.equal(eventForSeason({turn:4,flags:[]}).id,'jisi-1629');assert.ok(eventForSeason({turn:1,flags:[]})?.id);assert.ok(eventForSeason({turn:2,flags:[]})?.id);assert.ok(eventForSeason({turn:3,flags:[]})?.id);assert.equal(eventForSeason({turn:68,flags:[]}),null)});
test('settle applies event base effects',()=>{const s=initial();const before=s.provinces.find(p=>p.id==='shaanxi').popular;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.ok(n.provinces.find(p=>p.id==='shaanxi').popular<before);assert.equal(n.stats[1],Math.round(n.provinces.reduce((a,p)=>a+p.popular,0)/n.provinces.length))});
test('event choice applies its effects',()=>{const s=initial();const base=settle(s,{...action(s),eventChoice:-1},validateResult({...result(),delta:[0,0,0,0],delayed:[]}));const picked=settle(s,{...action(s),eventChoice:0},validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.notDeepEqual(base.stats,picked.stats)});
test('validateAction rejects invalid event choice',()=>{const s=initial();assert.throws(()=>validateAction(s,{...action(s),eventChoice:5}),/抉择/);assert.equal(validateAction(s,{...action(s),eventChoice:0}),true)});
test('unlocked tech applies its effects to national stats',()=>{const s=initial();const r=validateResult({...result(),delta:[0,0,0,0],tech:{progress:[],unlock:['farm-tun']}});const n=settle(s,action(s),r,{skipEvents:true,skipFinance:true});assert.ok(n.tech.unlocked.includes('farm-tun'));assert.equal(n.stats[0],s.stats[0]+20)});
test('AI turn increments token budget and over-budget is rejected',async()=>{await mkdir('.test-data',{recursive:true});const dir=await mkdtemp(path.resolve('.test-data/ming-tokens-'));const fetcher=async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]});const boot=async()=>{const server=await createGameServer({dataDir:dir,env:{DEEPSEEK_API_KEY:'k'},fetcher});await new Promise(r=>server.listen(0,'127.0.0.1',r));return server};let server=await boot();const base=()=>`http://127.0.0.1:${server.address().port}`;const post=(route,a)=>fetch(base()+route,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(a)});try{let g=(await (await fetch(base()+'/api/game')).json()).state;const a={gameId:g.id,revision:g.revision,requestId:crypto.randomUUID(),mode:'ai',policy:1};assert.equal((await post('/api/turn',a)).status,200);g=(await (await fetch(base()+'/api/game')).json()).state;assert.equal(g.tokensUsed,TURN_TOKEN_COST)}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true})}await mkdir(dir,{recursive:true});const pre=initial();pre.tokensUsed=TOKEN_BUDGET;await mkdir(path.join(dir,'saves'),{recursive:true});await writeFile(path.join(dir,'saves','local.json'),JSON.stringify(pre));server=await boot();try{const g=(await (await fetch(base()+'/api/game')).json()).state;const a={gameId:g.id,revision:g.revision,requestId:crypto.randomUUID(),mode:'ai',policy:1};assert.equal((await post('/api/turn',a)).status,429)}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true})}});
test('initial carries armies with unit types and ministers with attributes',()=>{const s=initial();assert.ok(s.armies.length>=8);for(const a of s.armies){assert.ok(typeof a.unitType==='string'&&a.men>0&&Number.isInteger(a.morale)&&Number.isInteger(a.training)&&Number.isInteger(a.equipment))}const m=s.ministers.find(x=>x.id==='sunchengzong');assert.ok(m.age>=0&&m.prestige>=0&&m.health>=0)});
test('policy 整军备战 boosts army training and equipment',()=>{const s=initial();const before=s.armies.find(a=>a.id==='jingying').training;const n=settle(s,{...action(s),policy:2},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.equal(n.armies.find(a=>a.id==='jingying').training,before+1);assert.equal(n.armies.find(a=>a.id==='jingying').equipment,s.armies.find(a=>a.id==='jingying').equipment+1)});
test('指定国策进入现行国策且重申去重',()=>{const s=initial();let n=settle(s,{...action(s),policy:6},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.equal(n.activePolicies.length,1);assert.equal(n.activePolicies[0].index,6);assert.equal(n.activePolicies[0].label,'加派三饷');n=settle(n,{...action(n),policy:6},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.equal(n.activePolicies.length,1)});
test('废除国策将其移出现行国策',()=>{const s=initial();let n=settle(s,{...action(s),policy:3},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.equal(n.activePolicies.length,1);n=applyPolicy(n,{action:'abolish',policyIndex:3});assert.equal(n.activePolicies.length,0);assert.throws(()=>applyPolicy(n,{action:'abolish',policyIndex:3}),/尚未施行/)});
test('AI 推演上下文包含现行国策与新指定国策',async()=>{const s=initial();s.activePolicies=[{index:6,label:'加派三饷',enacted:{turn:0,year:1628,season:'春'}}];let captured;const r=await simulate(s,{...action(s),policy:2,decree:'同时整军'},{DEEPSEEK_API_KEY:'k'},async(url,opt)=>{captured=JSON.parse(opt.body).messages[1].content;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})});const ctx=JSON.parse(captured);assert.deepEqual(ctx.activePolicies,['加派三饷']);assert.equal(ctx.policy,'整军备战');assert.equal(ctx.decree,'同时整军');assert.equal(r.title,'赈济奏报')});
test('旧存档缺少 activePolicies 字段仍可结算',()=>{const s=initial();delete s.activePolicies;const n=settle(s,{...action(s),policy:0},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.deepEqual(n.activePolicies,[{index:0,label:'清查贪墨',enacted:{turn:0,year:1628,season:'春'}}])});
test('AI 结果扩展：军队、大臣健康威望、对立角色与辽东均可更新',()=>{const s=initial();const zero=validateResult({...result(),delta:[0,0,0,0],delayed:[]});const base=settle(s,action(s),zero,{skipEvents:true});const r=validateResult({...result(),delta:[0,0,0,0],delayed:[],armies:[{id:'jingying',men:200,morale:-2,training:1,equipment:2}],ministers:[{id:'huangdaozhou',loyaltyDelta:1,relationDelta:1,healthDelta:-10,prestigeDelta:5}],rivals:[{id:'lizicheng',strengthDelta:2,ambitionDelta:1,relationDelta:-3}],frontier:{manchu:2,relations:-1}});const n=settle(s,action(s),r,{skipEvents:true});const bj=base.armies.find(a=>a.id==='jingying'),nj=n.armies.find(a=>a.id==='jingying');assert.equal(nj.men,bj.men+200);assert.equal(nj.morale,bj.morale-2);assert.equal(nj.training,bj.training+1);assert.equal(nj.equipment,bj.equipment+2);const bh=base.ministers.find(m=>m.id==='huangdaozhou'),nh=n.ministers.find(m=>m.id==='huangdaozhou');assert.equal(nh.health,bh.health-10);assert.equal(nh.prestige,bh.prestige+5);assert.equal(nh.loyalty,bh.loyalty+1);assert.equal(nh.relation,bh.relation+1);const bl=base.rivals.find(x=>x.id==='lizicheng'),nl=n.rivals.find(x=>x.id==='lizicheng');assert.equal(nl.strength,bl.strength+2);assert.equal(nl.ambition,bl.ambition+1);assert.equal(nl.relation,bl.relation-3);assert.equal(n.frontier.manchu,base.frontier.manchu+2);assert.equal(n.frontier.relations,base.frontier.relations-1)});
test('大臣健康归零即病故，并清理其官职与将领',()=>{const s=initial();const m=s.ministers.find(x=>x.id==='sunchengzong');m.health=10;if(m.office){const o0=s.offices.find(o=>o.id===m.office);if(o0)o0.holder=null;m.office=null}const off=s.offices.find(o=>!o.holder);if(off){off.holder='sunchengzong';m.office=off.id}const army=s.armies.find(a=>!a.commander);if(army)army.commander='sunchengzong';const r=validateResult({...result(),delta:[0,0,0,0],delayed:[],ministers:[{id:'sunchengzong',healthDelta:-15}]});const n=settle(s,action(s),r,{skipEvents:true});const nm=n.ministers.find(x=>x.id==='sunchengzong');assert.equal(nm.alive,false);assert.equal(nm.health,0);assert.ok(!n.offices.some(o=>o.holder==='sunchengzong'));assert.ok(!n.armies.some(a=>a.commander==='sunchengzong'))});
test('AI 结果校验跳过未知或越界的军队与对立角色',()=>{const r=validateResult({...result(),armies:[{id:'jingying',men:9999,morale:0,training:0,equipment:0},{id:'nowhere',men:1,morale:0,training:0,equipment:0}],rivals:[{id:'lizicheng',strengthDelta:99},{id:'nobody',strengthDelta:1}]});assert.deepEqual(r.armies,[]);assert.deepEqual(r.rivals,[])});
test('AI 上下文包含大臣健康威望年龄关系与军队将领',async()=>{const s=initial();let captured;await simulate(s,{...action(s),decree:'x'},{DEEPSEEK_API_KEY:'k'},async(url,opt)=>{captured=JSON.parse(opt.body).messages[1].content;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})});const ctx=JSON.parse(captured);const m=ctx.state.ministers.find(x=>x.id==='sunchengzong');assert.ok('health' in m&&'prestige' in m&&'age' in m&&'relation' in m);const a=ctx.state.armies.find(x=>x.id==='jingying');assert.ok('commander' in a)});
test('差遣：assign/recall 持久化并写入 since',()=>{const s=initial();let n=applyAssignment(s,{action:'assign',ministerId:'sunchengzong',task:'督师辽东'});assert.equal(n.assignments.length,1);assert.equal(n.assignments[0].ministerId,'sunchengzong');assert.equal(n.assignments[0].task,'督师辽东');assert.equal(n.assignments[0].since.year,1628);assert.throws(()=>applyAssignment(n,{action:'assign',ministerId:'sunchengzong',task:'再派'}),/已有差遣/);n=applyAssignment(n,{action:'recall',ministerId:'sunchengzong'});assert.equal(n.assignments.length,0);assert.throws(()=>applyAssignment(n,{action:'recall',ministerId:'sunchengzong'}),/并无差遣/)});
test('差遣拒绝未知大臣、空任务与已故大臣',()=>{const s=initial();assert.throws(()=>applyAssignment(s,{action:'assign',ministerId:'nobody',task:'督师'}),/大臣/);assert.throws(()=>applyAssignment(s,{action:'assign',ministerId:'sunchengzong',task:'  '}),/差遣之事/);const s2=initial();s2.ministers.find(x=>x.id==='sunchengzong').alive=false;assert.throws(()=>applyAssignment(s2,{action:'assign',ministerId:'sunchengzong',task:'督师'}),/已故/)});
test('大臣病故自动清除其差遣',()=>{const s=initial();s.assignments=[{ministerId:'sunchengzong',task:'督师辽东',since:{turn:0,year:1628,season:'春'}}];s.ministers.find(x=>x.id==='sunchengzong').health=10;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[],ministers:[{id:'sunchengzong',healthDelta:-15}]}),{skipEvents:true});assert.equal(n.ministers.find(x=>x.id==='sunchengzong').alive,false);assert.equal(n.assignments.length,0)});
test('AI 上下文包含现行差遣',async()=>{const s=initial();s.assignments=[{ministerId:'sunchengzong',task:'督师辽东',since:{turn:0,year:1628,season:'春'}}];const nm=s.ministers.find(x=>x.id==='sunchengzong').name;let captured;await simulate(s,action(s),{DEEPSEEK_API_KEY:'k'},async(url,opt)=>{captured=JSON.parse(opt.body).messages[1].content;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})});const ctx=JSON.parse(captured);assert.equal(ctx.assignments.length,1);assert.equal(ctx.assignments[0].ministerId,'sunchengzong');assert.equal(ctx.assignments[0].name,nm);assert.equal(ctx.assignments[0].task,'督师辽东')});
test('旧存档缺少 assignments 字段仍可结算',()=>{const s=initial();delete s.assignments;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.deepEqual(n.assignments,[])});
test('松锦之战 damages Liaodong armies',()=>{const s=initial();const s1641=initial();s1641.turn=52;const n=settle(s1641,action(s1641),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.ok(n.armies.find(a=>a.id==='liaodong-jun').men<s.armies.find(a=>a.id==='liaodong-jun').men);assert.ok(n.armies.find(a=>a.id==='guanning-tieqi').morale<s.armies.find(a=>a.id==='guanning-tieqi').morale)});
test('内库 transfers via privyRelease and grows passively',()=>{const s=initial();assert.equal(s.privy,200);const n=settle(s,{...action(s),privyRelease:50},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});assert.equal(n.privy,151);assert.equal(n.stats[0],s.stats[0]+50);assert.throws(()=>validateAction(s,{...action(s),privyRelease:999}),/内帑/)});
test('commander appointment stores commander and boosts training per turn',()=>{const s=initial();let n=applyArmy(s,{action:'appoint',armyId:'guanning-tieqi',ministerId:'yuanchonghuan'});assert.equal(n.armies.find(a=>a.id==='guanning-tieqi').commander,'yuanchonghuan');const base=n.armies.find(a=>a.id==='guanning-tieqi').training;n=settle(n,action(n),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.equal(n.armies.find(a=>a.id==='guanning-tieqi').training,base+1);n=applyArmy(n,{action:'dismiss',armyId:'guanning-tieqi'});assert.equal(n.armies.find(a=>a.id==='guanning-tieqi').commander,null)});
test('treasury at zero triggers fiscal crisis without immediate death',()=>{const s=initial();s.stats[0]=0;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.equal(n.ending,null);assert.ok(n.stats[1]<s.stats[1]);assert.ok(n.stats[2]<s.stats[2])});
test('multi-user: signup, login and per-user data isolation',async()=>{await mkdir('.test-data',{recursive:true});const dir=await mkdtemp(path.resolve('.test-data/ming-auth-'));const server=await createGameServer({dataDir:dir,requireAuth:true,env:{DEEPSEEK_API_KEY:'k'},fetcher:async()=>Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;const post=(route,a,token)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:JSON.stringify(a)});const get=(route,token)=>fetch(base+route,{headers:token?{Authorization:'Bearer '+token}:{}});try{assert.equal((await fetch(base+'/api/game')).status,401);const sa=await (await post('/api/signup',{username:'张三',password:'123456'})).json();assert.ok(sa.token&&sa.state&&sa.state.stats[0]===600);assert.equal((await post('/api/login',{username:'张三',password:'wrongpass'})).status,401);assert.equal((await post('/api/signup',{username:'张三',password:'123456'})).status,409);const sb=await (await post('/api/signup',{username:'李四',password:'654321'})).json();const aiTest=await (await post('/api/aitest',{apiKey:'user-key'},sa.token)).json();assert.equal(aiTest.ok,true);const ta=await (await post('/api/turn',{gameId:sa.state.id,revision:sa.state.revision,requestId:crypto.randomUUID(),mode:'ai',decree:'例行朝议'},sa.token)).json();assert.equal(ta.state.turn,1);const gb=await (await get('/api/game',sb.token)).json();assert.equal(gb.state.turn,0);assert.equal(gb.state.stats[0],600);const ga=await (await get('/api/game',sa.token)).json();assert.equal(ga.state.turn,1);assert.equal(ga.state.stats[0],442)}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true})}});
test('initial carries rivals and event frontier/rival effects apply',()=>{const s=initial();assert.ok(s.rivals.length>=14);assert.equal(s.rivals.find(r=>r.id==='hongtaiji').alive,true);const s4=initial();s4.turn=4;const n=settle(s4,action(s4),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.equal(n.frontier.manchu,s4.frontier.manchu+6);assert.equal(n.rivals.find(r=>r.id==='hongtaiji').strength,s4.rivals.find(r=>r.id==='hongtaiji').strength+5);assert.equal(n.rivals.find(r=>r.id==='duoergun').strength,s4.rivals.find(r=>r.id==='duoergun').strength+5)});
test('皇太极崩 event kills hongtaiji and promotes Dorgon',()=>{const s60=initial();s60.turn=60;const n=settle(s60,action(s60),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.equal(n.rivals.find(r=>r.id==='hongtaiji').alive,false);assert.equal(n.rivals.find(r=>r.id==='duoergun').title,'摄政王')});
test('rival actions apply deterministic effects and side checks',()=>{const s=initial();let n=applyRivalAction(s,{rivalId:'lizicheng',action:'围剿'});assert.equal(n.rivals.find(r=>r.id==='lizicheng').strength,s.rivals.find(r=>r.id==='lizicheng').strength-8);assert.equal(n.stats[0],s.stats[0]-40);n=applyRivalAction(n,{rivalId:'lizicheng',action:'招抚'});assert.equal(n.rivals.find(r=>r.id==='lizicheng').relation,s.rivals.find(r=>r.id==='lizicheng').relation+15);n=applyRivalAction(n,{rivalId:'hongtaiji',action:'议和'});assert.equal(n.frontier.manchu,s.frontier.manchu-8);assert.equal(n.rivals.find(r=>r.id==='hongtaiji').relation,s.rivals.find(r=>r.id==='hongtaiji').relation+20);n=applyRivalAction(n,{rivalId:'hongtaiji',action:'离间'});assert.equal(n.rivals.find(r=>r.id==='hongtaiji').ambition,s.rivals.find(r=>r.id==='hongtaiji').ambition-10);assert.throws(()=>applyRivalAction(s,{rivalId:'lizicheng',action:'议和'}),/议和/);assert.throws(()=>applyRivalAction(s,{rivalId:'hongtaiji',action:'招抚'}),/招抚/)});
test('dynamic finance: lower province tax yields less treasury',()=>{const s=initial();const base=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});const cut=structuredClone(s);for(const p of cut.provinces)p.tax=0;const noTax=settle(cut,action(cut),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.ok(noTax.stats[0]<base.stats[0])});
test('unpaid wages erode army morale when treasury cannot cover army cost',()=>{const s=initial();s.stats[0]=0;const before=s.armies.find(a=>a.id==='jingying').morale;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true});assert.ok(n.armies.find(a=>a.id==='jingying').morale<before)});
test('event choice sets flags into state',()=>{const s=initial();s.turn=28;const n=settle(s,{...action(s),eventChoice:1},validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.ok(n.flags.includes('appease-zhang'))});
test('variants branch on flags: 谷城复叛 harsher after 招抚',()=>{const evA=eventForSeason({turn:44,flags:['appease-zhang']}),evH=eventForSeason({turn:44,flags:['hunt-zhang']});assert.equal(evA.id,'gucheng-1639');assert.equal(evH.id,'gucheng-1639');assert.notEqual(evA.text,evH.text);assert.ok(evA.effects.delta[0]<evH.effects.delta[0])});
test('minor events are deterministic per season',()=>{for(const t of [5,6,7]){assert.equal(eventForSeason({turn:t,flags:[]}).id,eventForSeason({turn:t,flags:[]}).id);assert.ok(eventForSeason({turn:t,flags:[]}).id)}});
test('triggeredEvent returns null when no condition matches',()=>{assert.equal(triggeredEvent(initial()),null)});
test('triggeredEvent fires threshold events and flag-based chain steps',()=>{const s=initial();s.stats[1]=20;assert.equal(triggeredEvent(s).id,'refugee-wave');assert.equal(triggeredEvent({...initial(),flags:['liaodong:1']}).id,'liaodong-2');assert.equal(triggeredEvent({...initial(),flags:['liaodong:2']}).id,'liaodong-3');assert.equal(triggeredEvent({...initial(),flags:['liaodong:2','trig:liaodong-3']}),null)});
test('settle marks a fired trigger with trig:<id> and applies its sets flag',()=>{const s=initial();s.frontier.manchu=90;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.ok(n.flags.includes('trig:liaodong-1'));assert.ok(n.flags.includes('liaodong:1'));assert.notEqual(triggeredEvent(n)?.id,'liaodong-1')});
test('trigger event choice applies effects and sets its branch flag',()=>{const s=initial();s.frontier.manchu=90;const base=settle(s,{...action(s),trigChoice:-1},validateResult({...result(),delta:[0,0,0,0],delayed:[]}));const picked=settle(s,{...action(s),trigChoice:0},validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.equal(base.flags.includes('liaodong:war'),false);assert.ok(picked.flags.includes('liaodong:war'));assert.equal(picked.armies.find(a=>a.id==='liaodong-jun').morale,base.armies.find(a=>a.id==='liaodong-jun').morale+5)});
test('validateAction rejects an out-of-range trigger choice',()=>{const s=initial();s.frontier.manchu=90;assert.equal(validateAction(s,{...action(s),trigChoice:0}),true);assert.throws(()=>validateAction(s,{...action(s),trigChoice:5}),/突发抉择/)});
test('GET /api/game surfaces a pending trigger event',async()=>{await mkdir('.test-data',{recursive:true});const dir=await mkdtemp(path.resolve('.test-data/ming-trig-'));const server=await createGameServer({dataDir:dir,env:{DEEPSEEK_API_KEY:'k'}});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;try{const st=initial();st.frontier.manchu=90;await mkdir(path.join(dir,'saves'),{recursive:true});await writeFile(path.join(dir,'saves','local.json'),JSON.stringify(st));const g=await (await fetch(base+'/api/game')).json();assert.equal(g.triggerEvent.id,'liaodong-1');assert.equal(g.triggerEvent.choices.length,3)}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true})}});
test('隐藏科技未现形时，AI 解锁请求被跳过',()=>{const s=initial();const r=validateResult({...result(),tech:{progress:[],unlock:['steam-warship']}},s);assert.ok(!r.tech.unlock.includes('steam-warship'))});
test('隐藏节点即使前置满足也不会在未现形时自动解锁',()=>{const s=initial();s.tech.unlocked=['steam-engine'];s.tech.progress['steam-warship']=100;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});assert.ok(!n.tech.unlocked.includes('steam-warship'))});
test('隐藏节点现形后即可解锁',()=>{const s=initial();s.tech.unlocked=['steam-engine','sea-fleet'];s.tech.progress['steam-warship']=100;const n=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});assert.ok(n.tech.unlocked.includes('steam-warship'))});
test('flag 现形的隐藏节点在标记写入后解锁',()=>{const s=initial();s.tech.unlocked=['gun-breech'];s.tech.progress['gun-machine']=100;const hidden=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});assert.ok(!hidden.tech.unlocked.includes('gun-machine'));const s2=initial();s2.tech.unlocked=['gun-breech'];s2.tech.progress['gun-machine']=100;s2.flags=['resist-qing'];const revealed=settle(s2,action(s2),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});assert.ok(revealed.tech.unlocked.includes('gun-machine'))});
test('市政隐藏节点经 civic 解锁现形',()=>{const s=initial();const r=validateResult({...result(),civic:{progress:[],unlock:['gov-republic']}},s);assert.ok(!r.civic.unlock.includes('gov-republic'));const s2=initial();s2.civic.unlocked=['gov-cabinet'];const r2=validateResult({...result(),civic:{progress:[],unlock:['gov-republic']}},s2);assert.ok(r2.civic.unlock.includes('gov-republic'))});
test('隐藏兵种的 requires 与编制引用均为有效 id',async()=>{const catalog=JSON.parse(await readFile(new URL('../data/army-composition.json',import.meta.url),'utf8'));const techs=JSON.parse(await readFile(new URL('../data/tech.json',import.meta.url),'utf8'));const civic=JSON.parse(await readFile(new URL('../data/civic.json',import.meta.url),'utf8'));const techIds=new Set([...techs.map(t=>t.id),...civic.map(c=>c.id)]);const hiddenUnits=Object.entries(catalog.units).filter(([,u])=>u.requires);assert.equal(hiddenUnits.length,6);for(const [id,u] of hiddenUnits)assert.ok(techIds.has(u.requires),id+' 引用未知科技 '+u.requires);for(const [aid,army] of Object.entries(catalog.armies)){for(const c of army.composition)assert.ok(catalog.units[c.unitId],aid+' 引用未知兵种 '+c.unitId)}});
test('initial carries exam and faction state',()=>{const s=initial();assert.deepEqual(s.exam,{nextTurn:4,candidates:[],recruited:[],heldTurn:null});assert.equal(s.factions.length,7);assert.equal(s.factions.find(f=>f.id==='楚党').power,0);assert.equal(s.factions.find(f=>f.id==='东林').power,37);assert.equal(s.factions.find(f=>f.id==='阉党').power,55)});
test('initialFactions derives power from living ministers prestige',()=>{const f=initialFactions(initial().ministers);assert.equal(f.find(x=>x.id==='东林').power,37);assert.equal(f.find(x=>x.id==='阉党').power,55);assert.equal(f.find(x=>x.id==='楚党').power,0);assert.equal(f.find(x=>x.id==='宦官').power,17)});
test('applyExam hold costs treasury, cheers court and draws deterministic candidates',()=>{const s=initial();s.turn=4;const n=applyExam(s,{action:'hold'});assert.equal(n.stats[0],s.stats[0]-40);assert.equal(n.exam.candidates.length,2);assert.equal(n.exam.nextTurn,8);assert.equal(n.exam.heldTurn,4);for(const m of n.ministers)if(m.alive)assert.equal(m.loyalty,s.ministers.find(x=>x.id===m.id).loyalty+1);const s2=initial();s2.turn=4;assert.deepEqual(applyExam(s2,{action:'hold'}).exam.candidates,n.exam.candidates)});
test('applyExam hold rejects before due turn or empty treasury, re-hold replaces candidates',()=>{assert.throws(()=>applyExam(initial(),{action:'hold'}),/开科未至/);const poor=initial();poor.turn=4;poor.stats[0]=0;assert.throws(()=>applyExam(poor,{action:'hold'}),/国库/);const s4=initial();s4.turn=4;const held=applyExam(s4,{action:'hold'});assert.equal(held.exam.candidates.length,2);held.turn=8;const re=applyExam(held,{action:'hold'});assert.equal(re.exam.candidates.length,2);assert.equal(re.exam.nextTurn,12);assert.deepEqual(re.exam.recruited,held.exam.recruited)});
test('applyExam recruit adds a minister, marks recruited and shifts faction',()=>{const s=initial();s.turn=4;const held=applyExam(s,{action:'hold'});const cand=held.exam.candidates[0];const n=applyExam(held,{action:'recruit',candidateId:cand.candidateId});assert.equal(n.ministers.length,held.ministers.length+1);const m=n.ministers.at(-1);assert.equal(m.id,cand.candidateId);assert.equal(m.alive,true);assert.equal(m.relation,50);assert.equal(m.faction,cand.faction);assert.equal(n.stats[0],held.stats[0]-20);assert.deepEqual(n.exam.recruited,[cand.candidateId]);assert.equal(n.exam.candidates.length,1);assert.equal(n.factions.find(f=>f.id===cand.faction).power,held.factions.find(f=>f.id===cand.faction).power+8)});
test('applyExam recruit rejects unknown candidate or empty treasury',()=>{const s=initial();s.turn=4;const held=applyExam(s,{action:'hold'});assert.throws(()=>applyExam(held,{action:'recruit',candidateId:'nobody'}),/不在候选/);const poor=structuredClone(held);poor.stats[0]=0;assert.throws(()=>applyExam(poor,{action:'recruit',candidateId:poor.exam.candidates[0].candidateId}),/国库/)});
test('applyExam backfills legacy save missing exam and factions',()=>{const s=initial();s.turn=4;delete s.exam;delete s.factions;const n=applyExam(s,{action:'hold'});assert.equal(n.exam.nextTurn,8);assert.equal(n.factions.length,7)});
test('faction dominance triggers 党争 events and settle shifts faction power',()=>{const y=initial();y.factions.find(f=>f.id==='阉党').power=70;assert.equal(triggeredEvent(y).id,'yandang-rule');const d=initial();d.factions.find(f=>f.id==='东林').power=70;assert.equal(triggeredEvent(d).id,'donglin-rise');const n=settle(y,action(y),validateResult({...result(),delta:[0,0,0,0],delayed:[]}));assert.ok(n.flags.includes('trig:yandang-rule'));assert.equal(n.factions.find(f=>f.id==='阉党').power,75);assert.equal(n.factions.find(f=>f.id==='东林').power,22)});
test('applyOffice appoint and dismiss shift faction power',()=>{const s=initial();let n=applyOffice(s,{action:'create',title:'测试官职',duty:'户'});const off=n.offices.at(-1);const before=n.factions.find(f=>f.id==='东林').power;n=applyOffice(n,{action:'appoint',officeId:off.id,ministerId:'huangdaozhou'});assert.equal(n.factions.find(f=>f.id==='东林').power,before+10);n=applyOffice(n,{action:'dismiss',officeId:off.id});assert.equal(n.factions.find(f=>f.id==='东林').power,before)});



test('step1: applyOffice prevents duplicate appoint, loyalty farming, zero-treasury farming and derives stats',()=>{
  const s=initial();
  const poor=structuredClone(s);poor.stats[0]=10;
  assert.throws(()=>applyOffice(poor,{action:'create',title:'缺银官职',duty:'户'}),/国库/);
  const created=applyOffice(s,{action:'create',title:'督粮道',duty:'户'});
  assert.equal(created.stats[3],s.stats[3]-3);
  const off=created.offices.at(-1);
  const m0=created.ministers.find(x=>x.id==='huangdaozhou').loyalty;
  const app=applyOffice(created,{action:'appoint',officeId:off.id,ministerId:'huangdaozhou'});
  assert.equal(app.ministers.find(x=>x.id==='huangdaozhou').loyalty,m0+3);
  assert.throws(()=>applyOffice(app,{action:'appoint',officeId:off.id,ministerId:'huangdaozhou'}),/已任此职/);
  const dis=applyOffice(app,{action:'dismiss',officeId:off.id});
  assert.equal(dis.ministers.find(x=>x.id==='huangdaozhou').loyalty,m0);
  // Zero-treasury dismiss + re-appoint cannot mint free silver
  const broke=structuredClone(app);broke.stats[0]=0;
  const brokeDis=applyOffice(broke,{action:'dismiss',officeId:off.id});
  assert.equal(brokeDis.stats[0],0);
  const brokeRe=applyOffice(brokeDis,{action:'appoint',officeId:off.id,ministerId:'huangdaozhou'});
  assert.equal(brokeRe.stats[0],0);
});

test('step1: applyRivalAction checks treasury, blocks duplicate same-turn action, persists court loss',()=>{
  const s=initial();
  const poor=structuredClone(s);poor.stats[0]=10;
  assert.throws(()=>applyRivalAction(poor,{rivalId:'lizicheng',action:'围剿'}),/国库/);
  assert.throws(()=>applyRivalAction(poor,{rivalId:'hongtaiji',action:'离间'}),/国库/);
  const n1=applyRivalAction(s,{rivalId:'lizicheng',action:'围剿'});
  assert.throws(()=>applyRivalAction(n1,{rivalId:'lizicheng',action:'围剿'}),/已对/);
  const peace=applyRivalAction(s,{rivalId:'hongtaiji',action:'议和'});
  assert.equal(peace.stats[3],s.stats[3]-2);
  const nextTurn=settle(n1,action(n1),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});
  assert.doesNotThrow(()=>applyRivalAction(nextTurn,{rivalId:'lizicheng',action:'围剿'}));
});

test('step1: exam-recruited minister is accepted by validateResult and updated in settle',()=>{
  const s=initial();s.turn=4;
  const held=applyExam(s,{action:'hold'});
  const cand=held.exam.candidates[0];
  const rec=applyExam(held,{action:'recruit',candidateId:cand.candidateId});
  const r=validateResult({...result(),delta:[0,0,0,0],delayed:[],ministers:[{id:cand.candidateId,loyaltyDelta:5,relationDelta:4,healthDelta:-2,prestigeDelta:3}]},rec);
  assert.equal(r.ministers.length,1);
  assert.equal(r.ministers[0].id,cand.candidateId);
  const next=settle(rec,action(rec),r,{skipEvents:true,skipFinance:true});
  assert.equal(next.ministers.find(m=>m.id===cand.candidateId).relation,54);
});

test('step1: ending calculation does not confuse treasury silver with 0-100 core stats',()=>{
  const s=initial();s.turn=67;s.stats[0]=600;
  for(const p of s.provinces){p.popular=20;p.garrison=20;}
  for(const m of s.ministers)if(m.alive)m.loyalty=20;
  const end=settle(s,action(s),validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipEvents:true,skipFinance:true});
  assert.equal(end.turn,68);
  assert.equal(end.ending,'残山待复');
});

test('step1: AI adapter sends availableTech/availableCivic, strips fenced JSON, skips unknown tech ids and falls back on 400',async()=>{
  const s=initial();
  let calls=0,capturedCtx=null;
  const r=await simulate(s,action(s),{DEEPSEEK_API_KEY:'k',DEEPSEEK_MODEL:'gpt-4o-mini',DEEPSEEK_BASE_URL:'https://api.example.com/v1'},async(url,opt)=>{
    calls++;
    const body=JSON.parse(opt.body);
    assert.equal('thinking' in body,false);
    if(calls===1){assert.deepEqual(body.response_format,{type:'json_object'});return new Response('unsupported',{status:400});}
    assert.equal('response_format' in body,false);
    capturedCtx=JSON.parse(body.messages[1].content);
    const payload={...result(),frontier:{manchu:99},tech:{progress:[{id:'made-up-tech',gain:20},{id:'farm-tun',gain:15}],unlock:['made-up']}};
    return Response.json({choices:[{finish_reason:'stop',message:{content:'```json\n'+JSON.stringify(payload)+'\n```'}}]});
  });
  assert.equal(calls,2);
  assert.ok(Array.isArray(capturedCtx.availableTech)&&capturedCtx.availableTech.some(t=>t.id==='farm-tun'));
  assert.ok(Array.isArray(capturedCtx.availableCivic)&&capturedCtx.availableCivic.length>0);
  assert.equal(r.frontier.manchu,15);
  assert.deepEqual(r.tech.progress,[{id:'farm-tun',gain:15}]);
  assert.deepEqual(r.tech.unlock,[]);
  assert.deepEqual(parseAiJson('```json\n{"ok":1}\n```'),{ok:1});
});

test('step1: SSRF validation blocks private/internal URLs and user API keys are encrypted at rest',async()=>{
  assert.throws(()=>validateAiBaseUrl('http://127.0.0.1:60001'),/https/);
  assert.throws(()=>validateAiBaseUrl('https://127.0.0.1:8080'),/私有|IP/);
  assert.throws(()=>validateAiBaseUrl('https://169.254.169.254/latest'),/私有|IP/);
  assert.throws(()=>validateAiBaseUrl('https://localhost/v1'),/内网|本地/);
  assert.throws(()=>validateAiBaseUrl('file:///etc/passwd'),/https/);
  assert.equal(validateAiBaseUrl('https://api.deepseek.com/v1/'),'https://api.deepseek.com/v1');

  await mkdir('.test-data',{recursive:true});
  const dir=await mkdtemp(path.resolve('.test-data/ming-sec-'));
  let seenKey='';
  const fetcher=async(url,opt)=>{seenKey=opt.headers.Authorization;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(result())}}]})};
  let server=await createGameServer({dataDir:dir,requireAuth:true,fetcher});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    const post=(route,a,tok)=>fetch(base+route,{method:'POST',headers:{'Content-Type':'application/json',...(tok?{Authorization:'Bearer '+tok}:{})},body:JSON.stringify(a)});
    const su=await (await post('/api/signup',{username:'安全测',password:'secret123'})).json();
    assert.equal((await post('/api/aitest',{apiKey:'sk-super-secret-xyz',baseUrl:'https://127.0.0.1/v1'},su.token)).status,400);
    assert.equal((await post('/api/aitest',{apiKey:'sk-super-secret-xyz',baseUrl:'https://api.deepseek.com/v1'},su.token)).status,200);
    const rawUsers=await readFile(path.join(dir,'users.json'),'utf8');
    assert.ok(!rawUsers.includes('sk-super-secret-xyz'));
    assert.ok(rawUsers.includes('enc:v1:'));
    server.closeAllConnections();await new Promise(r=>server.close(r));
    server=await createGameServer({dataDir:dir,requireAuth:true,fetcher});
    await new Promise(r=>server.listen(0,'127.0.0.1',r));
    const base2=`http://127.0.0.1:${server.address().port}`;
    const turnRes=await fetch(base2+'/api/turn',{method:'POST',headers:{'Content-Type':'application/json',Authorization:'Bearer '+su.token},body:JSON.stringify(action(su.state))});
    assert.equal(turnRes.status,200);
    assert.equal(seenKey,'Bearer sk-super-secret-xyz');
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true})}
});

test('step1: admin.html does not use innerHTML/insertAdjacentHTML for user data',async()=>{
  const html=await readFile(new URL('../admin.html',import.meta.url),'utf8');
  assert.ok(!html.includes('innerHTML')&&!html.includes('insertAdjacentHTML'));
});

test('step2: static serving supports ETag/304, long-lived image cache, compression and lightweight SVG map',async()=>{
  await mkdir('.test-data',{recursive:true});
  const dir=await mkdtemp(path.resolve('.test-data/ming-static-'));
  const server=await createGameServer({dataDir:dir,env:{DEEPSEEK_API_KEY:'k'}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    const imgRes=await fetch(base+'/scenes/units/rocket.webp');
    assert.equal(imgRes.status,200);
    assert.match(imgRes.headers.get('cache-control')||'',/max-age=86400/);
    const etag=imgRes.headers.get('etag');
    assert.ok(etag);
    const notMod=await fetch(base+'/scenes/units/rocket.webp',{headers:{'If-None-Match':etag}});
    assert.equal(notMod.status,304);
    const jsRes=await fetch(base+'/client.js',{headers:{'Accept-Encoding':'gzip'}});
    assert.equal(jsRes.status,200);
    assert.match(jsRes.headers.get('vary')||'',/Accept-Encoding/);
    const mapSrc=await readFile(new URL('../dist/campaign-map.js',import.meta.url),'utf8');
    assert.ok(!mapSrc.includes('feTurbulence'));
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true})}
});

test('step3: 1630 袁崇焕之死 choice kills/cleans up Yuan Chonghuan and 1644 supports hunt-lizicheng variant',()=>{
  const s=initial();s.turn=8; // 1630春
  const off=s.offices.find(o=>o.id==='liaodongdushi');off.holder='yuanchonghuan';
  s.ministers.find(m=>m.id==='yuanchonghuan').office=off.id;
  s.armies.find(a=>a.id==='liaodong-jun').commander='yuanchonghuan';
  const killed=settle(s,{...action(s),eventChoice:1},validateResult({...result(),delta:[0,0,0,0],delayed:[]}),{skipFinance:true});
  const yuan=killed.ministers.find(m=>m.id==='yuanchonghuan');
  assert.equal(yuan.alive,false);
  assert.equal(killed.offices.find(o=>o.id==='liaodongdushi').holder,null);
  assert.equal(killed.armies.find(a=>a.id==='liaodong-jun').commander,null);
  const evDefault=eventForSeason({turn:64,flags:[]});
  const evHunted=eventForSeason({turn:64,flags:['hunt-lizicheng']});
  assert.equal(evDefault.id,'jiashen-1644');
  assert.notEqual(evDefault.text,evHunted.text);
  assert.ok(evHunted.effects.delta[0]>evDefault.effects.delta[0]);
});

test('step3: client.js scrubs apiKey from localStorage, hydrates chats from counsel and keeps base.css reachable',async()=>{
  const src=await readFile(new URL('../dist/client.js',import.meta.url),'utf8');
  assert.ok(src.includes('syncChatsFromState'));
  assert.ok(src.includes('clearSessionDrafts'));
  assert.ok(!src.includes('function buildAiConfig('));
  assert.ok(!src.includes('function svgNode('));
  assert.match(src,/writeAiCfg=c=>localStorage\.setItem\(aiCfgKey,JSON\.stringify\(\{model:/);
  const css=await readFile(new URL('../dist/base.css',import.meta.url),'utf8');
  assert.ok(css.length>1000);
});

test('map-upgrade: Jiangshan Ming atlas covers all 16 provinces, relief & zoom-6 tiles exist, and excludes CHGIS prefectures', async () => {
  const { existsSync } = await import('node:fs');
  const distDir = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '../dist');
  const atlas = JSON.parse(await readFile(path.join(distDir, 'map/ming-atlas.json'), 'utf8'));
  const provinces = JSON.parse(await readFile(new URL('../data/provinces.json', import.meta.url), 'utf8'));
  assert.match(atlas.license, /GPL-3\.0/);
  assert.equal('prefectures' in atlas, false);
  for (const p of provinces) {
    const geo = atlas.provinces[p.id];
    assert.ok(geo && typeof geo.d === 'string' && geo.d.length > 20, `missing province geometry for ${p.id}`);
    assert.ok(Array.isArray(geo.anchor) && geo.anchor.length === 2, `missing anchor for ${p.id}`);
  }
  assert.ok(existsSync(path.join(distDir, 'map/terrain_relief.webp')));
  assert.ok(existsSync(path.join(distDir, 'map/terrain_relief_mobile.webp')));
  const idx = JSON.parse(await readFile(path.join(distDir, 'map/tiles/index.json'), 'utf8'));
  assert.ok(idx.levels['6'].length >= 50);
  for (const key of idx.levels['6']) {
    const [x, y] = key.split('_');
    assert.ok(existsSync(path.join(distDir, 'map/tiles/6', x, `${y}.webp`)), `missing zoom-6 tile ${key}`);
  }
});

test('regional-gameplay: applyProvinceAction enforces regional rules, once-per-season limit, costs and side effects', () => {
  const s = initial();
  // Shaanxi starts in 旱灾 (develop 40, popular 40) -> relief gives +12 popular
  const relieved = applyProvinceAction(s, { provinceId: 'shaanxi', action: 'relief', requestId: 'p1' });
  assert.equal(relieved.stats[0], s.stats[0] - 25);
  assert.equal(relieved.provinces.find(p => p.id === 'shaanxi').popular, 52);
  assert.throws(() => applyProvinceAction(relieved, { provinceId: 'shaanxi', action: 'reclaim', requestId: 'p2' }), /本季已在陕西施行/);
  // Maritime only allowed for coastal provinces
  assert.throws(() => applyProvinceAction(s, { provinceId: 'shaanxi', action: 'maritime', requestId: 'p3' }), /沿海/);
  const mar = applyProvinceAction(s, { provinceId: 'fujian', action: 'maritime', requestId: 'p4' });
  assert.equal(mar.provinces.find(p => p.id === 'fujian').tax, s.provinces.find(p => p.id === 'fujian').tax + 6);
  assert.equal(mar.armies.find(a => a.id === 'fujian-shuishi').equipment, s.armies.find(a => a.id === 'fujian-shuishi').equipment + 3);
  // Frontier province fortify reduces manchu threat and boosts stationed army
  const fort = applyProvinceAction(s, { provinceId: 'liaodong', action: 'fortify', requestId: 'p5' });
  assert.equal(fort.frontier.manchu, s.frontier.manchu - 3);
  assert.equal(fort.armies.find(a => a.id === 'liaodong-jun').morale, s.armies.find(a => a.id === 'liaodong-jun').morale + 4);
  // Rich province levy yields +45 silver at cost of popular -9, develop -3
  const levied = applyProvinceAction(s, { provinceId: 'nanzhili', action: 'levy', requestId: 'p6' });
  assert.equal(levied.stats[0], s.stats[0] + 45);
  assert.equal(levied.provinces.find(p => p.id === 'nanzhili').popular, s.provinces.find(p => p.id === 'nanzhili').popular - 9);
  // Turn settle resets provinceActionsDone and records structured detail
  const settled = settle(relieved, action(relieved), validateResult({ ...result(), delta: [-10, 2, 1, 0], delayed: [] }));
  assert.deepEqual(settled.provinceActionsDone, []);
  const det = settled.log.at(-1).detail;
  assert.ok(det && det.finance && typeof det.finance.net === 'number');
  assert.ok(Array.isArray(det.provinces) && det.provinces.length > 0);
});

test('regional-gameplay: HTTP /api/province works and /api/game exposes provinceActions and financeSummary', async () => {
  await mkdir('.test-data', { recursive: true });
  const dir = await mkdtemp(path.resolve('.test-data/ming-prov-'));
  const server = await createGameServer({ dataDir: dir, env: { DEEPSEEK_API_KEY: 'k' } });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const g0 = await (await fetch(base + '/api/game')).json();
    assert.ok(g0.provinceActions.length === 5);
    assert.ok(g0.provinceRegions.liaodong.frontier === true);
    assert.ok(typeof g0.financeSummary.net === 'number');
    const res = await fetch(base + '/api/province', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ gameId: g0.state.id, revision: g0.state.revision, requestId: crypto.randomUUID(), provinceId: 'liaodong', action: 'fortify' })
    });
    assert.equal(res.status, 200);
    const g1 = await res.json();
    assert.equal(g1.state.frontier.manchu, g0.state.frontier.manchu - 3);
    assert.ok(g1.state.provinceDecrees.includes('辽东：筑城整备'));
  } finally {
    server.closeAllConnections();
    await new Promise(r => server.close(r));
    await rm(dir, { recursive: true, force: true });
  }
});
