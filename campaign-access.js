'use strict';
// Campaign access settings are server-maintained columns, never campaign payload fields.
function accessCampaign(cid=state.active){return state.campaigns.find(c=>c.id===cid)}
function accessReady(c){return c?.accessReady===true}
function canCreateInvestigator(cid=state.active){const c=accessCampaign(cid);return !!c&&(!c.investigatorsClosed||(!preview&&isKeeper(cid)))}
function creationClosedMessage(){return 'Character creation is closed for this campaign. Ask your Keeper to reopen it.'}
function accessClosedNotice(cid=state.active){
 const c=accessCampaign(cid);if(!c||!c.investigatorsClosed||canCreateInvestigator(cid))return '';
 return '<div class="card access-notice" role="status"><strong>Character creation is closed</strong><p>Existing investigators can still play. Ask your Keeper to reopen creation for a new investigator.</p></div>';
}
function campaignAccessControls(invitation=false){
 const c=accessCampaign();if(!c||!state.keeper||preview)return '';
 if(!accessReady(c))return '<section class="card campaign-access"><h2>Campaign access</h2><p>Run the Update 36 database migration to enable the access controls.</p></section>';
 const row=(key,title,description,closed)=>`<div class="access-row"><div><h3>${title}</h3><p>${description}</p><span class="access-state ${closed?'access-closed':'access-open'}">${closed?'Closed':'Open'}</span></div><button type="button" data-access-setting="${key}" data-access-closed="${closed?'false':'true'}" data-access-campaign="${esc(c.id)}" class="${closed?'primary':''}">${closed?'Reopen':'Close'} ${key==='joins'?'joining':'creation'}</button></div>`;
 return `<section class="card campaign-access" ${invitation?'id="accessInvitationPanel"':''}><h2>Campaign access</h2>${row('joins','New players','Controls whether new accounts can join using an invitation. Current members stay in the campaign.',c.joinsClosed)}${row('investigators','Character creation','Controls new player investigators, including unfinished drafts and reused characters. Existing sheets remain editable.',c.investigatorsClosed)}<p class="muted access-foot">Keeper-created characters are always allowed. You can reopen either setting independently.</p></section>`;
}
document.addEventListener('click',async e=>{
 const b=e.target.closest?.('[data-access-setting]');if(!b)return;
 const cid=b.dataset.accessCampaign,setting=b.dataset.accessSetting,closed=b.dataset.accessClosed==='true';
 if(!user||preview||busy||loading||cid!==state.active||!isKeeper(cid)||!accessReady(accessCampaign(cid)))return;
 if(!['joins','investigators'].includes(setting))return;
 const current=accessCampaign(cid);if((setting==='joins'?current.joinsClosed:current.investigatorsClosed)===closed)return;
 const inInvite=!!document.getElementById('accessInvitationPanel');
 const gen=authGeneration;busy=true;b.disabled=true;let saved=false,refreshed=false;
 try{
   await rpc('ea_set_campaign_access',{cid,setting,closed});saved=true;
   if(gen!==authGeneration)return;
   await pull(cid);refreshed=true;
   if(gen===authGeneration)toast((setting==='joins'?'Campaign joining':'Character creation')+(closed?' closed':' reopened'));
 }catch(err){if(gen===authGeneration){toast(saved?'Setting saved, but refresh failed. Reload before changing it again.':fail(err));if(saved)setBlocked(true);}}
 finally{if(gen===authGeneration){busy=false;b.disabled=false;if(refreshed){render();if(inInvite)await showInvite();}}}
});
