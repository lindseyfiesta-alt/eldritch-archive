'use strict';
// Do not copy, expose or store passwords. Supabase verifies its own email link
// and issues the recovery session. This module only renders the recovery UI.
const resetStorageKey='ea-password-recovery-account';
function readResetMarker(){try{return sessionStorage.getItem(resetStorageKey)}catch{return null}}
function writeResetMarker(id){try{if(id)sessionStorage.setItem(resetStorageKey,id);else sessionStorage.removeItem(resetStorageKey)}catch{}}
const resetLandingUrl=new URL(location.href);
const resetLanding=resetLandingUrl.searchParams.get('recovery')==='1'||new URLSearchParams(resetLandingUrl.hash.slice(1)).get('type')==='recovery';
let recoveryGate=resetLanding||!!readResetMarker(),recoveryAccount=null,recoveryBusy=false,recoveryChanged=false,recoveryWait=null,recoveryView='signin';

function authScreen(view,message){
 recoveryView=view;
 $('#gateTitle').textContent=view==='request'?'Reset your password':view==='new'?'Set a new password':view==='pending'?'Verifying your reset link':'Enter the archive';
 $('#authForm').hidden=view!=='signin';
 $('#recoveryRequestForm').hidden=view!=='request';
 $('#recoveryPasswordForm').hidden=view!=='new';
 gate(message);
}
function authButtons(form,locked){form.querySelectorAll('button,input').forEach(x=>x.disabled=locked)}
function resetRedirectUrl(){
 const u=new URL(location.href);
 if(u.pathname.endsWith('/index.html'))u.pathname=u.pathname.slice(0,-'index.html'.length);
 else if(!u.pathname.endsWith('/'))u.pathname+='/';
 u.search='';u.hash='';u.searchParams.set('recovery','1');
 return u.href;
}
function scrubResetUrl(){
 const u=new URL(location.href);
 for(const k of ['recovery','code','token_hash','type','error','error_code','error_description'])u.searchParams.delete(k);
 if(u.hash)u.hash='';
 if(u.href!==location.href)history.replaceState(history.state,'',u.href);
}
function beginPasswordRequest(message){
 if(recoveryBusy)return;
 // Pre-fill from the sign-in email when possible, but never from a password.
 const email=$('#authForm').elements.email.value.trim();
 if(email&&!$('#recoveryRequestForm').elements.email.value)$('#recoveryRequestForm').elements.email.value=email;
 $('#authForm').elements.password.value='';
 authScreen('request',message||'Enter the email address associated with your account.');
}
async function requestPasswordReset(e){
 e.preventDefault();const f=e.currentTarget;
 if(!db||recoveryBusy||!f.reportValidity())return;
 const email=f.elements.email.value.trim();recoveryBusy=true;authButtons(f,true);
 gateMessage.textContent='Requesting a reset link…';
 try{
  const {error}=await db.auth.resetPasswordForEmail(email,{redirectTo:resetRedirectUrl()});
  // Keep account existence private. Only report service/rate-limit failures.
  if(error&&Number(error.status)===429)gateMessage.textContent='Too many requests. Please wait before requesting another link.';
  else if(error&&(!error.status||Number(error.status)>=500))gateMessage.textContent='The reset service is temporarily unavailable. Please try again shortly.';
  else gateMessage.textContent='If an account exists for that email, you will receive a password reset link. Check your inbox and spam folder.';
 }catch{gateMessage.textContent='Could not request a reset link. Check your connection and try again.'}
 finally{recoveryBusy=false;authButtons(f,false)}
}
function suspendArchiveForRecovery(){
 // Abort any in-flight archive load and background sync. This also prevents a
 // recovery session opened for a different account from reusing the old view.
 if(user||loading){authGeneration++;stopLive();user=null;state=blank();base=new Map();guides=new Map();loading=false;close();libraryReset();}
}
function verifiedRecovery(session){
 const id=session?.user?.id;if(!id)return;
 suspendArchiveForRecovery();
 clearTimeout(recoveryWait);recoveryGate=true;recoveryAccount=id;
 writeResetMarker(id);scrubResetUrl();
 const f=$('#recoveryPasswordForm');f.reset();
 f.querySelector('[type=submit]').disabled=false;
 $('#recoveryCancel').textContent='Cancel and return to sign in';
 authScreen('new','Choose a new password of at least 8 characters.');
}
function unverifiedRecovery(message='This password reset link is invalid, expired, or already used. Request a new one.'){
 suspendArchiveForRecovery();
 clearTimeout(recoveryWait);recoveryGate=true;recoveryAccount=null;writeResetMarker(null);scrubResetUrl();
 $('#recoveryPasswordForm').reset();
 authScreen('request',message);
}
// Called synchronously from Supabase's auth listener. Do not make Supabase
// calls inside that callback; async operations use ordinary UI handlers.
function recoveryAuthEvent(event,session){
 if(event==='PASSWORD_RECOVERY'){
  if(session?.user?.id)verifiedRecovery(session);
  else unverifiedRecovery();
  return true;
 }
 if(!recoveryGate)return false;
 if(event==='SIGNED_OUT'&&recoveryAccount&&!recoveryBusy)unverifiedRecovery('Your reset session ended. Request a new link.');
 else if(recoveryAccount&&session&&session.user?.id!==recoveryAccount&&!recoveryBusy)unverifiedRecovery('Your account session changed. Request a new reset link.');
 return true;
}
function initRecoverySession(session){
 if(!recoveryGate)return false;
 if(recoveryAccount)return true;
 // Only restore a previously verified recovery event in this same tab,
 // and only if Supabase still has that account's session. A URL marker alone
 // is never sufficient authorization to change an existing account password.
 const marker=readResetMarker();
 if(!resetLanding&&marker&&session?.user?.id===marker){verifiedRecovery(session);return true}
 // Supabase may dispatch PASSWORD_RECOVERY just after getSession resolves.
 // Never open the archive while waiting, even if a normal session exists.
 clearTimeout(recoveryWait);
 authScreen('pending','Please wait while your reset link is checked.');
 recoveryWait=setTimeout(()=>{if(recoveryGate&&!recoveryAccount&&recoveryView==='pending')unverifiedRecovery()},2000);
 return true;
}
async function saveNewPassword(e){
 e.preventDefault();const f=e.currentTarget;
 if(!db||!recoveryGate||!recoveryAccount||recoveryBusy||recoveryChanged||!f.reportValidity())return;
 const password=f.elements.password.value,confirmation=f.elements.confirmPassword.value;
 if(password!==confirmation){gateMessage.textContent='The passwords do not match. Please try again.';return}
 if(password.length<8){gateMessage.textContent='Choose a password of at least 8 characters.';return}
 recoveryBusy=true;authButtons(f,true);gateMessage.textContent='Updating your password…';
 try{
  const {data,error}=await db.auth.getSession();
  if(error||data.session?.user?.id!==recoveryAccount){unverifiedRecovery('Your reset session expired or changed. Request a new link.');return}
  const result=await db.auth.updateUser({password});
  if(result.error){
   if([401,403].includes(Number(result.error.status))){unverifiedRecovery('Your reset session expired. Request a new link.');return}
   gateMessage.textContent=result.error.message||'The password could not be updated. Please try again.';
   return;
  }
  recoveryChanged=true;f.reset();
  await finishRecovery();
 }catch{gateMessage.textContent=recoveryChanged?'Your password was changed. Select Return to sign in to finish.':'Could not update your password. Please try again.'}
 finally{
  recoveryBusy=false;authButtons(f,false);
  if(recoveryChanged){f.querySelector('[type=submit]').disabled=true;$('#recoveryCancel').textContent='Return to sign in';}
 }
}
async function finishRecovery(){
 // The provider handles refresh-token revocation. On a successful password
 // reset, sign out all sessions; abandoning recovery signs out this browser only.
 const changed=recoveryChanged;
 const {error}=await db.auth.signOut({scope:changed?'global':'local'});
 if(error){
  const {data, error:sessionError}=await db.auth.getSession();
  if(sessionError||data?.session){
  gateMessage.textContent=changed?'Password changed. Select Return to sign in to finish signing out.':'Could not end your reset session. Please try again.';
  return;
  }
 }
 clearTimeout(recoveryWait);writeResetMarker(null);recoveryGate=false;recoveryAccount=null;recoveryChanged=false;scrubResetUrl();
 $('#recoveryPasswordForm').reset();$('#recoveryRequestForm').reset();
 await activate(null);
 authScreen('signin',changed?'Password updated successfully. Sign in with your new password.':'Sign in to your campaign.');
}
async function exitRecovery(){
 if(recoveryBusy)return;
 if(!recoveryGate){authScreen('signin','Sign in to your campaign.');return}
 if(!db)return;
 recoveryBusy=true;const form=recoveryView==='new'?$('#recoveryPasswordForm'):$('#recoveryRequestForm');authButtons(form,true);
 try{await finishRecovery()}catch{gateMessage.textContent='Could not end the reset session. Please try again.'}
 finally{recoveryBusy=false;authButtons(form,false);if(recoveryChanged)$('#recoveryPasswordForm').querySelector('[type=submit]').disabled=true;}
}
function bindPasswordRecovery(){
 $('#forgotPassword').onclick=()=>beginPasswordRequest();
 $('#recoveryRequestForm').onsubmit=requestPasswordReset;
 $('#recoveryPasswordForm').onsubmit=saveNewPassword;
 $('#recoveryBack').onclick=exitRecovery;
 $('#recoveryCancel').onclick=exitRecovery;
 if(recoveryGate)authScreen('pending','Please wait while your reset link is checked.');
}
