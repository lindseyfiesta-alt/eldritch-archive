'use strict';
let db=null,user=null,preview=false,busy=false,loading=false,base=new Map(),guides=new Map(),refreshTimer=null,authGeneration=0;
const kinds=['campaigns','investigators','clues','sessions','rolls'];
function blank(){return {version:1,active:null,keeper:false,campaigns:[],investigators:[],clues:[],sessions:[],rolls:[]}}
const str=(v,def='')=>typeof v==='string'?v:def, num=(v,def=0)=>typeof v==='number'&&Number.isFinite(v)?v:def;
function isKeeper(id){return !!user&&base.get('campaigns:'+id)?.owner===user.id}
function canEdit(kind,id){if(!user||preview)return false;if(!id)return !!state.active;const r=base.get(kind+':'+id);return !!r&&(isKeeper(r.campaign)||r.owner===user.id)}
function allowed(act,id=''){
 if(['nav','board-mode','campaign-open','close','clue-edit','sheet','role'].includes(act))return true;
 if(!user||preview)return false;
 if(act==='campaign-new')return true;
 if(act==='investigator-new')return canCreateInvestigator();
 if(['campaign-edit','delete-campaign'].includes(act))return isKeeper(id);
 if(['santa-act','clue-share','clock-edit'].includes(act))return state.keeper;
 if(act==='confirm-delete'){const [k,i]=id.split('|');return k==='campaigns'?isKeeper(i):canEdit(k,i)}
 if(['investigator-edit','delete-investigator','adjust','notes-save','skill-add','check'].includes(act))return canEdit('investigators',id.split('|')[0]);
 if(['clue-resolve','delete-clue'].includes(act))return canEdit('clues',id);
 if(['session-edit','delete-session'].includes(act))return canEdit('sessions',id);
 if(['export'].includes(act))return true;
 if(['import','confirm-import'].includes(act))return false;
 return !!state.active;
}
// Only bounded JPEG data is accepted; images inherit the clue row's existing read policy.
function clueImageExtras(p){const image=p?.image;return typeof image==='string'&&image.length<=160000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(image)?{image}:{};}
function clean(kind,p){p=p&&typeof p==='object'?p:{};if(kind==='campaigns')return {name:str(p.name,'Untitled'),era:str(p.era),location:str(p.location),desc:str(p.desc),status:str(p.status,'Active'),act:Math.max(1,Math.min(5,Math.floor(num(p.act,1)))),clock:str(p.clock).slice(0,80),...mapExtras(p)};
 if(kind==='investigators'){let stats={},skills={};for(const k of STAT)stats[k]=clamp(num(p.stats?.[k],50),1,99);for(const [k,v] of Object.entries(p.skills||{}))if(k.length<150&&!['__proto__','constructor','prototype'].includes(k))skills[k]=clamp(num(v),0,99);return {name:str(p.name,'Unnamed'),occupation:str(p.occupation),age:num(p.age),residence:str(p.residence),stats,skills,hp:num(p.hp),san:num(p.san),mp:num(p.mp),luck:num(p.luck),backstory:str(p.backstory),inventory:str(p.inventory),notes:str(p.notes),...tokenExtras(p),...portraitExtras(p),...((['Inventor','Athlete','Delinquent','Newbie','Ringleader'].includes(p.archetype)||typeof p.archetype==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(p.archetype))?{archetype:p.archetype}:{})}}
 if(kind==='clues')return {title:str(p.title,'Untitled'),kind:str(p.kind,'Other'),status:str(p.status,'Open'),source:str(p.source),desc:str(p.desc),links:Array.isArray(p.links)?p.links.filter(v=>typeof v==='string'):[],...(Number.isFinite(p.act)?{act:p.act}:{}),...clueImageExtras(p)};
 if(kind==='sessions')return {title:str(p.title,'Untitled'),date:str(p.date),summary:str(p.summary),next:str(p.next)};
 if(kind==='rolls')return {label:str(p.label,'Roll'),target:p.target===null?null:num(p.target),value:num(p.value),outcome:str(p.outcome),details:str(p.details),time:str(p.time),rolledAt:str(p.rolledAt),rollerName:str(p.rollerName).slice(0,60),...(p.roll_type==='raw'?{roll_type:'raw',dice:Array.isArray(p.dice)?p.dice.filter(v=>Number.isInteger(v)&&v>=1&&v<=100).slice(0,10):[]}:{})};
 return p;
}
function payload(kind,x){return clean(kind,x)}
function fail(e){return e?.message||String(e)}
function syncText(t){document.querySelector('#syncLabel').textContent=t}
async function rpc(name,args){const {data,error}=await db.rpc(name,args);if(error)throw error;return data}
// Bound read traffic per tab; writes still use the original RPC path and are
// never replayed. Session generations prevent old-account results being reused.
const archiveReadLimit=4, archiveReadTimeout=12000, archiveAuxTimeout=8000;
let archiveReadActive=0,archiveReadQueue=[];
function archiveDrainReads(){
 while(archiveReadActive<archiveReadLimit&&archiveReadQueue.length){
  const job=archiveReadQueue.shift();
  if(job.generation!==authGeneration||!user){job.reject(Error('Session changed'));continue}
  archiveReadActive++;
  Promise.resolve().then(job.run).then(job.resolve,job.reject).finally(()=>{archiveReadActive--;archiveDrainReads()});
 }
}
function archiveReadOnce(build,generation,priority=false){
 return new Promise((resolve,reject)=>{
  const run=async()=>{
   if(generation!==authGeneration||!user)throw Error('Session changed');
   const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),priority?archiveReadTimeout:archiveAuxTimeout);
   try{
    const response=await build().abortSignal(controller.signal);
    if(generation!==authGeneration||!user)throw Error('Session changed');
    if(response.error){const e=Error(response.error.message||'Database read failed');e.status=response.status||response.error.status;e.code=response.error.code;throw e}
    return response.data;
   }catch(e){if(controller.signal.aborted){const timeout=Error('Database request timed out');timeout.status=504;throw timeout}throw e}
   finally{clearTimeout(timer)}
  };
  const job={generation,run,resolve,reject};
  if(priority)archiveReadQueue.unshift(job);else archiveReadQueue.push(job);
  archiveDrainReads();
 });
}
function archiveTransient(e){return [0,502,503,504,520].includes(Number(e.status))||/network|failed to fetch|timeout|timed out|upstream|connection reset/i.test(e.message||'')}
let archiveRetryBudget=0;
async function archiveRead(build,{essential=false,generation=authGeneration}={}){
 try{return await archiveReadOnce(build,generation,essential)}
 catch(e){if(!essential||!archiveTransient(e)||generation!==authGeneration||!user||archiveRetryBudget<=0)throw e;
  archiveRetryBudget--;await new Promise(r=>setTimeout(r,900+Math.random()*500));
  return archiveReadOnce(build,generation,true);
 }
}
async function readAll(table,{essential=false}={}){
 const generation=authGeneration;let rows=[];
 for(let offset=0;;offset+=500){
  const data=await archiveRead(()=>db.from(table).select('*').order('id').range(offset,offset+499),{essential,generation});
  if(!Array.isArray(data))throw Error('Invalid database response');
  rows.push(...data);if(data.length<500)return rows;
 }
}
// Only use this helper for explicitly read-only RPCs.
function readRpc(name,args){return archiveRead(()=>db.rpc(name,args))}

async function pull(prefer=null,onCore=null){if(!user)return;const gen=authGeneration;
 // Capture the revision before fetching, not after; a newer signal must be
 // retained for a follow-up read if it arrives during this snapshot.
 const targetRevision=livePendingRevision;
 liveDirty=false;archiveRetryBudget=onCore?2:0;
 const core=Promise.all([readAll('ea_campaigns',{essential:true}),readAll('ea_items',{essential:true})]).then(data=>{if(gen===authGeneration&&user&&onCore)onCore(data[0].length);return data});
 // On sign-in, give the essential records the full read budget before
 // optional modules start; background snapshots run both groups together.
 const extras=()=>Promise.all([libraryRead(),stRead(),provRead(),deskRead()]);
 const [[cs,items],[extra,sessionExtra,provisionsExtra,deskExtra]]=await Promise.all([core,onCore?core.then(()=>{if(gen!==authGeneration||!user)throw Error('Session changed');return extras()}):extras()]);if(gen!==authGeneration||!user)return;
 const prevActive=state.active, next=blank(), newBase=new Map(), newGuides=new Map();
 for(const c of cs){const p=clean('campaigns',c.payload),access={joinsClosed:c.joins_closed===true,investigatorsClosed:c.investigators_closed===true,accessReady:typeof c.joins_closed==='boolean'&&typeof c.investigators_closed==='boolean'},x={...p,id:c.id,...access};next.campaigns.push(x);newBase.set('campaigns:'+c.id,{kind:'campaigns',campaign:c.id,id:c.id,owner:c.owner_id,version:c.version,secret:false,payload:p,...access})}
 for(const r of items){if(r.kind==='guide'){if(r.secret&&cs.some(c=>c.id===r.campaign_id&&c.owner_id===user.id))newGuides.set(r.campaign_id,r.payload);continue}if(!next[r.kind])continue;const p=clean(r.kind,r.payload),x={...p,id:r.id,campaign:r.campaign_id,...(['clues','sessions','rolls'].includes(r.kind)?{secret:r.secret}:{})};next[r.kind].push(x);newBase.set(r.kind+':'+r.id,{kind:r.kind,campaign:r.campaign_id,id:r.id,owner:r.author_id,version:r.version,secret:r.secret,payload:p})}
 next.active=[prefer,prevActive,next.campaigns[0]?.id].find(id=>next.campaigns.some(c=>c.id===id))||null;if(next.active!==prevActive){preview=false;lastRoll=null;clearRollNotices()}
 // Do not replace a form or unsaved text on background refresh. The caller handles this guard.
 const extraChanged=libraryApply(extra),sessionChanged=stApply(sessionExtra);const provChanged=provApply(provisionsExtra);const deskChanged=deskApply(deskExtra);const changed=extraChanged||sessionChanged||provChanged||deskChanged||JSON.stringify([...base])!==JSON.stringify([...newBase])||JSON.stringify([...guides])!==JSON.stringify([...newGuides])||next.active!==prevActive;
 const prior=base;state=next;base=newBase;guides=newGuides;if(changed||loading)render();stAfterPull();deskAttention();if(prevActive===next.active&&prior.has('campaigns:'+next.active))notifyNewRolls(prior);setBlocked(false);
 liveLast=Date.now();if(targetRevision!==null)liveRevision=targetRevision;
 liveFailures=0;liveRetryAfter=0;
 livePartial=!!(extra.error||extra.pinError||extra.noteError||extra.positionError||sessionExtra.error||provisionsExtra.error||deskExtra.error);
 syncText(livePartial?'Core synced · some tools reconnecting':(liveConnected?'Live · ':'Cloud synced · ')+new Date().toLocaleTimeString([], {hour:'2-digit',minute:'2-digit',second:'2-digit'}));
}
function snapshot(){const m=new Map();for(const k of kinds)for(const x of state[k])m.set(k+':'+x.id,{kind:k,id:x.id,campaign:k==='campaigns'?x.id:x.campaign,payload:payload(k,x),secret:['clues','sessions','rolls'].includes(k)&&!!x.secret});return m}
async function commitChanges(){if(!user||busy||loading)return;const next=snapshot(), changed=[], campaignOps=[];for(const [key,x] of next){const old=base.get(key);if(!old||JSON.stringify(old.payload)!==JSON.stringify(x.payload)||old.secret!==x.secret){if(x.kind==='campaigns')campaignOps.push({x,old});else changed.push({op:old?'update':'insert',id:x.id,campaign_id:x.campaign,kind:x.kind,secret:x.secret,payload:x.payload,expected:old?.version??null})}}
 for(const [key,old] of base)if(!next.has(key)){if(old.kind==='campaigns')campaignOps.push({x:old,old,remove:true});else if(next.has('campaigns:'+old.campaign))changed.push({op:'delete',id:old.id,campaign_id:old.campaign,kind:old.kind,secret:old.secret,expected:old.version})}
 if(!changed.length&&!campaignOps.length)return;busy=true;syncText('Saving to cloud…');const wanted=state.active;
 try{for(const {x,old,remove} of campaignOps){if(!old)await rpc('ea_create',{cid:x.id,body:x.payload});else await rpc('ea_campaign_change',{cid:x.id,expected:old.version,body:x.payload,remove:!!remove})}if(changed.length)await rpc('ea_apply',{changes:changed});await pull(wanted);toast('Cloud changes saved')}
 catch(e){toast('Save failed: '+fail(e));syncText('Save failed — reloading');try{await pull(wanted)}catch(e2){syncText('Offline — reload before editing');setBlocked(true)}}finally{busy=false;render()}
}
function setBlocked(v){document.querySelector('#shell').inert=v}
function pendingInvite(){const raw=new URL(location.href).searchParams.get('join');if(raw){if(/^[0-9a-f-]{36}$/i.test(raw))sessionStorage.setItem('ea-invite',raw);else sessionStorage.removeItem('ea-invite');const u=new URL(location.href);u.searchParams.delete('join');history.replaceState(null,'',u)}return sessionStorage.getItem('ea-invite')}
function inviteUrl(token){const u=new URL(location.href);u.hash='';u.search='';u.searchParams.set('join',token);return u.href}
async function showInvite(action='read'){
 if(!state.keeper||busy)return;const cid=state.active,c=accessCampaign(cid),closed=!!c?.joinsClosed;if(closed&&action==='rotate'){toast('Reopen campaign joining before generating a link.');return}busy=true;try{const data=await rpc('ea_invite',{cid,action});let members;try{members=(await rpc('ea_library_roster',{})).filter(m=>m.campaign_id===cid)}catch{const {data,error}=await db.from('ea_members').select('user_id').eq('campaign_id',cid);if(error)throw error;members=data}
 modal('Campaign invitations',`${campaignAccessControls(true)}<p>${closed?'Joining is closed. Existing invitations cannot admit new accounts. An unexpired link can work again when joining reopens.':'Only you, the campaign creator, can issue or revoke links. Anyone with an active link and an account can join as an investigator.'}</p>${data?`<label class="field" style="margin-top:14px">Invitation link<input id="inviteLink" readonly value="${esc(inviteUrl(data.token))}"></label><p class="muted">Expires ${esc(new Date(data.expires_at).toLocaleString())} · revoking a link does not remove existing players.</p><div class="actions"><button id="copyInvite" class="primary" ${closed?'disabled':''}>Copy link</button><button id="revokeInvite">Revoke link</button></div>`:'<p style="margin-top:14px">No active invitation.</p>'}<div class="actions" style="margin:12px 0"><button id="rotateInvite" ${closed?'disabled':''}>${data?'Rotate link':'Generate invitation'}</button></div><h3>Joined accounts (${members.length})</h3><p class="muted">These accounts have accepted an invitation. Only the Keeper can view this roster; an account may have joined without making an investigator.</p>${members.map(m=>`<div class="listrow"><div><strong>${esc(m.display_name||m.email||m.user_id)}</strong><small>${esc(m.email&&m.display_name?m.email:"")} ${m.joined_at?esc(new Date(m.joined_at).toLocaleString()):"Join date unavailable"}</small></div><button class="small danger" data-remove-member="${esc(m.user_id)}">Remove</button></div>`).join('')}`);
 }catch(e){toast(fail(e))}finally{busy=false}
}
async function importPack(file){if(!file||!user||busy)return;busy=true;let cid=null;try{const p=JSON.parse(await file.text());if(!p.campaign||!Array.isArray(p.acts)||p.acts.length!==5||!Array.isArray(p.clues)||!Array.isArray(p.npcs)||!Array.isArray(p.sections))throw Error('Invalid private scenario file');cid=uid();await rpc('ea_create',{cid,body:clean('campaigns',p.campaign)});const ids=new Map(p.clues.map(x=>[x.id,uid()]));const changes=p.clues.map(x=>({op:'insert',id:ids.get(x.id),campaign_id:cid,kind:'clues',secret:true,payload:clean('clues',{...x,links:(x.links||[]).map(i=>ids.get(i)).filter(Boolean)})}));changes.push({op:'insert',id:uid(),campaign_id:cid,kind:'guide',secret:true,payload:{acts:p.acts,npcs:p.npcs,sections:p.sections}});await rpc('ea_apply',{changes});await pull(cid);preview=false;go('campaign-home');toast('Private scenario imported; all clues hidden')}
 catch(e){toast('Import failed: '+fail(e)+(cid?' — an empty campaign may remain.':''));try{await pull(cid)}catch{}}finally{busy=false;render()}}

// Realtime carries only a revision number for the signed-in account. Fetch
// authoritative records through RLS, including after hiding/deleting evidence.
const liveProbeConnected=25000,liveProbeBackup=12000,liveFullInterval=60000,liveMinInterval=1800;
let liveChannel=null,liveConnected=false,liveDirty=false,liveLast=0,liveWake=null;
let liveRevision=null,livePendingRevision=null,liveLastProbe=0,liveFailures=0,liveRetryAfter=0,livePartial=false;
function stopLive(){clearInterval(refreshTimer);clearTimeout(liveWake);refreshTimer=null;liveWake=null;liveDirty=false;liveConnected=false;liveLast=0;liveRevision=null;livePendingRevision=null;liveLastProbe=0;liveFailures=0;liveRetryAfter=0;livePartial=false;if(liveChannel){db.removeChannel(liveChannel).catch(()=>{});liveChannel=null}}
function scheduleLive(gen,payload){if(gen!==authGeneration||!user)return;
 const revision=payload?.new?.revision;if(revision!=null){livePendingRevision=String(revision);if(liveRevision===livePendingRevision)return}
 liveDirty=true;clearTimeout(liveWake);liveWake=setTimeout(()=>refreshLive(gen),400);
}
async function probeLiveRevision(gen){
 const account=user.id;
 const row=await archiveRead(()=>db.from('ea_sync').select('revision').eq('user_id',account).maybeSingle(),{generation:gen});
 if(gen!==authGeneration||!user)return false;
 const revision=row?.revision==null?'none':String(row.revision);
 // Don't overwrite a newer realtime revision if one arrived during the probe.
 if(!liveDirty)livePendingRevision=revision;
 return revision!==liveRevision;
}
async function refreshLive(gen){if(gen!==authGeneration||!user||busy||loading||document.hidden||mapDrag||vttDrag||vttBusy||evidenceDrag)return;
 const diceOpen=!!$('#diceForm');if(!diceOpen&&($('#modal').classList.contains('open')||document.activeElement?.matches('input,textarea,select')))return;
 const now=Date.now();
 if(now<liveRetryAfter||now-liveLast<liveMinInterval)return;
 const fullDue=liveFailures>0&&liveDirty||now-liveLast>=(livePartial?20000:liveFullInterval);
 const probeDue=now-liveLastProbe>=(liveConnected?liveProbeConnected:liveProbeBackup);
 if(!liveDirty&&!fullDue&&!probeDue)return;
 loading=true;
 try{
  if(liveDirty||fullDue){try{await pull()}catch(e){if(gen===authGeneration)liveDirty=true;throw e}}
  else{
   liveLastProbe=Date.now();
   if(await probeLiveRevision(gen)||liveDirty){if(gen===authGeneration&&user){try{await pull()}catch(e){if(gen===authGeneration)liveDirty=true;throw e}}}
   else if(gen===authGeneration){liveFailures=0;liveRetryAfter=0}
  }
 }catch(e){if(gen===authGeneration){
  liveFailures=Math.min(liveFailures+1,4);liveLastProbe=0;
  liveRetryAfter=Date.now()+Math.min(40000,5000*2**(liveFailures-1));
  syncText('Sync unavailable · retrying automatically');
 }}
 finally{if(gen===authGeneration)loading=false}
}
function startLive(gen){
 // Initial snapshot is complete; retain partial-error state for fast recovery.
 const partial=livePartial;stopLive();livePartial=partial;liveLast=Date.now();liveLastProbe=Date.now();
 const account=user.id;
 try{liveChannel=db.channel('archive-sync-'+account).on('postgres_changes',{event:'INSERT',schema:'public',table:'ea_sync',filter:'user_id=eq.'+account},payload=>scheduleLive(gen,payload)).on('postgres_changes',{event:'UPDATE',schema:'public',table:'ea_sync',filter:'user_id=eq.'+account},payload=>scheduleLive(gen,payload)).subscribe(status=>{if(gen!==authGeneration||!user)return;liveConnected=status==='SUBSCRIBED';syncText(liveConnected?(livePartial?'Live · some tools reconnecting':'Live connected'):'Reconnecting · backup sync active');
 // Probe shortly after connecting to catch changes between snapshot and subscription.
 if(liveConnected)liveLastProbe=0;
 })}catch(e){syncText('Live unavailable · backup sync active')}
 refreshTimer=setInterval(()=>refreshLive(gen),750);
}
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&user)scheduleLive(authGeneration)});
window.addEventListener('online',()=>{if(user)scheduleLive(authGeneration)});

// Keep the portrait bounded so it fits the existing JSON record size limit.
function portraitExtras(p){const v=p?.profilePortrait;return typeof v==='string'&&v.length<=60000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(v)?{profilePortrait:v}:{}}
