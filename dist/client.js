const $=id=>document.getElementById(id),names=['国库','民心','军备','朝局'];
let game=null,busy=false,modal=null,returnFocus=null,orders=[],eventChoice=-1,trigChoice=-1,mode='ai',decree='',policy=-1,filter='全部',courtSort='default',armyFilter='全部',treeTab='tech',selected=null,chats={},pendingRequest=null,privyRelease=0;
let portraits={};
let token=localStorage.getItem('ming-token')||null;
const aiReady=()=>!!game&&(game.authRequired?game.aiVerified:game.aiConfigured);

function provinceStatus(p){
  if(p.garrison<=28)return '兵弱';
  if(p.popular<=30)return '民变';
  if(p.develop<=42&&p.popular<=42)return '旱灾';
  if(p.garrison>=58&&p.develop<=45)return '边警';
  if(p.develop<=30)return '凋敝';
  if(p.popular>=66&&p.develop>=62)return '繁荣';
  if(p.popular>=55&&p.develop>=55)return '富庶';
  return '平稳';
}

const el=(tag,value='',cls='')=>{const e=document.createElement(tag);e.textContent=value;if(cls)e.className=cls;return e};
const button=(label,fn,cls='')=>{const b=el('button',label,cls);b.type='button';b.onclick=()=>{if(!busy)fn()};return b};
const state=()=>game.state;
const minister=id=>state().ministers?.find(m=>m.id===id);
const province=id=>state().provinces?.find(p=>p.id===id);
const office=id=>state().offices?.find(o=>o.id===id);
const personName=id=>minister(id)?.name||'无';
const activeEvent=()=>game.event??state().event??null;
const triggerEvent=()=>game.triggerEvent??state().triggerEvent??null;
const nodeRevealed=n=>!n.hidden||(n.reveal&&((n.reveal.tech&&(state().tech.unlocked||[]).includes(n.reveal.tech))||(n.reveal.civic&&(state().civic.unlocked||[]).includes(n.reveal.civic))||(n.reveal.flag&&(state().flags||[]).includes(n.reveal.flag))));
const unitVisible=u=>!u||!u.requires||(state().tech.unlocked||[]).includes(u.requires);
const visibleComposition=comp=>(comp||[]).filter(c=>unitVisible(game.armyCatalog?.units?.[c.unitId]));
const statNames={treasury:'国库',popular:'民心',garrison:'军备',court:'朝局'};
const effectText=d=>Object.entries(d||{}).map(([k,v])=>(statNames[k]||k)+(v>=0?'+':'')+v+(k==='treasury'?'万两':'')).join(' · ');
const deltaText=d=>d.map((v,i)=>names[i]+(v>=0?' +':' ')+v+(i===0?'万两':'')).join(' / ');
const seasonOf=t=>['春','夏','秋','冬'][t%4];
const reignOf=t=>'崇祯 '+(1+Math.floor(t/4))+' 年 · '+seasonOf(t);

function syncChatsFromState(){
  const next={};
  for(const c of (state()?.counsel||[])){
    if(!c?.ministerId)continue;
    const list=next[c.ministerId]||(next[c.ministerId]=[]);
    list.push({who:'me',text:c.message},{who:'them',text:c.reply||'…'});
  }
  chats=next;
}

function clearSessionDrafts(){
  orders=[];eventChoice=-1;trigChoice=-1;decree='';policy=-1;privyRelease=0;
  filter='全部';selected=null;chats={};pendingRequest=null;
}

function say(message,error=false){
  $('status').textContent=message;
  $('status').classList.toggle('error',error);
  $('modal-status').textContent=message;
  $('modal-status').classList.toggle('error',error);
}

function setBusy(kind){
  const msg=kind==='turn'?'正在推演天下局势，约需数十秒……':kind==='chat'?'大臣正在回话……':'正在处理……';
  $('busy-msg').textContent=msg;
  $('busy-overlay').hidden=false;
}

function synchronize(){
  const ended=!!game?.state.ending;
  document.querySelectorAll('button,input,textarea,select').forEach(e=>e.disabled=busy||e.dataset.disabled==='true');
  document.querySelectorAll('[data-command]').forEach(e=>{
    const isTurnBtn=e.id==='btn-turn';
    e.hidden=ended&&isTurnBtn;
    e.disabled=busy||!game;
  });
  $('btn-turn').disabled=busy||!game||ended||!aiReady();
  $('retry').hidden=!pendingRequest||ended;
  $('reload').hidden=!pendingRequest||ended;
  $('reset').disabled=busy||!game;
  $('modal-retry').hidden=!pendingRequest;
  $('modal-reload').hidden=!pendingRequest;
  document.querySelectorAll('#map .prov').forEach(e=>{
    e.setAttribute('aria-disabled',String(busy));
    e.setAttribute('tabindex',busy?'-1':'0');
  });
  $('busy-overlay').hidden=!busy;
  $('logout').hidden=!game?.authRequired;
  $('btn-ai').disabled=busy||!game;
}

async function api(url,body){
  let r;
  try{
    r=await fetch(url,{
      method:body?'POST':'GET',
      headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},
      body:body?JSON.stringify(body):undefined,
      signal:AbortSignal.timeout(900000)
    });
  }catch{
    throw Error('网络中断或请求超时，未确认结果。请重试原请求或重新读取存档。');
  }
  let data;
  try{data=await r.json();}catch{throw Error('服务器返回异常，请重新读取存档。');}
  if(!r.ok){const err=Error(data.error||'请求失败，请稍后重试。');err.status=r.status;throw err;}
  return data;
}

function metrics(entries){
  const grid=el('div','','metrics');
  for(const [name,value] of entries){
    const d=el('div');
    d.append(el('small',name),el('strong',value??'未记载'));
    grid.append(d);
  }
  return grid;
}

function metricBarGrid(entries){
  const grid=el('div','','metrics metrics-bars');
  for(const [name,value,pct,hint] of entries){
    const d=el('div');
    const level=pct===null?'':(pct>=62?' lvl-good':pct<=30?' lvl-bad':' lvl-mid');
    d.className=level.trim();
    d.append(el('small',name),el('strong',value??'未记载'));
    if(pct!==null){
      const bar=el('div','','bar');
      const fill=el('i');
      fill.style.width=Math.max(0,Math.min(100,pct))+'%';
      bar.append(fill);
      d.append(bar);
    }
    if(hint)d.append(el('small',hint,'metric-hint'));
    grid.append(d);
  }
  return grid;
}

function portrait(m,large=false,clsExtra=''){
  const wrap=el('div','',(large?'portrait large':'portrait')+(clsExtra?' '+clsExtra:''));
  const meta=portraits[m.id];
  if(meta?.file){
    const img=document.createElement('img');
    img.src=meta.file;
    img.alt=m.name+'人物画像';
    img.loading='lazy';
    img.onerror=()=>{wrap.replaceChildren(el('span',m.name),el('small','画像暂不可用'));};
    wrap.append(img);
  }else{
    wrap.append(el('span',m.name),el('small','暂无可靠画像'));
  }
  return wrap;
}

function decorateDetail(title){
  const body=$('modal-body');
  const kind=/兵部|军队|敌情|兵种编制/.test(title)?'army':/科技|市政|地方/.test(title)?'craft':'court';
  const subtitles={army:'金戈铁马 · 整军经武',craft:'格物利民 · 经略山河',court:'九重宫阙 · 共议天下'};
  const hero=el('section','','detail-hero');
  const img=document.createElement('img');
  img.src='/scenes/'+kind+'.webp';
  img.alt={army:'明军列阵于边关城下',craft:'工匠与水乡市镇',court:'明代宫廷与朝臣'}[kind];
  img.className='detail-scene';
  if(body.dataset.armyId){
    img.src=game.armyCatalog?.armies[body.dataset.armyId]?.image||img.src;
    img.alt=title.split(' · ')[0]+'军阵示意';
  }
  const text=el('div','','detail-heading');
  text.append(
    el('small',subtitles[kind]),
    el('h2',title.split(' · ')[0]),
    el('p',title.includes(' · ')?title.split(' · ').slice(1).join(' · '):'阅览档案 · 运筹帷幄')
  );
  const person=[...(state().ministers||[]),...(state().rivals||[])].find(p=>title.startsWith(p.name+' · '));
  if(person&&portraits[person.id]?.file){
    const likeness=document.createElement('img');
    likeness.src=portraits[person.id].file;
    likeness.alt=person.name+'人物画像';
    likeness.className='hero-person';
    hero.append(likeness);
  }
  hero.append(img,text);
  body.prepend(hero);
  $('modal').dataset.theme=kind;
}

function openModal(title,build,{allowAfterEnding=true}={}){
  if(busy)return;
  if(!allowAfterEnding&&state().ending)return;
  if(!modal)returnFocus=document.activeElement;
  modal={title,build};
  $('modal-title').textContent=title;
  $('modal-body').replaceChildren();
  delete $('modal-body').dataset.armyId;
  build($('modal-body'));
  decorateDetail(title);
  $('overlay').hidden=false;
  $('modal-body').scrollTop=0;
  document.body.classList.add('modal-open');
  $('modal-status').textContent='';
  synchronize();
  $('close').focus();
}

function refreshModal(){
  if(!modal)return;
  const scrollTop=$('modal-body').scrollTop;
  $('modal-body').replaceChildren();
  delete $('modal-body').dataset.armyId;
  modal.build($('modal-body'));
  decorateDetail(modal.title);
  $('modal-body').scrollTop=scrollTop;
  synchronize();
}

function closeModal(){
  if(busy)return;
  $('overlay').hidden=true;
  document.body.classList.remove('modal-open');
  modal=null;
  returnFocus?.focus();
}

function render(){
  const s=state();
  const lastLog=(s.log&&s.log.length)?s.log[s.log.length-1]:null;
  const lastD=lastLog?lastLog.delta:null;
  const fin=game.financeSummary||null;
  const privyD=lastLog?.detail?.privyDelta||0;
  $('stats').replaceChildren(...[
    ['国库',s.stats[0],true,0,s.stats[0]<=0],
    ['内库',s.privy,true,null,false],
    ['民心',s.stats[1],false,1,s.stats[1]<=25],
    ['军备',s.stats[2],false,2,s.stats[2]<=25],
    ['朝局',s.stats[3],false,3,s.stats[3]<=25]
  ].map(([n,v,silver,di,danger])=>{
    const dv=di!==null&&lastD?lastD[di]:(n==='内库'?privyD:0);
    const cls='stat'+(danger?' is-danger':'')+(dv>0?' delta-up':dv<0?' delta-down':'');
    const d=el('div','',cls);
    const head=el('div','','stat-head');
    head.append(el('span',n));
    if(danger)head.append(el('em','危','stat-warn'));
    else if(dv)head.append(el('em',(dv>0?'↑ +':'↓ ')+dv+(silver?'万':''),'delta-pill '+(dv>0?'up':'down')));
    d.append(head,el('strong',silver?(v??0)+' 万两':(v??0)+' /100'));
    if(silver){
      if(n==='国库'){
        const txt=fin?(`净${fin.net>=0?'+':''}${fin.net}万/季（+${fin.income}/-${fin.totalOut}）`):'太仓现银';
        const sm=el('small',txt,fin&&fin.net<0?'down':'');
        sm.title=fin?`岁入 ${fin.income} 万两；军费 ${fin.military} + 宗室 ${fin.clan} + 官俸 ${fin.bureau} = ${fin.totalOut} 万两/季`:'';
        d.append(sm);
      }else{
        d.append(el('small','私帑 · 季+5万两'));
      }
    }else{
      const bar=el('div','','bar');
      const fill=el('i');
      fill.style.width=Math.max(0,Math.min(100,v||0))+'%';
      bar.append(fill);
      d.append(bar);
      if(dv)d.append(el('small',(dv>0?'上季 +':'上季 ')+dv,dv>0?'up':'down'));
    }
    return d;
  }));

  $('ending').hidden=!s.ending;
  $('ending').textContent=s.ending?'终局 · '+s.ending:'';
  $('reign').textContent=s.ending?'终局 · '+s.ending:reignOf(s.turn);
  $('date').textContent=s.ending?'执政 '+(1+Math.floor(s.turn/4))+' 年':reignOf(s.turn);
  $('title').textContent=s.ending||s.title;
  $('story').textContent=s.story;

  const ev=activeEvent(),tr=triggerEvent();
  $('event').replaceChildren();
  if(ev){
    $('event').append(el('h4',ev.title),el('p',ev.text));
    if(ev.choices?.length)$('event').append(el('small','抉择请在下旨推演中选择'));
  }
  if(tr){
    $('event').append(el('h4',tr.title+' · 突发'),el('p',tr.text));
    if(tr.choices?.length)$('event').append(el('small','突发抉择请在下旨推演中选择'));
  }
  if(!ev&&!tr)$('event').append(el('p','本季暂无新奏。'));

  const f=s.frontier||{};
  $('frontier').replaceChildren(el('p','后金威胁 '+(f.manchu??0)+' /100 · 关系 '+(f.relations??0)+' /100'));
  if(f.manchu>=80)$('frontier').append(el('strong','破关在即！','warning'));

  renderOrders();
  renderPolicies();
  renderAssignments();

  $('pending').replaceChildren(...(s.pending||[]).map(e=>el('p',reignOf(e.due)+' 预计：'+e.text)));
  if(!s.pending?.length)$('pending').append(el('p','暂无排定后续事件。'));

  $('log').replaceChildren(...[...(s.log||[])].reverse().map(e=>{
    const d=el('details');
    d.append(
      el('summary',e.year+'年'+(e.season||'')+' · '+e.decree),
      el('p','AI 推演'),
      el('p',e.narrative),
      el('p',deltaText(e.delta))
    );
    for(const t of e.reactions||[])d.append(el('p',t));
    for(const t of e.due||[])d.append(el('p','后果兑现：'+t));
    return d;
  }));
  if(!s.log?.length)$('log').append(el('p','尚无朱批。'));

  renderMap();
  synchronize();
}

function renderOrders(){
  const target=$('orders');
  target.replaceChildren();
  orders.forEach((o,i)=>{
    const row=el('div','','order');
    row.append(
      el('span',personName(o.ministerId)+' · '+o.task+(o.target?' / '+province(o.target)?.name:'')),
      ...(state().ending?[]:[button('撤回',()=>{orders.splice(i,1);renderOrders();refreshModal()})])
    );
    target.append(row);
  });
  if(!orders.length)target.append(el('p','暂无待发命令。'));
}

function renderPolicies(){
  const target=$('policies');
  const ap=state().activePolicies||[];
  target.replaceChildren();
  if(!ap.length){target.append(el('p','尚无施行国策。'));return;}
  for(const p of ap){
    const row=el('div','','order');
    row.append(
      el('span',p.label+(p.enacted?' · 施行于 '+p.enacted.year+'年'+p.enacted.season:'')),
      ...(state().ending?[]:[button('废除',()=>policyAction({action:'abolish',policyIndex:p.index}))])
    );
    target.append(row);
  }
}
function policyAction(action){mutate('/api/policy',action,'policy')}

function renderAssignments(){
  const target=$('assignments');
  const asg=state().assignments||[];
  target.replaceChildren();
  if(!asg.length){target.append(el('p','暂无现行差遣。'));return;}
  for(const a of asg){
    const row=el('div','','order');
    row.append(
      el('span',personName(a.ministerId)+' · '+a.task+(a.since?' · 始于 '+a.since.year+'年'+a.since.season:'')),
      ...(state().ending?[]:[button('召回',()=>assignmentAction({action:'recall',ministerId:a.ministerId}))])
    );
    target.append(row);
  }
}
function assignmentAction(action){mutate('/api/assignment',action,'assignment')}

function renderMap(){
  const s=state();
  const lastLog=(s.log&&s.log.length)?s.log[s.log.length-1]:null;
  const prefix=s.turn+':';
  const doneProvinceIds=(s.provinceActionsDone||[]).filter(k=>k.startsWith(prefix)).map(k=>k.slice(prefix.length));
  renderCampaignMap({
    svg:$('map'),
    provinces:s.provinces||[],
    status:provinceStatus,
    year:1628+Math.floor((s.turn||0)/4),
    frontier:s.frontier||null,
    lastProvinces:lastLog?.detail?.provinces||[],
    doneProvinceIds,
    open:p=>{if(!busy)openModal(p.name+' · 地方奏报',b=>buildProvince(b,p.id));}
  });
  $('legend').replaceChildren(...Object.entries(CAMPAIGN_COLORS).map(([name,color])=>{
    const item=el('span');
    const dot=el('i');
    dot.style.background=color;
    item.append(dot,document.createTextNode(name));
    return item;
  }));
}

function field(label,node){const wrap=el('label',label,'field');wrap.append(node);return wrap}
function input(max,placeholder){const i=document.createElement('input');i.maxLength=max;i.placeholder=placeholder;return i}
function select(entries){const s=document.createElement('select');for(const [value,label] of entries)s.append(new Option(label,value));return s}

function buildProvince(b,id){
  const s=state();
  const p=province(id);
  const st=provinceStatus(p);
  const reg=(game.provinceRegions||{})[id]||{};
  const ended=!!s.ending;
  const doneKey=`${s.turn}:${id}`;
  const done=(s.provinceActionsDone||[]).includes(doneKey);

  const head=el('div','','sub-banner');
  const tags=el('div','','tag-row');
  const stCls=(st==='民变'||st==='旱灾'||st==='边警'||st==='凋敝'||st==='兵弱')?'pill-neg':(st==='繁荣'||st==='富庶')?'pill-pos':'pill-neu';
  tags.append(el('span','态势 · '+st,'status-pill '+stCls));
  if(reg.tag)tags.append(el('span',reg.tag,'status-pill pill-gold'));
  if(done)tags.append(el('span','本季已施政','status-pill pill-pos'));
  head.append(tags);
  if(reg.role)head.append(el('p',reg.role,'sub-desc'));
  b.append(head);

  b.append(metricBarGrid([
    ['税赋',p.tax+'/100',p.tax,'影响全国岁入'],
    ['民心',p.popular+'/100',p.popular,p.popular<=30?'民变警戒':'安居乐业'],
    ['军备',p.garrison+'/100',p.garrison,p.garrison<=28?'防务空虚':'营伍完备'],
    ['发展',p.develop+'/100',p.develop,p.develop<=30?'田亩荒芜':'农商兴旺']
  ]));

  const actions=game.provinceActions||[];
  if(actions.length){
    b.append(el('h3','地方经略 · 本季政令'+(done?'（本季已施）':'（每省每季限施一策）')));
    const grid=el('div','','action-card-grid');
    for(const act of actions){
      if(act.scope==='coastal'&&!reg.coastal)continue;
      const card=el('section','','action-card'+(done?' is-done':''));
      const top=el('div','','action-card-head');
      top.append(el('h4',act.label),el('span',act.cost>0?('耗 '+act.cost+' 万两'):'紧急筹饷',act.cost>0?'cost-tag':'cost-tag gain'));
      const fx=el('div','','fx-list');
      fx.append(el('span','＋ '+act.pos,'tag-pos'),el('span','－ '+act.neg,'tag-neg'));
      card.append(top,fx);
      if(!ended){
        const lack=s.stats[0]<act.cost;
        const btn=button(done?'本季已施政':lack?('国库不足（需'+act.cost+'万两）'):('施行 · '+act.label),()=>provinceAction({provinceId:id,action:act.id}),act.id==='levy'?'':'primary');
        if(done||lack){btn.dataset.disabled='true';btn.disabled=true;}
        card.append(btn);
      }
      grid.append(card);
    }
    b.append(grid);
  }

  b.append(el('h3','本省驻军'));
  buildArmies(b,id);
}

function buildArmies(b,id=null){
  const s=state();
  const allArmies=(s.armies||[]).filter(a=>!id||a.province===id);
  if(!allArmies.length){b.append(el('p','暂无驻军记录。'));return;}
  const ended=!!s.ending;

  if(!id){
    const totalMen=allArmies.reduce((sum,a)=>sum+(a.men||0),0);
    const armyCost=Math.round(totalMen*0.0005);
    const avgMorale=Math.round(allArmies.reduce((sum,a)=>sum+(a.morale||0),0)/allArmies.length);
    const noCmdr=allArmies.filter(a=>!a.commander).length;
    b.append(metricBarGrid([
      ['全国总兵力',totalMen.toLocaleString('zh-CN')+' 人',null,'共 '+allArmies.length+' 支部队'],
      ['每季军费',armyCost+' 万两',null,s.stats[0]<armyCost?'国库不足，欠饷危局':'太仓可支'],
      ['全军平均士气',avgMorale+'/100',avgMorale,avgMorale<50?'军心浮躁':'士气尚可'],
      ['缺将部队',noCmdr+' 支',null,'有将领每季训练 +1']
    ]));
    const filterRow=el('div','','filter-chips');
    for(const f of ['全部','边军','水师','步兵','骑兵','京营','缺将']){
      filterRow.append(button(f,()=>{armyFilter=f;refreshModal();},armyFilter===f?'selected':''));
    }
    b.append(filterRow);
  }

  const armies=id?allArmies:allArmies.filter(a=>armyFilter==='全部'?true:armyFilter==='缺将'?!a.commander:a.unitType===armyFilter);
  if(!armies.length){b.append(el('p','此筛选条件下暂无部队。'));return;}

  const grid=el('div','','army-grid');
  for(const a of armies){
    const card=el('section','','army-card military-card');
    const art=document.createElement('img');
    art.src=game.armyCatalog?.armies[a.id]?.image||'/scenes/army.webp';
    art.alt=a.name+'军阵示意';
    art.className='card-scene';
    art.loading='lazy';
    card.append(art);
    const metaRow=el('div','','tag-row');
    metaRow.append(el('span',a.unitType||'未分类','status-pill pill-gold'),el('span',province(a.province)?.name||a.province,'status-pill pill-neu'));
    if(!a.commander)metaRow.append(el('span','缺将','status-pill pill-neg'));
    card.append(
      metaRow,
      el('h3',a.name),
      el('p','主将：'+personName(a.commander)+' · 季饷约 '+Math.round((a.men||0)*0.0005)+' 万两'),
      metricBarGrid([
        ['兵力',Number(a.men).toLocaleString('zh-CN')+' 人',null,''],
        ['士气',a.morale+'/100',a.morale,''],
        ['训练',a.training+'/100',a.training,''],
        ['装备',a.equipment+'/100',a.equipment,'']
      ])
    );
    const roster=armyComposition(a.men,visibleComposition(game.armyCatalog?.armies[a.id]?.composition));
    const tags=el('div','','unit-tags');
    for(const row of roster)tags.append(el('span',game.armyCatalog.units[row.unitId].name+' '+row.percent+'%'));
    card.append(
      tags,
      button('查看兵种 · '+roster.length+' 类',()=>openModal(a.name+' · 兵种编制',body=>buildArmyDetail(body,a.id)),'army-detail-button')
    );
    if(!ended){
      const cmdr=el('div','','row');
      const sel=select([['','指派将领'],...s.ministers.filter(m=>m.alive).sort((x,y)=>y.ability.military-x.ability.military).map(m=>[m.id,m.name+'（兵'+m.ability.military+'）'])]);
      cmdr.append(field('将领',sel),button('任命',()=>{if(sel.value)armyAction({action:'appoint',armyId:a.id,ministerId:sel.value});}));
      if(a.commander)cmdr.append(button('解职',()=>armyAction({action:'dismiss',armyId:a.id})));
      card.append(cmdr);
    }
    grid.append(card);
  }
  b.append(grid);
}

function buildArmyDetail(b,id){
  const a=state().armies.find(x=>x.id===id);
  if(!a)return;
  b.dataset.armyId=id;
  const def=game.armyCatalog?.armies[id];
  b.append(
    el('p',(province(a.province)?.name||a.province)+' · '+a.unitType+' · 统帅 '+personName(a.commander),'badge'),
    metricBarGrid([
      ['总兵力',a.men.toLocaleString('zh-CN')+' 人',null,''],
      ['士气',a.morale+'/100',a.morale,''],
      ['训练',a.training+'/100',a.training,''],
      ['装备',a.equipment+'/100',a.equipment,'']
    ]),
    el('h3','编制兵种'),
    el('p','兵种人数按当前总兵力与编制比例折算；伤亡或解锁新科技兵种后同步更新。')
  );
  const rows=armyComposition(a.men,visibleComposition(def?.composition));
  const grid=el('div','','unit-grid');
  for(const row of rows){
    const unit=game.armyCatalog.units[row.unitId];
    const card=el('article','','unit-card');
    const img=document.createElement('img');
    img.src=unit.image;
    img.alt=unit.name+'装备示意';
    img.loading='lazy';
    img.onerror=()=>{img.src='/scenes/army.webp';img.onerror=null;};
    const info=el('div','','unit-info');
    info.append(
      el('small',unit.role),
      el('h4',unit.name),
      el('strong',row.men.toLocaleString('zh-CN')+' 人'),
      el('span','占全军 '+row.percent+'%','unit-share'),
      el('p',unit.equipment)
    );
    const bar=el('div','','bar');
    const fill=el('i');
    fill.style.width=Math.min(100,row.percent)+'%';
    bar.append(fill);
    info.append(bar);
    card.append(img,info);
    grid.append(card);
  }
  b.append(grid,button('返回军队名册',()=>openModal('兵部 · 军队名册',buildArmies)));
}

function buildRivals(b){
  const s=state();
  const doneList=s.rivalActionsDone||[];
  const mkBtn=(r,actName,cost,tip)=>{
    const done=doneList.includes(`${s.turn}:${r.id}:${actName}`);
    const lack=s.stats[0]<cost;
    const btn=button(done?(actName+' · 本季已行'):`${actName}（${cost}万两）`,()=>rivalAction({rivalId:r.id,action:actName}));
    btn.title=tip;
    if(done||lack){btn.dataset.disabled='true';btn.disabled=true;}
    return btn;
  };
  for(const [side,label] of [['后金','后金 · 大清诸王'],['流寇','流寇 · 农民军首领']]){
    b.append(el('h3',label));
    const grid=el('div','','army-grid');
    for(const r of (s.rivals||[]).filter(x=>x.side===side)){
      const card=el('section','','army-card rival-card'+(r.alive?'':' deceased'));
      card.append(
        portrait(r,false,'rival-portrait'),
        el('small',r.title+(r.alive?'':' · 已故')),
        el('h3',r.name),
        el('p',r.bio),
        metricBarGrid([
          ['军力',r.strength+'/100',r.strength,''],
          ['野心',r.ambition+'/100',r.ambition,''],
          ['关系',r.relation+'/100',r.relation,''],
          ['势力',r.influence+'/100',r.influence,'']
        ])
      );
      if(r.alive&&!s.ending){
        const actions=el('div','','row');
        if(r.side==='流寇')actions.append(
          mkBtn(r,'围剿',40,'耗40万两 · 敌军力-8'),
          mkBtn(r,'招抚',30,'耗30万两 · 敌军力-10 · 关系+15')
        );
        if(r.side==='后金')actions.append(mkBtn(r,'议和',40,'耗40万两 · 朝局-2 · 威胁-8 · 关系+15'));
        actions.append(mkBtn(r,'离间',20,'耗20万两 · 野心-10 · 敌军力-3'));
        card.append(actions);
      }
      grid.append(card);
    }
    b.append(grid);
  }
}

function buildReport(b){
  const s=state();
  const fin=game.financeSummary||null;
  const last=s.log&&s.log.length?s.log[s.log.length-1]:null;
  const det=last?.detail||null;

  // Overall situation verdict badge
  const crisisProvs=(s.provinces||[]).filter(p=>['民变','旱灾','边警'].includes(provinceStatus(p)));
  const posScore=last?last.delta.slice(1).filter(v=>v>0).length+(last.delta[0]>0?1:0):0;
  const negScore=last?last.delta.slice(1).filter(v=>v<0).length+(det?.fiscalCrisis?2:0)+(det?.frontierBreakout?2:0):0;
  const verdict=s.ending?['终局 · '+s.ending,'pill-gold']:(det?.fiscalCrisis||det?.frontierBreakout||s.stats.slice(1).some(v=>v<=25)||negScore>posScore+1)?['时局告急 · 亟须决断','pill-neg']:(posScore>negScore)?['国势向好 · 政令初显','pill-pos']:['喜忧参半 · 审势而行','pill-gold'];

  const head=el('div','','sub-banner');
  const headTags=el('div','','tag-row');
  headTags.append(el('span',s.ending?'终局复盘':reignOf(s.turn),'status-pill pill-neu'),el('span',verdict[0],'status-pill '+verdict[1]));
  if(crisisProvs.length)headTags.append(el('span','危机省份 '+crisisProvs.length+' 处','status-pill pill-neg'));
  head.append(headTags);
  b.append(head);

  if(last){
    b.append(el('h3','上回合变动 · '+last.year+'年'+(last.season||'')+'「'+last.decree+'」'));
    const dd=el('div','','report-deltas');
    [['国库',last.delta[0],' 万两'],['民心',last.delta[1],''],['军备',last.delta[2],''],['朝局',last.delta[3],'']].forEach(([n,v,u])=>{
      const x=el('div',(v>0?'↑ +':v<0?'↓ ':'— ')+v+u,v>0?'up':v<0?'down':'flat');
      x.prepend(el('small',n));
      dd.append(x);
    });
    b.append(dd);

    // Positive vs Negative dual-column impact breakdown
    const positives=[],negatives=[];
    [['国库',last.delta[0],'万两'],['民心',last.delta[1],''],['军备',last.delta[2],''],['朝局',last.delta[3],'']].forEach(([n,v,u])=>{
      if(v>0)positives.push(`${n}提升 +${v}${u}`);
      else if(v<0)negatives.push(`${n}受损 ${v}${u}`);
    });
    if(det){
      if(det.newTech?.length)positives.push('解锁科技：'+det.newTech.join('、'));
      if(det.newCivic?.length)positives.push('解锁市政：'+det.newCivic.join('、'));
      if(det.frontierDelta?.manchu<0)positives.push(`后金威胁下降 ${det.frontierDelta.manchu}`);
      if(det.frontierDelta?.manchu>0)negatives.push(`后金威胁上升 +${det.frontierDelta.manchu}`);
      if(det.frontierBreakout)negatives.push('辽东防线被破！辽东军备与全国民心重创');
      if(det.fiscalCrisis)negatives.push('太仓空虚触发财政危机：全国民心 -2、军备 -3、朝局 -2');
      if(det.unpaidWages)negatives.push('太仓不足军费，全军欠饷士气 -2');
      if(det.deadMinisters?.length)negatives.push('大臣病故/离世：'+det.deadMinisters.join('、'));
      for(const pr of det.provinces||[]){
        const net=(pr.dPopular||0)+(pr.dGarrison||0)+(pr.dDevelop||0);
        if(pr.statusBefore!==pr.statusAfter){
          const good=['繁荣','富庶','平稳'].includes(pr.statusAfter)&&!['繁荣','富庶'].includes(pr.statusBefore);
          (good?positives:negatives).push(`${pr.name}态势变化：${pr.statusBefore} → ${pr.statusAfter}`);
        }else if(net>=4){
          positives.push(`${pr.name}局势好转（民${pr.dPopular>=0?'+':''}${pr.dPopular} 军${pr.dGarrison>=0?'+':''}${pr.dGarrison}）`);
        }else if(net<=-4){
          negatives.push(`${pr.name}局势恶化（民${pr.dPopular>=0?'+':''}${pr.dPopular} 军${pr.dGarrison>=0?'+':''}${pr.dGarrison}）`);
        }
      }
    }
    for(const t of last.due||[])positives.push('往季后果兑现：'+t);

    const grid=el('div','','impact-grid');
    const posCard=el('section','','impact-card pos');
    posCard.append(el('h4','喜报 · 正面成效'));
    if(positives.length){const ul=el('ul');positives.slice(0,8).forEach(t=>ul.append(el('li',t)));posCard.append(ul);}
    else posCard.append(el('p','本回合暂无显著正面增幅。'));
    const negCard=el('section','','impact-card neg');
    negCard.append(el('h4','警讯 · 负面隐忧'));
    if(negatives.length){const ul=el('ul');negatives.slice(0,8).forEach(t=>ul.append(el('li',t)));negCard.append(ul);}
    else negCard.append(el('p','本回合暂无重大负面警讯。'));
    grid.append(posCard,negCard);
    b.append(grid);

    if(det?.provinces?.length){
      b.append(el('h4','变动省份速览（点击即刻经略）'));
      const chips=el('div','','prov-chip-row');
      for(const pr of det.provinces){
        const net=(pr.dPopular||0)+(pr.dGarrison||0)+(pr.dDevelop||0);
        const chip=button(`${pr.name} · ${pr.statusAfter}（民${pr.dPopular>=0?'+':''}${pr.dPopular} 军${pr.dGarrison>=0?'+':''}${pr.dGarrison}）`,()=>openModal(pr.name+' · 地方奏报',body=>buildProvince(body,pr.id)),'prov-chip '+(net>0?'up':net<0?'down':''));
        chips.append(chip);
      }
      b.append(chips);
    }

    if(last.narrative)b.append(el('h4','时事奏折'),el('p',last.narrative));
  }

  b.append(el('h3','太仓财政与全国总览'));
  if(fin){
    const ledger=el('div','','finance-ledger');
    ledger.append(
      el('span','岁入（各省税赋）：+'+fin.income+' 万两/季','tag-pos'),
      el('span','军费：-'+fin.military+' 万两','tag-neg'),
      el('span','宗室禄米：-'+fin.clan+' 万两','tag-neg'),
      el('span','百官俸禄：-'+fin.bureau+' 万两','tag-neg'),
      el('strong','每季净盈亏：'+(fin.net>=0?'+':'')+fin.net+' 万两',fin.net>=0?'tag-pos':'tag-neg')
    );
    b.append(ledger);
  }
  b.append(metricBarGrid([
    ['国库',s.stats[0]+' 万两',null,s.stats[0]===0?'财政危机中':'太仓现银'],
    ['内库',(s.privy??0)+' 万两',null,'每季 +5 万两'],
    ['民心',s.stats[1]+'/100',s.stats[1],'各省民心均值'],
    ['军备',s.stats[2]+'/100',s.stats[2],'各省军备均值'],
    ['朝局',s.stats[3]+'/100',s.stats[3],'群臣忠诚均值']
  ]));

  const f=s.frontier||{};
  b.append(el('h4','辽东与边患'),el('p','后金威胁 '+f.manchu+'/100 · 关系 '+f.relations+'/100'+(f.manchu>=80?' · 破关在即！':'')));
  const strong=[...(s.rivals||[])].filter(r=>r.alive).sort((a,b)=>b.strength-a.strength).slice(0,3);
  b.append(el('p','主要外患与流寇：'+(strong.map(r=>r.name+'（军力'+r.strength+'）').join('、')||'无')));
  if(crisisProvs.length){
    b.append(el('h4','危机省份（点击前往赈济/筑城）'));
    const cRow=el('div','','prov-chip-row');
    for(const cp of crisisProvs){
      cRow.append(button(`${cp.name} · ${provinceStatus(cp)}（民${cp.popular} 军${cp.garrison}）`,()=>openModal(cp.name+' · 地方奏报',body=>buildProvince(body,cp.id)),'prov-chip down'));
    }
    b.append(cRow);
  }

  if(!s.ending){
    const nav=el('div','','row');
    nav.append(button('继续治理 → 下旨推演',()=>openModal('下旨推演 · '+reignOf(state().turn),buildTurn,{allowAfterEnding:false}),'primary'));
    b.append(nav);
  }
}

function buildCounsel(b){
  const list=[...(state().counsel||[])].slice(-50).reverse();
  if(!list.length){b.append(el('p','暂无进言记录。'));return;}
  for(const c of list){
    const card=el('section','','army-card');
    card.append(
      el('small','崇祯 '+(c.year-1627)+' 年 · '+c.season+' · '+personName(c.ministerId)),
      el('p','朕：'+c.message),
      el('p','臣：'+(c.reply||'…'))
    );
    b.append(card);
  }
}

function wireChoiceGroup(container,labels,getVal,setVal){
  const btns=[];
  labels.forEach((label,i)=>{
    const btn=button(label,()=>{
      const next=getVal()===i?-1:i;
      setVal(next);
      btns.forEach((x,idx)=>x.classList.toggle('selected',next===idx));
    },getVal()===i?'selected':'');
    btns.push(btn);
    container.append(btn);
  });
}

function buildTurn(b){
  const s=state();
  const fin=game.financeSummary||null;
  const crisisCount=(s.provinces||[]).filter(p=>['民变','旱灾','边警'].includes(provinceStatus(p))).length;

  // Pre-decree strategic strip
  const brief=el('div','','turn-brief');
  brief.append(
    el('span','太仓现银：'+s.stats[0]+' 万两',s.stats[0]<=100?'tag-neg':'tag-pos'),
    el('span','本季财政预计：'+(fin?(fin.net>=0?'+':'')+fin.net+' 万两':'—'),fin&&fin.net<0?'tag-neg':'tag-pos'),
    el('span','后金威胁：'+(s.frontier?.manchu??0)+'/100',(s.frontier?.manchu??0)>=75?'tag-neg':'tag-neu'),
    el('span','危机省份：'+crisisCount+' 处',crisisCount?'tag-neg':'tag-pos')
  );
  if((s.provinceDecrees||[]).length)brief.append(el('span','本季已行地方政令：'+s.provinceDecrees.join('、'),'tag-pos'));
  b.append(brief);

  const ev=activeEvent(),tr=triggerEvent();
  if(ev){
    const e=el('section','','event-block');
    e.append(el('small','壹 · 本季大事'),el('h3',ev.title),el('p',ev.text));
    const choices=el('div','','choices');
    wireChoiceGroup(choices,ev.choices||[],()=>eventChoice,v=>{eventChoice=v;});
    e.append(choices);
    b.append(e);
  }
  if(tr){
    const e=el('section','','event-block');
    e.append(el('small','本季突发 · 条件触发'),el('h3',tr.title),el('p',tr.text));
    const choices=el('div','','choices');
    wireChoiceGroup(choices,tr.choices||[],()=>trigChoice,v=>{trigChoice=v;});
    e.append(choices);
    b.append(e);
  }

  b.append(el('h3','贰 · 圣旨与发内帑'));
  const area=document.createElement('textarea');
  area.rows=5;
  area.maxLength=500;
  area.value=decree;
  area.placeholder='例如：削减宗室开支，拨银赈济陕西，并派御史核查粮款。';
  const counter=el('small',decree.length+' / 500');
  area.oninput=()=>{decree=area.value;counter.textContent=decree.length+' / 500';};

  const submit=button('落笔 · 呈交圣旨',()=>{
    if(!decree.trim()&&policy<0){say('请指定国策或写下圣旨。',true);return;}
    submitTurn({...(policy>=0?{policy}:{}),...(decree.trim()?{decree:decree.trim()}:{})});
  },'primary');
  submit.dataset.disabled=String(!aiReady());

  const decreeField=field('圣旨正文 · 最多500字',area);
  decreeField.append(counter);
  b.append(
    decreeField,
    el('p',aiReady()?'圣旨、地方政令与本局纪要将发送给 AI 推演。':'请先在右上角「AI 配置」中配置你的 AI 模型并通过连通性测试。')
  );

  const privyBox=el('div','','privy-bar');
  const pr=document.createElement('input');
  pr.type='number';
  pr.min='0';
  pr.max=s.privy;
  pr.value=privyRelease||'';
  pr.placeholder='0';
  const setPrivy=val=>{
    privyRelease=Math.max(0,Math.min(s.privy,Math.floor(Number(val)||0)));
    pr.value=privyRelease||'';
  };
  pr.oninput=()=>setPrivy(pr.value);
  const quickBtns=el('div','','quick-pills');
  for(const [lbl,amt] of [['+20万',20],['+50万',50],['+100万',100],['全发',s.privy],['清零',0]]){
    quickBtns.append(button(lbl,()=>setPrivy(amt===0?0:amt===s.privy?s.privy:privyRelease+amt)));
  }
  privyBox.append(field('发内帑（内库 → 国库，现有 '+s.privy+' 万两）',pr),quickBtns);
  b.append(privyBox);

  b.append(el('h3','叁 · 指定国策（持久生效，可废除）'));
  const opts=game.policyOptions||[];
  const activeSet=new Set((s.activePolicies||[]).map(x=>x.index));
  const pgrid=el('div','','choices policy-choices');
  const pBtns=[];
  opts.forEach((p,i)=>{
    const btn=document.createElement('button');
    btn.type='button';
    btn.className='policy-card-btn'+(policy===i?' selected':'')+(activeSet.has(i)?' is-active-policy':'');
    const titleRow=el('div','','policy-btn-head');
    titleRow.append(el('strong',p.label));
    if(activeSet.has(i))titleRow.append(el('span','现行中','status-pill pill-gold'));
    btn.append(titleRow);
    if(p.anchor){
      const fxRow=el('div','','policy-fx-tags');
      p.anchor.forEach((r,j)=>{
        const [mn,mx]=r;
        if(!mn&&!mx)return;
        const fmt=x=>x>0?'+'+x:String(x);
        const seg=mn===mx?fmt(mx):fmt(mn)+'~'+fmt(mx);
        const isPos=(mn+mx)>0;
        const isNeg=(mn+mx)<0;
        fxRow.append(el('span',`${names[j]} ${seg}${j===0?'万两':''}`,isPos?'tag-pos':isNeg?'tag-neg':'tag-neu'));
      });
      btn.append(fxRow);
    }
    btn.onclick=()=>{
      if(busy)return;
      policy=policy===i?-1:i;
      pBtns.forEach((x,idx)=>x.classList.toggle('selected',policy===idx));
    };
    pBtns.push(btn);
    pgrid.append(btn);
  });
  b.append(pgrid,el('small','绿标为预期收益，红标为预期代价；指定后持续生效，可在「现行国策」中废除。'));

  b.append(el('h3','肆 · 随旨命令'));
  b.append(el('p',orders.length?orders.map(o=>personName(o.ministerId)+'：'+o.task+(o.target?'（'+province(o.target)?.name+'）':'')).join('；'):'暂无命令，可先召见大臣安排事务。'));
  if(pendingRequest)b.append(el('p','尚有未确认请求，请先关闭弹窗并重试或读取存档。','warning'));

  const actions=el('div','','turn-actions');
  actions.append(el('small','呈交后推进一季 · 关闭窗口保留本次草稿'),submit);
  b.append(actions);
}

function buildCourt(b){
  const s=state();
  const ended=!!s.ending;
  const filled=s.offices.filter(o=>o.holder).length;
  const vacant=s.offices.length-filled;
  b.append(el('h3',`官职 · 席位 ${s.offices.length}/${15+Math.floor(s.stats[3]/20)}（在任 ${filled} · 空缺 ${vacant}）`));
  const seats=el('div','','office-grid');
  for(const o of s.offices){
    const seat=el('section','','seat'+(o.holder?' is-filled':' is-vacant'));
    const top=el('div','','seat-head');
    top.append(el('h4',o.title),el('span',o.duty,'status-pill '+(o.holder?'pill-pos':'pill-gold')));
    seat.append(top,el('p',(statNames[o.mod.stat]||o.mod.stat)+' +'+o.mod.value),el('p',o.holder?('在任：'+personName(o.holder)):'空缺 · 待补',o.holder?'':'vacant-hint'));
    if(!ended){
      const actions=el('div','','row');
      if(o.holder)actions.append(button('撤职',()=>officeAction({action:'dismiss',officeId:o.id})));
      actions.append(button('裁撤',()=>officeAction({action:'remove',officeId:o.id})));
      seat.append(actions);
    }
    seats.append(seat);
  }
  b.append(seats);

  if(!ended){
    const title=input(12,'官名，最多12字');
    const duty=select((game.duties||['户','漕','兵','边','工','刑','吏','礼','言']).map(d=>[d,d]));
    const create=el('div','','row');
    create.append(field('新设官名',title),field('职责侧重',duty),button('设立官职（30万两）',()=>{
      if(!title.value.trim()){say('请填写官名。',true);return;}
      officeAction({action:'create',title:title.value.trim(),duty:duty.value});
    }));
    b.append(create);
  }

  b.append(el('h3','群臣名录'));
  const filters=el('div','','filter-chips');
  for(const f of ['全部','东林','阉党','楚党','中立','边将','宦官','海商']){
    filters.append(button(f,()=>{filter=f;refreshModal();},filter===f?'selected':''));
  }
  const sortRow=el('div','','filter-chips sort-chips');
  sortRow.append(el('small','排序：'));
  for(const [sk,sl] of [['default','默认'],['military','军事↓'],['civil','吏治↓'],['finance','理财↓'],['loyalty','忠诚↓']]){
    sortRow.append(button(sl,()=>{courtSort=sk;refreshModal();},courtSort===sk?'selected':''));
  }
  b.append(filters,sortRow);

  const asgSet=new Set((s.assignments||[]).map(x=>x.ministerId));
  let list=s.ministers.filter(x=>filter==='全部'||x.faction===filter);
  if(courtSort!=='default'){
    list=[...list].sort((a,b)=>{
      if(a.alive!==b.alive)return a.alive?-1:1;
      if(courtSort==='loyalty')return (b.loyalty||0)-(a.loyalty||0);
      return (b.ability?.[courtSort]||0)-(a.ability?.[courtSort]||0);
    });
  }

  const grid=el('div','','minister-grid');
  for(const m of list){
    const card=button('',()=>{selected=m.id;openModal(m.name+' · 召对',body=>buildMinister(body,m.id));},'minister-card'+(!m.alive?' deceased':''));
    card.dataset.disabled=String(!m.alive);
    card.disabled=!m.alive;
    const badges=el('div','','mini-badges');
    if(!m.alive)badges.append(el('span','已故','mini-tag neg'));
    else{
      if(m.office)badges.append(el('span',office(m.office)?.title||'在职','mini-tag gold'));
      if(asgSet.has(m.id))badges.append(el('span','差遣中','mini-tag pos'));
    }
    card.append(
      portrait(m),
      el('strong',m.name),
      badges,
      el('small',m.faction+' · 忠'+m.loyalty+' 亲'+m.relation),
      el('small',`吏${m.ability.civil} 兵${m.ability.military} 户${m.ability.finance} 礼${m.ability.diplomacy}`,'ability-line')
    );
    grid.append(card);
  }
  if(!grid.children.length)grid.append(el('p','此派系暂无大臣。'));
  b.append(grid);
}

function buildExam(b){
  const s=state();
  const ex=s.exam||{nextTurn:4,candidates:[],recruited:[]};
  const cands=ex.candidates||[];
  const nextTurn=ex.nextTurn??4;
  const canHold=s.turn>=nextTurn&&cands.length===0;
  b.append(
    el('small',reignOf(s.turn)),
    el('p',cands.length?('当前有 '+cands.length+' 名士子候录。'):(canHold?'今岁可开科取士。':'下次开科 '+reignOf(nextTurn)+'。'),'badge')
  );
  if(canHold&&!s.ending){
    const row=el('div','','row');
    row.append(button('开科取士（耗 40 万两 · 群臣朝局 +1）',()=>examAction({action:'hold'}),'primary'));
    b.append(row);
  }
  b.append(el('h3','候选士子'));
  if(cands.length){
    const grid=el('div','','army-grid');
    for(const c of cands){
      const card=el('section','','army-card');
      card.append(
        el('small',c.faction+' · '+c.trait),
        el('h3',c.name+(c.style&&c.style!=='无字'?'，字'+c.style:'')),
        el('p',c.bio),
        metricBarGrid([
          ['吏治',c.ability.civil+'/100',c.ability.civil,''],
          ['军事',c.ability.military+'/100',c.ability.military,''],
          ['理财',c.ability.finance+'/100',c.ability.finance,''],
          ['礼义',c.ability.diplomacy+'/100',c.ability.diplomacy,''],
          ['忠诚',c.loyalty+'/100',c.loyalty,''],
          ['年岁',c.age+' 岁',null,'']
        ])
      );
      if(!s.ending)card.append(button('录用（耗 20 万两）',()=>examAction({action:'recruit',candidateId:c.candidateId}),'primary'));
      grid.append(card);
    }
    b.append(grid);
  }else{
    b.append(el('p','暂无候选举子，开科后产生。'));
  }
  const rec=ex.recruited||[];
  b.append(el('h3','已录用士子'),el('p',rec.length?rec.map(personName).join('、'):'尚无。'));
}

function buildMinister(b,id){
  const m=minister(id);
  const ended=!!state().ending;
  if(!m?.alive){b.append(el('p','该大臣已故，无法召对。'));return;}
  const profile=el('div','','profile');
  const info=el('div');
  info.append(
    el('small',m.faction+' · '+m.trait),
    el('h3',m.name+(m.style&&m.style!=='无字'?'，字'+m.style:'')),
    el('p','现任官职：'+(office(m.office)?.title||'无职')),
    el('p',m.bio),
    metricBarGrid([
      ['年龄',m.age===undefined?'未记载':m.age+' 岁',null,''],
      ['威望',m.prestige===undefined?'未记载':m.prestige+'/100',m.prestige??null,''],
      ['健康',m.health===undefined?'未记载':m.health+'/100',m.health??null,m.health<=30?'病重预警':''],
      ['忠诚',m.loyalty+'/100',m.loyalty,''],
      ['亲密度',m.relation+'/100',m.relation,''],
      ['吏治',m.ability.civil+'/100',m.ability.civil,''],
      ['军事',m.ability.military+'/100',m.ability.military,''],
      ['理财',m.ability.finance+'/100',m.ability.finance,''],
      ['礼义',m.ability.diplomacy+'/100',m.ability.diplomacy,'']
    ])
  );
  profile.append(portrait(m,true),info);
  b.append(profile);

  const source=portraits[m.id];
  if(source?.source){
    const a=el('a','画像来源 · '+(source.label||'Wikimedia Commons'));
    a.href=source.source;
    a.target='_blank';
    a.rel='noopener noreferrer';
    b.append(a,el('small',' · '+(source.license||'来源见链接')));
  }

  b.append(el('h3','进言 · 君臣问答'));
  const history=el('div','','chat-history');
  for(const c of chats[id]||[])history.append(el('div',(c.who==='me'?'朕':'臣')+'：'+c.text,'bubble '+(c.who==='me'?'me':'them')));
  b.append(history);

  if(!ended){
    const message=input(200,'问计于臣，最多200字');
    const row=el('div','','row');
    row.append(field('问话',message),button('进言',()=>sendChat(id,message.value),'primary'));
    b.append(row);

    b.append(el('h3','差遣 · 下达命令'));
    const task=input(40,'任务，最多40字');
    const target=select([['','全国'],...state().provinces.map(p=>[p.id,p.name])]);
    const commands=el('div','','row');
    commands.append(field('任务',task),field('目标省份',target),button('加入待发命令',()=>{
      if(!task.value.trim()){say('请填写任务。',true);return;}
      if(orders.length>=3){say('最多同时下达3道命令。',true);return;}
      orders.push({ministerId:id,task:task.value.trim(),...(target.value?{target:target.value}:{})});
      renderOrders();
      say('命令已暂存，将随下次推演提交。');
      task.value='';
    }));
    b.append(commands);

    b.append(el('h3','长期差遣 · 持久生效'));
    const asg=state().assignments?.find(x=>x.ministerId===id);
    if(asg)b.append(el('p','现任差遣：'+asg.task+(asg.since?'（始于 '+asg.since.year+'年'+asg.since.season+'）':'')));
    const atask=input(40,'差遣之事，最多40字');
    const arow=el('div','','row');
    arow.append(field('差遣之事',atask),button('差遣',()=>{
      if(!atask.value.trim()){say('请写明差遣之事。',true);return;}
      assignmentAction({action:'assign',ministerId:id,task:atask.value.trim()});
    }));
    if(asg)arow.append(button('召回',()=>assignmentAction({action:'recall',ministerId:id})));
    b.append(arow);

    b.append(el('h3','任免 · 官职'));
    const appointed=select([['','选择官职'],...state().offices.map(o=>[o.id,o.title+(o.holder?' · '+personName(o.holder):' · 空缺')])]);
    const appointments=el('div','','row');
    appointments.append(field('任命官职',appointed),button('任命',()=>{
      if(appointed.value)officeAction({action:'appoint',officeId:appointed.value,ministerId:id});
      else say('请选择官职。',true);
    }));
    if(m.office)appointments.append(button('罢免',()=>officeAction({action:'dismiss',officeId:m.office})));
    b.append(appointments);
  }
  b.append(button('返回群臣名录',()=>openModal('朝堂 · 大臣',buildCourt)));
}

function buildTrees(b){
  const tabs=el('div','','tree-tabs');
  const techData=game.techTree||[],civicData=game.civicTree||[];
  const techUnlocked=(state().tech.unlocked||[]).length,civicUnlocked=(state().civic.unlocked||[]).length;
  tabs.append(
    button(`科技树（已解 ${techUnlocked}/${techData.length}）`,()=>{treeTab='tech';refreshModal();},treeTab==='tech'?'selected':''),
    button(`市政树（已解 ${civicUnlocked}/${civicData.length}）`,()=>{treeTab='civic';refreshModal();},treeTab==='civic'?'selected':'')
  );
  b.append(tabs);

  const [label,data,tree]=treeTab==='tech'?['科技',techData,state().tech]:['市政',civicData,state().civic];
  const visible=data.filter(nodeRevealed);
  const hiddenCount=data.length-visible.length;
  b.append(el('h3',label+' · 格物致知'+(hiddenCount?' · 尚有 '+hiddenCount+' 项秘密节点待探明':'')));
  const tiers=[...new Set(visible.map(n=>n.tier))].sort((a,b)=>a-b);
  for(const tier of tiers){
    b.append(el('h4','第 '+tier+' 代'));
    const grid=el('div','','tree-grid');
    for(const n of visible.filter(x=>x.tier===tier)){
      const status=tree.unlocked.includes(n.id)?'已解锁':n.prereqs.every(id=>tree.unlocked.includes(id))?'可用':'锁定';
      const card=el('section','','tree-node '+({已解锁:'unlocked',可用:'available',锁定:'locked'}[status]));
      const progress=tree.unlocked.includes(n.id)?n.cost:tree.progress[n.id]||0;
      const head=el('div','','seat-head');
      head.append(el('h4',n.name),el('span',status,'status-pill '+({已解锁:'pill-pos',可用:'pill-gold',锁定:'pill-neu'}[status])));
      card.append(head,el('p','进度 '+progress+' / '+n.cost));
      const bar=el('div','','bar');
      const fill=el('i');
      fill.style.width=Math.min(100,progress/n.cost*100)+'%';
      bar.append(fill);
      const fxLine=el('p',effectText(n.effects),'tree-fx');
      card.append(bar,fxLine,el('p',n.flavor||''));
      if(n.prereqs.length)card.append(el('small','前置：'+n.prereqs.map(id=>data.find(x=>x.id===id)?.name||id).join('、')));
      grid.append(card);
    }
    b.append(grid);
  }
}

function requestId(){
  if(typeof crypto.randomUUID==='function')return crypto.randomUUID();
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=(bytes[6]&15)|64;
  bytes[8]=(bytes[8]&63)|128;
  const hex=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join('-');
}

function envelope(action){return {...action,gameId:state().id,revision:state().revision,requestId:requestId()}}

async function execute(){
  if(busy||!pendingRequest)return;
  busy=true;
  synchronize();
  const request=pendingRequest;
  setBusy(request.kind);
  let report=false;
  try{
    const response=await api(request.url,request.body);
    game=response;
    pendingRequest=null;
    if(request.kind==='turn'){orders=[];eventChoice=-1;trigChoice=-1;decree='';policy=-1;privyRelease=0;report=true;}
    if(typeof syncChatsFromState==='function')syncChatsFromState();
    else if(request.kind==='chat'){
      const history=chats[request.body.ministerId]||(chats[request.body.ministerId]=[]);
      history.push({who:'me',text:request.body.message},{who:'them',text:response.reply||'此问已处理，回复未由服务器重放。'});
    }
    render();
    if(state().ending){$('overlay').hidden=true;modal=null;document.body.classList.remove('modal-open');}
    else refreshModal();
    say('已处理，进度已保存。');
  }catch(e){
    if(e.status>=400&&e.status<500){
      pendingRequest=null;
      if(e.status===409){
        try{game=await api('/api/game');if(typeof syncChatsFromState==='function')syncChatsFromState();render();refreshModal();}
        catch{say('存档刷新失败，请重新读取存档。',true);}
      }
    }
    if(e.status===401){
      token=null;localStorage.removeItem('ming-token');game=null;
      $('overlay').hidden=true;modal=null;
      showAuth('登录已过期，请重新登录。');
    }else say(e.message,true);
  }finally{
    busy=false;
    synchronize();
    if(report&&game&&!state().ending)openModal('时局汇总 · '+reignOf(state().turn),buildReport);
  }
}

function mutate(url,action,kind){
  if(busy)return;
  if(pendingRequest){say('有未确认请求，请先重试原请求或重新读取存档。',true);return;}
  try{pendingRequest={url,body:envelope(action),kind};execute();}
  catch(e){pendingRequest=null;say('无法提交操作：'+e.message,true);}
}

function submitTurn(action){if(!pendingRequest)closeModal();mutate('/api/turn',{...action,mode,orders:structuredClone(orders),eventChoice,trigChoice,privyRelease},'turn')}
function officeAction(action){mutate('/api/office',action,'office')}
function armyAction(action){mutate('/api/army',action,'army')}
function rivalAction(action){mutate('/api/rival',action,'rival')}
function examAction(action){mutate('/api/exam',action,'exam')}
function provinceAction(action){mutate('/api/province',action,'province')}

function sendChat(id,message){
  if(busy||pendingRequest){say('请先处理当前请求，再发送问话。',true);return;}
  if(!aiReady()){say('请先配置并测试你自己的 AI 模型。',true);return;}
  const text=(message||'').trim();
  if(!text){say('请输入问话。',true);return;}
  mutate('/api/chat',{ministerId:id,message:text},'chat');
}

async function load(){
  if(busy)return;
  busy=true;
  synchronize();
  try{
    game=await api('/api/game');
    pendingRequest=null;
    syncChatsFromState();
    hideAuth();
    render();
    refreshModal();
    say('存档已读取。');
    if(game.authRequired&&!game.aiVerified)openAiConfig();
  }catch(e){
    if(e.status===401){
      token=null;localStorage.removeItem('ming-token');game=null;clearSessionDrafts();
      showAuth('请登录或注册后继续。');
    }else{
      say('无法读取存档：'+e.message,true);
      $('reload').hidden=false;
    }
  }finally{
    busy=false;
    synchronize();
    if(!game)$('reload').hidden=false;
  }
}

function showAuth(msg=''){$('auth-overlay').hidden=false;$('auth-msg').textContent=msg;$('auth-user').focus()}
function hideAuth(){$('auth-overlay').hidden=true}

async function auth(kind){
  const username=$('auth-user').value.trim(),password=$('auth-pass').value;
  if(!username||!password){$('auth-msg').textContent='请填写用户名和密码。';return;}
  try{
    const resp=await api('/api/'+kind,{username,password});
    token=resp.token;
    localStorage.setItem('ming-token',token);
    clearSessionDrafts();
    hideAuth();
    await load();
  }catch(e){$('auth-msg').textContent=e.message;}
}

async function logout(){
  try{if(token)await api('/api/logout',{});}catch{}
  token=null;
  localStorage.removeItem('ming-token');
  game=null;
  modal=null;
  $('overlay').hidden=true;
  document.body.classList.remove('modal-open');
  clearSessionDrafts();
  showAuth('已退出登录。');
}

const aiCfgKey='ming-aiconfig';
const readAiCfg=()=>{
  try{
    const raw=JSON.parse(localStorage.getItem(aiCfgKey)||'{}');
    // Scrub legacy plaintext apiKey if present in localStorage
    if(raw.apiKey){delete raw.apiKey;localStorage.setItem(aiCfgKey,JSON.stringify(raw));}
    return {provider:raw.provider||'',model:raw.model||'',baseUrl:raw.baseUrl||''};
  }catch{return {};}
};
const writeAiCfg=c=>localStorage.setItem(aiCfgKey,JSON.stringify({model:c.model||'',baseUrl:c.baseUrl||'',provider:c.provider||''}));

function aiProviders(){return Array.isArray(game?.aiProviders)?game.aiProviders:[]}
function findAiProvider(id){return aiProviders().find(p=>p.id===id)||aiProviders()[0]||null}

function applyProviderPreset(providerId,{fillDefaults=true}={}){
  const p=findAiProvider(providerId);
  const list=$('aiconfig-models');
  list.replaceChildren();
  if(p){
    for(const m of p.models||[]){const opt=document.createElement('option');opt.value=m;list.append(opt);}
    $('aiconfig-note').textContent=p.note||'';
    $('aiconfig-key').placeholder=p.requiresKey===false?'API Key（此服务商可留空）':(game?.hasOwnAi?'已保存密钥（重新填写以更换）':'API Key（sk-...）');
    if(fillDefaults){
      if(p.defaultModel)$('aiconfig-model').value=p.defaultModel;
      $('aiconfig-base').value=p.defaultBaseUrl||'';
    }
    $('aiconfig-base').placeholder=p.defaultBaseUrl?('默认：'+p.defaultBaseUrl):'接口地址（如 https://.../v1）';
  }
}

function openAiConfig(){
  if(!game){$('auth-msg').textContent='请先登录或注册账号，登录后再配置你的 AI 模型。';return;}
  const c=readAiCfg();
  const sel=$('aiconfig-provider');
  sel.replaceChildren();
  for(const p of aiProviders()){
    if(p.id==='ollama'&&game.authRequired)continue;
    sel.append(new Option(p.name,p.id));
  }
  const activeProvider=c.provider||game.aiProvider||'deepseek';
  sel.value=[...sel.options].some(o=>o.value===activeProvider)?activeProvider:(sel.options[0]?.value||'deepseek');
  applyProviderPreset(sel.value,{fillDefaults:false});
  $('aiconfig-key').value='';
  $('aiconfig-model').value=c.model||game.aiModel||findAiProvider(sel.value)?.defaultModel||'';
  $('aiconfig-base').value=c.baseUrl||game.aiBaseUrl||findAiProvider(sel.value)?.defaultBaseUrl||'';
  $('aiconfig-msg').textContent=game?.aiVerified?'AI 已连通验证，可正常游玩。':(game?.authRequired?'请配置你自己的 AI 模型，通过连通性测试后方可游玩。':'');
  $('aiconfig-overlay').hidden=false;
  $('aiconfig-key').focus();
}
function closeAiConfig(){$('aiconfig-overlay').hidden=true}
function openHelp(){$('help-overlay').hidden=false;$('help-close').focus()}
function closeHelp(){$('help-overlay').hidden=true}

async function testAiConfig(){
  const provider=$('aiconfig-provider').value;
  const preset=findAiProvider(provider);
  const c={provider,apiKey:$('aiconfig-key').value.trim(),model:$('aiconfig-model').value.trim(),baseUrl:$('aiconfig-base').value.trim()};
  if(preset?.requiresKey!==false&&!c.apiKey){$('aiconfig-msg').textContent='请填写 API Key。';return;}
  if(!c.model){$('aiconfig-msg').textContent='请填写模型名。';return;}
  writeAiCfg(c);
  $('aiconfig-msg').textContent='正在测试连通……';
  try{
    const r=await api('/api/aitest',c);
    if(r.ok){
      game=await api('/api/game');
      render();
      $('aiconfig-msg').textContent='连通成功，已保存并生效。';
      setTimeout(closeAiConfig,600);
    }else{$('aiconfig-msg').textContent=r.error||'连通失败。';}
  }catch(e){$('aiconfig-msg').textContent=e.message;}
}

function reset(){
  if(!game||busy)return;
  if(!confirm('确定结束当前一局、清除本局进度并重新登基？'))return;
  clearSessionDrafts();
  mutate('/api/reset',{},'reset');
}

$('btn-turn').onclick=()=>game&&!state().ending&&openModal('下旨推演 · '+reignOf(state().turn),buildTurn,{allowAfterEnding:false});
$('btn-court').onclick=()=>game&&openModal('朝堂 · 大臣',buildCourt);
$('btn-exam').onclick=()=>game&&openModal('科举 · 殿试取士',buildExam);
$('btn-counsel').onclick=()=>game&&openModal('意见册 · 群臣进言',buildCounsel);
$('btn-tree').onclick=()=>game&&openModal('科技 · 市政',buildTrees);
$('btn-armies').onclick=()=>game&&openModal('兵部 · 军队名册',buildArmies);
$('btn-rivals').onclick=()=>game&&openModal('敌情 · 对立角色',buildRivals);
$('btn-report').onclick=()=>game&&openModal('时局汇总 · '+(state().ending||reignOf(state().turn)),buildReport);
$('close').onclick=closeModal;
$('overlay').onclick=e=>{if(e.target===$('overlay'))closeModal();};
$('modal-retry').onclick=execute;
$('modal-reload').onclick=load;
$('retry').onclick=execute;
$('reload').onclick=load;
$('reset').onclick=reset;
$('auth-login').onclick=()=>auth('login');
$('auth-signup').onclick=()=>auth('signup');
$('auth-pass').addEventListener('keydown',e=>{if(e.key==='Enter')auth('login');});
$('auth-ai').onclick=openAiConfig;
$('aiconfig-provider').onchange=()=>applyProviderPreset($('aiconfig-provider').value,{fillDefaults:true});
$('aiconfig-save').onclick=testAiConfig;
$('aiconfig-close').onclick=closeAiConfig;
$('aiconfig-overlay').onclick=e=>{if(e.target.id==='aiconfig-overlay')closeAiConfig();};
$('auth-help').onclick=openHelp;
$('help-close').onclick=closeHelp;
$('help-overlay').onclick=e=>{if(e.target.id==='help-overlay')closeHelp();};
$('btn-ai').onclick=openAiConfig;
$('logout').onclick=()=>{if(confirm('确定退出登录？'))logout();};

function trapFocus(container,e){
  const all=[...container.querySelectorAll('button,input,select,textarea,a')].filter(n=>!n.disabled&&n.offsetParent!==null);
  if(!all.length)return;
  const first=all[0],last=all.at(-1);
  if(!container.contains(document.activeElement)){e.preventDefault();first.focus();}
  else if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
}

document.addEventListener('keydown',e=>{
  const top=['help-overlay','aiconfig-overlay','auth-overlay','overlay'].find(id=>!$(id).hidden);
  if(!top||busy)return;
  if(e.key==='Escape'){
    e.preventDefault();
    if(top==='help-overlay')closeHelp();
    else if(top==='aiconfig-overlay')closeAiConfig();
    else if(top==='overlay')closeModal();
    return;
  }
  if(e.key==='Tab')trapFocus($(top),e);
});

fetch('/portraits.json').then(r=>r.ok?r.json():{}).then(data=>{portraits=data;refreshModal();}).catch(()=>{});
load();

$('toggle-reports').onclick=()=>{
  const aside=document.querySelector('aside');
  const collapsed=aside.classList.toggle('collapsed');
  $('toggle-reports').textContent=collapsed?'天下奏报 · 展开':'天下奏报 · 收起';
  $('toggle-reports').setAttribute('aria-expanded',String(!collapsed));
};
