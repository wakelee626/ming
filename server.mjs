import http from 'node:http';
import {readFile,writeFile,mkdir,rename,stat} from 'node:fs/promises';
import {brotliCompress,gzip} from 'node:zlib';
import {promisify} from 'node:util';
import {scryptSync,randomBytes,timingSafeEqual,randomUUID,createHash,createCipheriv,createDecipheriv} from 'node:crypto';
import {isIP} from 'node:net';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {initial,validateAction,validateRequest,simulate,settle,chat,applyChat,applyOffice,applyArmy,applyRivalAction,applyPolicy,applyAssignment,applyExam,applyProvinceAction,initialFactions,testAiConnectivity,fail,policies,officeDuties,eventForSeason,triggeredEvent,techTree,civicTree,TOKEN_BUDGET,TURN_TOKEN_COST,CHAT_TOKEN_COST,armyCatalog,AI_PROVIDERS,providerById,resolveAiConfig,isAiConfigured,PROVINCE_REGIONS,PROVINCE_ACTIONS,financeSummaryOf} from './engine.mjs';

const root=path.dirname(fileURLToPath(import.meta.url));
const MIME={html:'text/html; charset=utf-8',js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',json:'application/json; charset=utf-8',jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml',ico:'image/x-icon',txt:'text/plain; charset=utf-8',woff2:'font/woff2'};
const COMPRESSIBLE=new Set(['html','js','css','json','svg','txt']);
const IMMUTABLE_MEDIA=new Set(['webp','png','jpg','jpeg','gif','ico','woff2']);
const brotliAsync=promisify(brotliCompress);
const gzipAsync=promisify(gzip);
const CSP="default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'";
const SESSION_TTL_MS=30*24*3600*1000;
const MAX_CACHED_STATES=200;

const safeEq=(a,b)=>{
  const ba=Buffer.from(String(a||'')),bb=Buffer.from(String(b||''));
  return ba.length===bb.length&&timingSafeEqual(ba,bb);
};

function isPrivateIp(ip){
  if(!ip)return false;
  const lower=ip.toLowerCase().replace(/^\[|\]$/g,'');
  if(lower==='::1'||lower==='::'||lower.startsWith('fc')||lower.startsWith('fd')||lower.startsWith('fe80:'))return true;
  const v4=lower.startsWith('::ffff:')?lower.slice(7):lower;
  const parts=v4.split('.').map(Number);
  if(parts.length===4&&parts.every(n=>Number.isInteger(n)&&n>=0&&n<=255)){
    const [a,b]=parts;
    if(a===0||a===10||a===127)return true;
    if(a===169&&b===254)return true;
    if(a===172&&b>=16&&b<=31)return true;
    if(a===192&&b===168)return true;
    if(a===100&&b>=64&&b<=127)return true;
  }
  return false;
}

export function validateAiBaseUrl(rawUrl,{allowPrivate=false}={}){
  const trimmed=String(rawUrl||'').trim().replace(/\/+$/,'');
  if(!trimmed)return '';
  let parsed;
  try{parsed=new URL(trimmed)}catch{fail('接口地址格式无效。',400)}
  if(parsed.protocol!=='https:'&&!(allowPrivate&&parsed.protocol==='http:')){
    fail('接口地址必须使用 https:// 协议。',400);
  }
  if(parsed.username||parsed.password)fail('接口地址不可包含认证信息。',400);
  const host=parsed.hostname.toLowerCase().replace(/^\[|\]$/g,'');
  if(!allowPrivate){
    if(host==='localhost'||host.endsWith('.localhost')||host.endsWith('.local')||host.endsWith('.internal'))fail('不允许连接内网或本地接口地址。',400);
    if(isIP(host)&&isPrivateIp(host))fail('不允许连接私有或保留 IP 地址。',400);
  }
  return trimmed;
}

export async function createGameServer({env=process.env,dataDir=path.join(root,'data'),fetcher=fetch,requireAuth=env.AUTH==='1'}={}){
  const savesDir=path.join(dataDir,'saves');
  await mkdir(savesDir,{recursive:true});

  const writeQueues=new Map();
  const atomicWrite=(file,content)=>{
    const prev=writeQueues.get(file)||Promise.resolve();
    const task=prev.catch(()=>{}).then(async()=>{
      const tmp=`${file}.${randomUUID()}.tmp`;
      await writeFile(tmp,content,'utf8');
      await rename(tmp,file);
    });
    writeQueues.set(file,task);
    return task;
  };

  let masterKey=null;
  const getMasterKey=async()=>{
    if(masterKey)return masterKey;
    if(env.KEY_ENCRYPTION_SECRET){
      masterKey=createHash('sha256').update(String(env.KEY_ENCRYPTION_SECRET)).digest();
      return masterKey;
    }
    const keyFile=path.join(dataDir,'.key');
    try{
      const hex=(await readFile(keyFile,'utf8')).trim();
      if(/^[a-f0-9]{64}$/i.test(hex)){masterKey=Buffer.from(hex,'hex');return masterKey;}
    }catch{}
    masterKey=randomBytes(32);
    await atomicWrite(keyFile,masterKey.toString('hex'));
    return masterKey;
  };
  const encryptSecret=async plain=>{
    if(!plain)return '';
    const key=await getMasterKey();
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',key,iv);
    const enc=Buffer.concat([cipher.update(plain,'utf8'),cipher.final()]);
    const tag=cipher.getAuthTag();
    return `enc:v1:${iv.toString('hex')}:${tag.toString('hex')}:${enc.toString('hex')}`;
  };
  const decryptSecretSync=val=>{
    if(!val||typeof val!=='string')return '';
    if(!val.startsWith('enc:v1:'))return val;
    if(!masterKey)return '';
    try{
      const [,,ivHex,tagHex,ctHex]=val.split(':');
      const decipher=createDecipheriv('aes-256-gcm',masterKey,Buffer.from(ivHex,'hex'));
      decipher.setAuthTag(Buffer.from(tagHex,'hex'));
      return Buffer.concat([decipher.update(Buffer.from(ctHex,'hex')),decipher.final()]).toString('utf8');
    }catch{return ''}
  };

  await getMasterKey();

  const usersFile=path.join(dataDir,'users.json');
  let users={};
  try{users=JSON.parse(await readFile(usersFile,'utf8'))}catch{users={}}
  const saveUsers=()=>atomicWrite(usersFile,JSON.stringify(users));

  const sessionsFile=path.join(dataDir,'sessions.json');
  const sessions=new Map();
  const now=Date.now();
  try{
    const loaded=JSON.parse(await readFile(sessionsFile,'utf8'));
    for(const [k,v] of Object.entries(loaded)){
      const rec=typeof v==='string'?{uid:v,expiresAt:now+SESSION_TTL_MS}:v;
      if(rec&&rec.uid&&(!rec.expiresAt||rec.expiresAt>now))sessions.set(k,rec);
    }
  }catch{}
  const saveSessions=()=>atomicWrite(sessionsFile,JSON.stringify(Object.fromEntries(sessions)));
  const resolveSession=token=>{
    if(!token)return null;
    const rec=sessions.get(token);
    if(!rec)return null;
    if(rec.expiresAt&&rec.expiresAt<=Date.now()){sessions.delete(token);saveSessions().catch(()=>{});return null;}
    return rec.uid;
  };

  const authFailures=new Map();
  const checkRateLimit=(ip)=>{
    const key=ip||'unknown';
    const t=Date.now();
    const list=(authFailures.get(key)||[]).filter(ts=>t-ts<60000);
    if(list.length>=20)fail('尝试过于频繁，请一分钟后再试。',429);
    authFailures.set(key,list);
  };
  const recordAuthFailure=(ip)=>{
    const key=ip||'unknown';
    const t=Date.now();
    const list=(authFailures.get(key)||[]).filter(ts=>t-ts<60000);
    list.push(t);
    authFailures.set(key,list);
  };

  const states=new Map();
  const busy=new Set();
  const touchState=(uid,st)=>{
    states.delete(uid);
    states.set(uid,st);
    if(states.size>MAX_CACHED_STATES){
      for(const key of states.keys()){
        if(!busy.has(key)&&key!==uid){states.delete(key);break;}
      }
    }
  };
  const hashPw=pw=>{const salt=randomBytes(16).toString('hex');return{salt,hash:scryptSync(pw,salt,64).toString('hex')}};
  const verifyPw=(pw,salt,hash)=>{try{return timingSafeEqual(Buffer.from(hash,'hex'),scryptSync(pw,salt,64))}catch{return false}};
  const loadState=async uid=>{
    if(states.has(uid)){
      const existing=states.get(uid);
      touchState(uid,existing);
      return existing;
    }
    let st;
    try{st=JSON.parse(await readFile(path.join(savesDir,uid+'.json'),'utf8'))}catch{st=initial()}
    if(!Array.isArray(st.activePolicies))st.activePolicies=[];
    if(!Array.isArray(st.assignments))st.assignments=[];
    if(!Array.isArray(st.rivalActionsDone))st.rivalActionsDone=[];
    if(!Array.isArray(st.provinceActionsDone))st.provinceActionsDone=[];
    if(!Array.isArray(st.provinceDecrees))st.provinceDecrees=[];
    if(!st.exam)st.exam={nextTurn:4,candidates:[],recruited:[],heldTurn:null};
    if(!Array.isArray(st.exam.candidates))st.exam.candidates=[];
    if(!Array.isArray(st.exam.recruited))st.exam.recruited=[];
    if(!Array.isArray(st.factions))st.factions=initialFactions(st.ministers);
    touchState(uid,st);
    return st;
  };
  const persist=async(uid,next)=>{
    touchState(uid,next);
    await atomicWrite(path.join(savesDir,uid+'.json'),JSON.stringify(next));
  };

  const allowPrivateAiUrl=!requireAuth||env.ALLOW_PRIVATE_AI_URL==='1';
  const localAiFile=path.join(dataDir,'local-ai.json');
  let localAiConfig=null;
  try{localAiConfig=JSON.parse(await readFile(localAiFile,'utf8'))}catch{localAiConfig=null}
  const saveLocalAi=()=>atomicWrite(localAiFile,JSON.stringify(localAiConfig||{}));
  const aiEnvFor=uid=>{
    const isLocal=uid==='local';
    const cfg=isLocal?(localAiConfig||{}):((uid&&users[uid]?.aiConfig)||{});
    const ownKey=decryptSecretSync(cfg.apiKey);
    const hasOwn=!!(ownKey||cfg.provider||cfg.baseUrl||cfg.model);
    const provider=String(cfg.provider||(isLocal?(env.AI_PROVIDER||''):'')).trim().toLowerCase();
    const preset=provider?providerById(provider):null;
    const defaultBase=preset?preset.defaultBaseUrl:(env.AI_BASE_URL||env.DEEPSEEK_BASE_URL||'https://napi.t.e0b.cc/v1');
    const defaultModel=preset?preset.defaultModel:(env.AI_MODEL||env.DEEPSEEK_MODEL||'deepseek-v4-pro');
    const rawEnv={
      AI_PROVIDER:provider,
      AI_API_KEY:ownKey||(isLocal?(env.AI_API_KEY||env.DEEPSEEK_API_KEY||''):''),
      AI_MODEL:cfg.model||defaultModel,
      AI_BASE_URL:(cfg.baseUrl||'').replace(/\/+$/,'')||defaultBase
    };
    const resolved=resolveAiConfig(rawEnv);
    return{
      AI_PROVIDER:resolved.provider,
      AI_API_KEY:resolved.apiKey,
      AI_MODEL:resolved.model,
      AI_BASE_URL:resolved.baseUrl,
      DEEPSEEK_API_KEY:resolved.apiKey,
      DEEPSEEK_MODEL:resolved.model,
      DEEPSEEK_BASE_URL:resolved.baseUrl,
      _own:isLocal?!!localAiConfig:hasOwn,
      _verified:!!(isAiConfigured(rawEnv)&&cfg.verified),
      _requiresKey:resolved.requiresKey
    };
  };
  const aiReady=uid=>{
    const e=aiEnvFor(uid);
    if(!isAiConfigured(e))return false;
    return uid==='local'||e._verified;
  };
  const publicState=(state,aiEnv=env)=>{
    const ev=eventForSeason(state),tr=triggeredEvent(state);
    const configured=isAiConfigured(aiEnv);
    const resolved=resolveAiConfig(aiEnv);
    return{
      state,
      armyCatalog,
      aiConfigured:configured,
      aiVerified:!!(aiEnv&&aiEnv._verified),
      aiProvider:resolved.provider,
      aiModel:resolved.model||null,
      aiBaseUrl:resolved.baseUrl||null,
      aiProviders:AI_PROVIDERS,
      hasOwnAi:!!(aiEnv&&aiEnv._own),
      authRequired:requireAuth,
      policies:policies.map(p=>p.label),
      policyOptions:policies,
      duties:officeDuties,
      provinceRegions:PROVINCE_REGIONS,
      provinceActions:PROVINCE_ACTIONS,
      financeSummary:financeSummaryOf(state),
      techTree,
      civicTree,
      event:ev?{id:ev.id,year:ev.year,title:ev.title,text:ev.text,choices:(ev.choices||[]).map(c=>c.label)}:null,
      triggerEvent:tr?{id:tr.id,title:tr.title,text:tr.text,choices:(tr.choices||[]).map(c=>c.label)}:null
    };
  };
  const readJson=async req=>{
    if(!req.headers['content-type']?.startsWith('application/json'))fail('需要 JSON 请求。',415);
    let raw='';for await(const part of req){raw+=part;if(Buffer.byteLength(raw)>16384)fail('请求过长。',413)}
    try{return JSON.parse(raw)}catch{fail('无效 JSON。',400)}
  };

  return http.createServer(async(req,res)=>{
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data))};
    try{
      const route=new URL(req.url,'http://localhost').pathname;
      const clientIp=req.socket?.remoteAddress||'unknown';
      if(req.method==='POST'&&req.headers.origin){
        const host=req.headers.host||'';
        if(req.headers.origin!=='http://'+host&&req.headers.origin!=='https://'+host)fail('不接受跨站请求。',403);
      }
      const token=(req.headers.authorization||'').replace(/^Bearer\s+/i,'').trim();
      const uid=requireAuth?resolveSession(token):'local';
      const aiEnv=aiEnvFor(uid);

      if(req.method==='GET'&&route!=='/api/game'){
        const rel=route==='/'?'index.html':route.slice(1);
        const ext=rel.includes('.')?rel.split('.').pop().toLowerCase():'';
        if(MIME[ext]){
          const resolved=path.resolve(root,'dist',rel);
          const distRoot=path.resolve(root,'dist');
          if(resolved===distRoot||resolved.startsWith(distRoot+path.sep)){
            try{
              const st=await stat(resolved);
              const etag=`W/"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
              const cacheControl=IMMUTABLE_MEDIA.has(ext)?'public, max-age=86400, stale-while-revalidate=604800':'no-cache';
              const headers={'Content-Type':MIME[ext],'Cache-Control':cacheControl,'ETag':etag,'X-Content-Type-Options':'nosniff','Content-Security-Policy':CSP};
              if(req.headers['if-none-match']===etag){res.writeHead(304,headers);return res.end();}
              let body=await readFile(resolved);
              if(COMPRESSIBLE.has(ext)&&body.length>1024){
                const ae=String(req.headers['accept-encoding']||'');
                headers['Vary']='Accept-Encoding';
                if(ae.includes('br')){body=await brotliAsync(body);headers['Content-Encoding']='br';}
                else if(ae.includes('gzip')){body=await gzipAsync(body);headers['Content-Encoding']='gzip';}
              }
              res.writeHead(200,headers);
              return res.end(body);
            }catch{return send(404,{error:'未找到资源。'})}
          }
        }
        return send(404,{error:'未找到页面。'});
      }

      if(req.method==='GET'&&route==='/api/game'){
        if(requireAuth&&!uid)return send(401,{error:'请先登录。'});
        return send(200,publicState(await loadState(uid),aiEnv));
      }

      if(req.method==='POST'&&(route==='/api/signup'||route==='/api/login')){
        checkRateLimit(clientIp);
        const a=await readJson(req);
        const username=String(a.username||'').trim();
        const password=String(a.password||'');
        if(!/^[\w\u4e00-\u9fa5]{2,20}$/.test(username))fail('用户名需为 2—20 位字母、数字、下划线或中文。',400);
        if(password.length<6||password.length>64)fail('密码需为 6—64 位。',400);
        let user=Object.values(users).find(u=>u.username===username);
        if(route==='/api/signup'){
          if(user)fail('该用户名已被注册。',409);
          user={id:randomUUID(),username,...hashPw(password),aiConfig:{}};
          users[user.id]=user;
          await saveUsers();
          await persist(user.id,initial());
        }else{
          if(!user||!verifyPw(password,user.salt,user.hash)){recordAuthFailure(clientIp);fail('用户名或密码错误。',401);}
        }
        const t=randomBytes(24).toString('hex');
        sessions.set(t,{uid:user.id,expiresAt:Date.now()+SESSION_TTL_MS});
        await saveSessions();
        return send(200,{token:t,...publicState(await loadState(user.id),aiEnvFor(user.id))});
      }

      if(req.method==='POST'&&route==='/api/aiconfig'){
        if(requireAuth&&!uid)return send(401,{error:'请先登录。'});
        const a=await readJson(req);
        const provider=String(a.provider||'').trim().toLowerCase();
        if(provider&&!providerById(provider))fail('不支持的 AI 服务商。',400);
        const preset=provider?providerById(provider):null;
        const safeBase=validateAiBaseUrl(a.baseUrl||(preset?preset.defaultBaseUrl:''),{allowPrivate:allowPrivateAiUrl});
        const rawKey=String(a.apiKey||'').trim();
        const model=String(a.model||'').trim();
        if(uid==='local'){
          localAiConfig={provider,apiKey:rawKey?await encryptSecret(rawKey):'',model,baseUrl:safeBase,verified:false};
          await saveLocalAi();
        }else{
          const u=users[uid];
          if(u){
            u.aiConfig={provider,apiKey:rawKey?await encryptSecret(rawKey):'',model,baseUrl:safeBase,verified:false};
            await saveUsers();
          }
        }
        return send(200,publicState(await loadState(uid),aiEnvFor(uid)));
      }

      if(req.method==='POST'&&route==='/api/aitest'){
        if(requireAuth&&!uid)return send(401,{error:'请先登录。'});
        const a=await readJson(req);
        const provider=String(a.provider||'').trim().toLowerCase();
        if(provider&&!providerById(provider))fail('不支持的 AI 服务商。',400);
        const preset=provider?providerById(provider):null;
        const safeBase=validateAiBaseUrl(a.baseUrl||(preset?preset.defaultBaseUrl:''),{allowPrivate:allowPrivateAiUrl});
        const cfg={provider,apiKey:String(a.apiKey||'').trim(),model:String(a.model||'').trim(),baseUrl:safeBase};
        const testEnv={
          AI_PROVIDER:cfg.provider,
          AI_API_KEY:cfg.apiKey,
          AI_MODEL:cfg.model||(preset?preset.defaultModel:'')||env.AI_MODEL||env.DEEPSEEK_MODEL||'deepseek-v4-pro',
          AI_BASE_URL:cfg.baseUrl||env.AI_BASE_URL||env.DEEPSEEK_BASE_URL||'https://napi.t.e0b.cc/v1'
        };
        const result=await testAiConnectivity(testEnv,fetcher);
        if(result.ok){
          if(uid==='local'){
            localAiConfig={provider:cfg.provider,apiKey:cfg.apiKey?await encryptSecret(cfg.apiKey):'',model:cfg.model,baseUrl:cfg.baseUrl,verified:true};
            await saveLocalAi();
          }else{
            const u=users[uid];
            if(u){
              u.aiConfig={provider:cfg.provider,apiKey:cfg.apiKey?await encryptSecret(cfg.apiKey):'',model:cfg.model,baseUrl:cfg.baseUrl,verified:true};
              await saveUsers();
            }
          }
        }
        return send(200,result);
      }

      if(req.method==='POST'&&route==='/api/admin'){
        checkRateLimit(clientIp);
        if(!env.ADMIN_KEY)fail('未启用管理功能。',403);
        const a=await readJson(req);
        if(!safeEq(a.adminKey,env.ADMIN_KEY)){recordAuthFailure(clientIp);fail('管理密钥错误。',403);}
        const list=[];
        for(const u of Object.values(users)){
          let st=null;
          try{st=JSON.parse(await readFile(path.join(savesDir,u.id+'.json'),'utf8'))}catch{st=initial()}
          list.push({id:u.id,username:u.username,turn:st.turn,year:1628+Math.floor(st.turn/4),ending:st.ending,stats:st.stats,privy:st.privy,hasAi:!!(u.aiConfig&&u.aiConfig.apiKey),decisions:(st.log||[]).map(e=>({year:e.year,season:e.season,decree:e.decree,mode:e.mode}))});
        }
        list.sort((a,b)=>b.turn-a.turn);
        return send(200,{users:list});
      }

      if(req.method==='POST'&&['/api/turn','/api/reset','/api/chat','/api/office','/api/army','/api/rival','/api/policy','/api/assignment','/api/exam','/api/province','/api/logout'].includes(route)){
        if(requireAuth&&!uid)return send(401,{error:'请先登录。'});
        if(route==='/api/logout'){if(token){sessions.delete(token);await saveSessions()}return send(200,{ok:true})}
        const a=await readJson(req);
        const state=await loadState(uid);
        if(busy.has(uid))fail('当前奏折正在推演，请稍后重试。',409);busy.add(uid);
        try{
          if(route==='/api/reset'){if(a.gameId!==state.id||a.revision!==state.revision)fail('存档已更新，请刷新。',409);const ni=initial();ni.tokensUsed=state.tokensUsed||0;await persist(uid,ni);}
          else if(route==='/api/turn'){
            if(!aiReady(uid))fail('请先配置并测试你自己的 AI 模型，通过连通性测试后方可游玩。',403);
            if((state.tokensUsed||0)+TURN_TOKEN_COST>TOKEN_BUDGET)fail('本局 AI 推演额度已用完。',429);
            if(validateAction(state,a)){const result=await simulate(state,a,aiEnv,fetcher);const next=settle(state,a,result);if(a.mode==='ai')next.tokensUsed=(state.tokensUsed||0)+TURN_TOKEN_COST;await persist(uid,next);}
          }
          else if(route==='/api/chat'){
            if(!aiReady(uid))fail('请先配置并测试你自己的 AI 模型，通过连通性测试后方可游玩。',403);
            if((state.tokensUsed||0)+CHAT_TOKEN_COST>TOKEN_BUDGET)fail('本局 AI 推演额度已用完。',429);
            if(validateRequest(state,a)){const r=await chat(state,a.ministerId,a.message,aiEnv,fetcher);const next=applyChat(state,a,r);if(isAiConfigured(aiEnv))next.tokensUsed=(state.tokensUsed||0)+CHAT_TOKEN_COST;await persist(uid,next);return send(200,{...publicState(next,aiEnv),reply:r.reply,relationDelta:r.relationDelta,loyaltyDelta:r.loyaltyDelta});}
          }
          else if(route==='/api/office'){if(validateRequest(state,a))await persist(uid,applyOffice(state,a));}
          else if(route==='/api/army'){if(validateRequest(state,a))await persist(uid,applyArmy(state,a));}
          else if(route==='/api/rival'){if(validateRequest(state,a))await persist(uid,applyRivalAction(state,a));}
          else if(route==='/api/policy'){if(validateRequest(state,a))await persist(uid,applyPolicy(state,a));}
          else if(route==='/api/assignment'){if(validateRequest(state,a))await persist(uid,applyAssignment(state,a));}
          else if(route==='/api/exam'){if(validateRequest(state,a))await persist(uid,applyExam(state,a));}
          else if(route==='/api/province'){if(validateRequest(state,a))await persist(uid,applyProvinceAction(state,a));}
          return send(200,publicState(states.get(uid),aiEnv));
        }finally{busy.delete(uid)}
      }

      send(404,{error:'未找到页面。'});
    }catch(e){send(e.status||500,{error:e.status?e.message:'存档操作失败，本次未确认结算，请刷新检查。'})}
  });
}

export async function loadDotEnvOverride(envPath=path.join(root,'.env'),targetEnv=process.env){
  let raw='';
  try{raw=await readFile(envPath,'utf8')}catch{return targetEnv}
  for(const line of raw.split(/\r?\n/)){
    const trimmed=line.trim();
    if(!trimmed||trimmed.startsWith('#'))continue;
    const eq=trimmed.indexOf('=');
    if(eq<=0)continue;
    const key=trimmed.slice(0,eq).trim();
    let val=trimmed.slice(eq+1).trim();
    if((val.startsWith('"')&&val.endsWith('"'))||(val.startsWith("'")&&val.endsWith("'")))val=val.slice(1,-1);
    if(val!=='')targetEnv[key]=val;
  }
  return targetEnv;
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
  await loadDotEnvOverride();
  const server=await createGameServer();
  const host=process.env.HOST||'127.0.0.1';
  server.listen(Number(process.env.PORT||3210),host,()=>console.log(`大明余烬：http://${host}:${server.address().port}`));
}
