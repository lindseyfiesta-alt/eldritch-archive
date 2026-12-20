'use strict';
// Chronicle Workshop: selective copies. The server independently authorizes every record.
function cwCompleted(c){return libraryCampaignStatus(c).key==='completed'}
function cwSources(){return state.campaigns.filter(cwCompleted)}
function cwDestinations(){return state.campaigns.filter(c=>!cwCompleted(c))}
function cwRecords(src,dst){
 if(!user||preview||!cwSources().some(c=>c.id===src)||!cwDestinations().some(c=>c.id===dst))return [];
 const own=(k,x)=>base.get(k+':'+x.id)?.owner===user.id, keeper=isKeeper(src)&&isKeeper(dst), records=[];
 for(const x of state.investigators.filter(x=>canCreateInvestigator(dst)&&x.campaign===src&&own('investigators',x)))records.push({kind:'investigators',id:x.id,title:x.name,detail:x.archetype?'Template-linked character · select its archetype too if available':'Character sheet · stats, skills, equipment and portrait'});
 if(keeper){
  for(const x of state.clues.filter(x=>x.campaign===src&&own('clues',x)))records.push({kind:'clues',id:x.id,title:x.title,detail:'Clue · imported hidden, open, without strings or notes'});
  if(stAccount===user.id&&!stError){
   const rows=stRows.filter(r=>r.campaign_id===src),templates=rows.find(r=>r.kind==='settings')?.body?.templates||{};
   for(const [id,t] of Object.entries(templates))records.push({kind:'archetype',id,title:t.name,detail:`${t.archived?'Archived · ':''}${t.ability||'Custom template'}`});
   for(const r of rows.filter(r=>['handout','objective'].includes(r.kind)&&r.author_id===user.id))records.push({kind:r.kind,id:r.id,title:r.body.title,detail:r.kind==='handout'?'Imported hidden':'Imported hidden and open'});
  }
 }
 return records;
}
const cwTypes=[['archetype','Archetypes'],['clues','Evidence'],['investigators','Investigators'],['handout','Handouts'],['objective','Mission objectives']];
function cwUpdate(f){const src=f.elements.source.value,dst=f.elements.destination.value,records=cwRecords(src,dst),box=f.querySelector('#cwRecords');
 box.innerHTML=cwTypes.map(([kind,label])=>{const rows=records.filter(r=>r.kind===kind);return rows.length?`<section class="cw-group"><h3>${label} <span class="tag">${rows.length}</span></h3>${rows.map(r=>`<label class="cw-record"><input type="checkbox" data-cw-kind="${r.kind}" data-cw-id="${esc(r.id)}"><span><strong>${esc(r.title)}</strong><small>${esc(r.detail)}</small></span></label>`).join('')}</section>`:''}).join('')||'<p class="muted">No eligible materials in this combination. Players can reuse only their own investigators; other materials require Keeper ownership of both campaigns.</p>';
 if(!canCreateInvestigator(dst))box.insertAdjacentHTML('afterbegin','<p class="muted">Character creation is closed in the destination campaign. Investigator copies are unavailable.</p>');f.querySelector('#cwHealth').hidden=!records.some(r=>r.kind==='investigators');cwCount(f);
}
function cwCount(f){const n=f.querySelectorAll('[data-cw-kind]:checked').length;f.querySelector('#cwCount').textContent=`${n} selected · maximum 50 per copy`;f.querySelector('button[type=submit]').disabled=n===0||n>50||busy;}
function cwOpen(preferred=''){
 if(!user||preview||busy||loading)return;const sources=cwSources(),destinations=cwDestinations();
 if(!sources.length||!destinations.length){modal('Chronicle Workshop',`<p>${!sources.length?'Conclude a campaign first to reuse its materials.':'Create or join a current campaign first, then return to the Workshop.'}</p><div class="actions"><button data-act="close">Close</button></div>`);return;}
 const opts=(rows,selected)=>rows.map(c=>`<option value="${esc(c.id)}" ${c.id===selected?'selected':''}>${esc(c.name)}${isKeeper(c.id)?' · Keeper':''}</option>`).join('');
 modal('Chronicle Workshop',`<form id="cwForm" class="cw-form"><div class="eyebrow">From the archives · Reuse and revise</div><p>Copy selected materials into a current campaign. The originals are preserved. New Keeper clues and handouts stay hidden until revealed.</p><div class="cw-transfer"><label class="field">From · Concluded campaign<select name="source">${opts(sources,preferred)}</select></label><span aria-hidden="true">→</span><label class="field">Into · Current campaign<select name="destination">${opts(destinations,state.active)}</select></label></div><div id="cwRecords"></div><label id="cwHealth" class="cw-record"><input type="checkbox" name="restore_health"><span>Restore HP, SAN and MP to starting values<small>Otherwise retain current resources. Luck is retained either way.</small></span></label><p class="muted">Character notes, map tokens, evidence strings, shared notes, roll history, private messages and ability usage are not copied. Copy a character's archetype in the same batch to retain its ability; otherwise assign a new template later. Duplicate template names stop the batch rather than overwrite anything.</p><p id="cwStatus" role="status"></p><div class="cw-footer"><span id="cwCount" aria-live="polite"></span><button type="submit" class="primary" disabled>Copy selected materials</button></div></form>`);
 const f=$('#cwForm');f.dataset.account=user.id;cwUpdate(f);
}
document.addEventListener('click',e=>{const b=e.target.closest?.('button');if(b?.id==='cwOpen')cwOpen();});
document.addEventListener('change',e=>{const f=e.target.closest?.('#cwForm');if(!f)return;if(['source','destination'].includes(e.target.name))cwUpdate(f);else cwCount(f);});
document.addEventListener('submit',async e=>{const f=e.target;if(f.id!=='cwForm')return;e.preventDefault();if(!user||preview||busy||loading||f.dataset.account!==user.id)return;
 const src=f.elements.source.value,dst=f.elements.destination.value,eligible=cwRecords(src,dst),picks=[...f.querySelectorAll('[data-cw-kind]:checked')].map(i=>({kind:i.dataset.cwKind,id:i.dataset.cwId}));if(!picks.length||picks.length>50||picks.some(p=>!eligible.some(r=>r.id===p.id&&r.kind===p.kind)))return;
 const gen=authGeneration,submit=f.querySelector('button[type=submit]'),status=f.querySelector('#cwStatus');busy=true;submit.disabled=true;status.textContent='Copying selected materials…';try{const result=await rpc('ea_chronicle_copy',{source_id:src,destination_id:dst,selections:picks,restore_health:f.elements.restore_health.checked});if(gen!==authGeneration)return;status.textContent='Copied successfully. Refreshing archive…';try{await pull(dst)}catch(err){status.textContent='Copy saved, but refresh failed. Reload before copying again.';return}if(gen!==authGeneration)return;close();go('campaign-home');toast(`${result.copied} materials copied${result.detached?` · ${result.detached} character archetype(s) detached`:''}`);}catch(err){if(gen===authGeneration)status.textContent='Copy failed: '+fail(err);}finally{if(gen===authGeneration){busy=false;if(f.isConnected&&status.textContent.startsWith('Copy failed'))cwCount(f);}}
});
