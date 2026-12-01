const $ = id => document.getElementById(id);
const money = n => 'KSh ' + Number(n || 0).toLocaleString('en-KE');
let token = localStorage.getItem('nexaearn_access_token') || '';
let mode = 'login';
let me = null;
let tasksCache = [];
let surveysCache = [];

function toast(message) { const el=$('toast'); el.textContent=message; el.classList.add('show'); clearTimeout(toast.timer); toast.timer=setTimeout(()=>el.classList.remove('show'),4200); }
function setMessage(id, message, ok=false) { const el=$(id); if(el){el.textContent=message;el.style.color=ok?'#5ee0a0':'#ff9caf';} }
function esc(value) { return String(value ?? '').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
async function api(path, options={}) {
  const headers={'Content-Type':'application/json',...(options.headers||{})};
  if(token) headers.Authorization='Bearer '+token;
  const response=await fetch('/api'+path,{...options,headers});
  const data=await response.json().catch(()=>({}));
  if(!response.ok) throw new Error(data.error||data.message||'Request failed');
  return data;
}
function authMode(next) {
  mode=next; const signup=mode==='register';
  $('loginTab').classList.toggle('active',!signup); $('registerTab').classList.toggle('active',signup);
  $('nameField').classList.toggle('hidden',!signup); $('phoneField').classList.toggle('hidden',!signup); $('referralField').classList.toggle('hidden',!signup);
  $('authTitle').textContent=signup?'Create your account':'Welcome back';
  $('authHint').textContent=signup?'Join NexaEarn and start earning.':'Sign in to continue to your dashboard.';
  $('authSubmit').textContent=signup?'Create account':'Sign in';
  $('password').autocomplete=signup?'new-password':'current-password';
}
$('loginTab').onclick=()=>authMode('login'); $('registerTab').onclick=()=>authMode('register');
$('authForm').onsubmit=async e=>{
  e.preventDefault(); $('authSubmit').disabled=true; setMessage('authMessage','Please wait…',true);
  try {
    let data;
    if(mode==='register') {
      data=await api('/register',{method:'POST',body:JSON.stringify({name:$('name').value,phone:$('phone').value,email:$('email').value,password:$('password').value,referral:$('referral').value})});
      if(!data.access_token){setMessage('authMessage','Account created. Confirm your email, then log in. '+data.message,true);return;}
    } else data=await api('/login',{method:'POST',body:JSON.stringify({email:$('email').value,password:$('password').value})});
    token=data.access_token; localStorage.setItem('nexaearn_access_token',token);
    if(data.refresh_token)localStorage.setItem('nexaearn_refresh_token',data.refresh_token);
    await loadApp();
  } catch(err){setMessage('authMessage',err.message);} finally {$('authSubmit').disabled=false;}
};
$('logoutBtn').onclick=async()=>{try{await api('/logout',{method:'POST'});}catch{} token='';me=null;localStorage.removeItem('nexaearn_access_token');localStorage.removeItem('nexaearn_refresh_token');$('appView').classList.add('hidden');$('authView').classList.remove('hidden');$('logoutBtn').classList.add('hidden');$('headerName').textContent='';};

async function loadApp(){
  try { const data=await api('/me'); me=data; renderMe(data); $('authView').classList.add('hidden');$('appView').classList.remove('hidden');$('logoutBtn').classList.remove('hidden');$('headerName').textContent=data.user.name||data.user.email; await showView('overview'); }
  catch(err){ if(err.message.toLowerCase().includes('session')||err.message.toLowerCase().includes('log in')){$('logoutBtn').click();return;} throw err; }
}
function renderMe(data){
  const u=data.user; $('memberName').textContent=u.name||'Member'; $('memberStatus').textContent=u.email||''; $('headerName').textContent=u.name||u.email; $('adminNav').classList.toggle('hidden',u.role!=='admin');
  $('statusPill').textContent=u.is_active?'Active member':'Pending activation'; $('statusPill').classList.toggle('active',!!u.is_active);
  $('activationBox').classList.toggle('hidden',!!u.is_active); $('walletBalance').textContent=money(data.balance); $('lifetimeBalance').textContent=money(data.balance+data.pending); $('surveyBalance').textContent=money(data.survey_reward_balance);
  $('referralCode').textContent=u.referral_code||'—'; $('inviteLink').value=location.origin+'/?ref='+encodeURIComponent(u.referral_code||''); $('withdrawPhone').value=u.phone||'';
  renderTransactions(data.transactions||[]);
}
$('activateBtn').onclick=async()=>{try{const d=await api('/registration/pay',{method:'POST',body:JSON.stringify({})});toast(d.message||'M-Pesa prompt sent.');}catch(e){toast(e.message);}};
$('copyLink').onclick=async()=>{try{await navigator.clipboard.writeText($('inviteLink').value);toast('Referral link copied.');}catch{ $('inviteLink').select();toast('Copy the selected referral link.'); }};
$('memberNav').onclick=e=>{const btn=e.target.closest('[data-view]');if(btn)showView(btn.dataset.view);};
async function showView(view){
  document.querySelectorAll('.nav-tab').forEach(b=>b.classList.toggle('active',b.dataset.view===view));
  document.querySelectorAll('.view').forEach(v=>v.classList.add('hidden')); $(view+'View').classList.remove('hidden');
  try {
    if(view==='tasks') await loadTasks(); if(view==='surveys') await loadSurveys(); if(view==='referrals') await loadReferrals(); if(view==='history') await loadHistory(); if(view==='admin') await loadAdmin();
  } catch(e){toast(e.message);}
}
function renderTransactions(items){const html=items.length?items.map(x=>`<div class="record"><div class="record-main"><b>${esc(x.kind.replaceAll('_',' '))}</b><small>${esc(x.note||'')} · ${new Date(x.created_at).toLocaleString()}</small></div><b>${money(x.amount)}</b></div>`).join(''):'<div class="empty-state">No wallet transactions yet.</div>';$('recentTransactions').innerHTML=html;}
async function loadTasks(){const d=await api('/tasks');tasksCache=d.tasks||[];$('taskList').innerHTML=tasksCache.length?tasksCache.map(t=>`<article class="activity-card"><div class="card-meta"><span class="tag">${esc((t.category||'task').replaceAll('_',' '))}</span><span class="tag">Reward ${money(t.reward)}</span><span class="tag">Unlock ${money(t.unlocking_fee)}</span></div><h3>${esc(t.title)}</h3><p>${esc(t.description)}</p>${t.instructions?`<p><b>Instructions:</b> ${esc(t.instructions)}</p>`:''}${t.requirements?`<p><b>Requirements:</b> ${esc(t.requirements)}</p>`:''}<div class="activity-actions">${t.unlocked?`<textarea id="proof-${t.id}" placeholder="Paste your completion proof here"></textarea><button class="btn btn-primary" onclick="submitTask('${t.id}')">Submit proof</button>`:`<button class="btn btn-primary" onclick="unlockTask('${t.id}')">Unlock for ${money(t.unlocking_fee)}</button>`}</div></article>`).join(''):'<div class="panel empty-state">No active tasks are available right now.</div>';}
window.unlockTask=async id=>{try{const d=await api(`/tasks/${id}/unlock`,{method:'POST',body:JSON.stringify({})});toast(d.message||'M-Pesa prompt sent. Wait for confirmation.');}catch(e){toast(e.message);}};
window.submitTask=async id=>{try{const proof=$('proof-'+id).value;const d=await api(`/tasks/${id}/submit`,{method:'POST',body:JSON.stringify({proof})});toast(d.message);await loadTasks();}catch(e){toast(e.message);}};
async function loadSurveys(){const d=await api('/surveys');surveysCache=d.surveys||[];$('surveyList').innerHTML=surveysCache.length?surveysCache.map(s=>`<article class="activity-card"><div class="card-meta"><span class="tag">${esc(s.category==='health'?'Health':'Social Sciences')}</span><span class="tag">Reward KSh 10</span><span class="tag">Unlock KSh 400</span></div><h3>${esc(s.title)}</h3><p>${esc(s.description)}</p>${s.unlocked?`<div class="activity-actions">${(s.questions||[]).map((q,i)=>`<label class="field"><b>${i+1}. ${esc(q)}</b><input id="answer-${s.id}-${i}" placeholder="Your answer" required></label>`).join('')}<button class="btn btn-primary" onclick="submitSurvey('${s.id}',${s.questions.length})">Submit survey</button></div>`:`<button class="btn btn-primary" onclick="unlockSurvey('${s.id}')">Unlock survey — KSh 400</button>`}</article>`).join(''):'<div class="panel empty-state">No active surveys are available right now.</div>';}
window.unlockSurvey=async id=>{try{const d=await api(`/surveys/${id}/unlock`,{method:'POST',body:JSON.stringify({})});toast(d.message||'M-Pesa prompt sent. Survey access follows payment verification.');}catch(e){toast(e.message);}};
window.submitSurvey=async(id,count)=>{try{const answers=Array.from({length:count},(_,i)=>$('answer-'+id+'-'+i).value);if(answers.some(a=>!a.trim()))throw new Error('Please answer every question.');const d=await api(`/surveys/${id}/submit`,{method:'POST',body:JSON.stringify({answers})});toast(d.message);await loadSurveys();}catch(e){toast(e.message);}};
async function loadReferrals(){const d=await api('/referrals');$('referralCount').textContent=d.referrals.length;$('referralList').innerHTML=d.referrals.length?d.referrals.map(r=>`<div class="record"><div class="record-main"><b>${esc(r.name||'Member')}</b><small>${esc(r.email)} · Joined ${new Date(r.created_at).toLocaleDateString()}</small></div><span class="status ${r.is_active?'approved':''}">${r.is_active?'Active':'Not activated'}</span></div>`).join(''):'<div class="empty-state">No direct referrals yet. Share your referral link to invite members.</div>';}
$('withdrawForm').onsubmit=async e=>{e.preventDefault();setMessage('withdrawMessage','Submitting…',true);try{const d=await api('/withdraw',{method:'POST',body:JSON.stringify({amount:Number($('withdrawAmount').value),phone:$('withdrawPhone').value})});setMessage('withdrawMessage',d.message,true);$('withdrawForm').reset();await loadApp();}catch(err){setMessage('withdrawMessage',err.message);}};
async function loadHistory(){const d=await api('/my/submissions');const list=[...(d.tasks||[]).map(x=>({...x,type:'Task'})),...(d.surveys||[]).map(x=>({...x,type:'Survey'}))].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at));$('submissionHistory').innerHTML=list.length?list.map(x=>`<div class="record"><div class="record-main"><b>${x.type} submission</b><small>${new Date(x.created_at).toLocaleString()}</small></div><span class="status ${x.status}">${esc(x.status)}</span></div>`).join(''):'<div class="empty-state">No submissions yet.</div>';const tx=me?.transactions||[];$('transactionHistory').innerHTML=tx.length?tx.map(x=>`<div class="record"><div class="record-main"><b>${esc(x.kind.replaceAll('_',' '))}</b><small>${esc(x.note||'')} · ${new Date(x.created_at).toLocaleString()}</small></div><b>${money(x.amount)}</b></div>`).join(''):'<div class="empty-state">No transactions yet.</div>';}

$('taskForm').onsubmit=async e=>{e.preventDefault();try{const d=await api('/admin/tasks',{method:'POST',body:JSON.stringify({title:$('taskTitle').value,description:$('taskDescription').value,category:$('taskCategory').value,reward:Number($('taskReward').value),instructions:$('taskInstructions').value,requirements:$('taskRequirements').value,unlocking_fee:400})});toast(d.message);e.target.reset();await loadAdmin();}catch(err){toast(err.message);}};
$('surveyForm').onsubmit=async e=>{e.preventDefault();try{const questions=$('surveyQuestions').value.split('\n').map(x=>x.trim()).filter(Boolean);const d=await api('/admin/surveys',{method:'POST',body:JSON.stringify({title:$('surveyTitle').value,description:$('surveyDescription').value,category:$('surveyCategory').value,questions})});toast(d.message);e.target.reset();await loadAdmin();}catch(err){toast(err.message);}};
async function loadAdmin(){const d=await api('/admin/overview');$('adminMembers').textContent=d.users;$('adminPending').textContent=d.pendingSubmissions;$('adminWithdrawals').textContent=d.pendingWithdrawals;
  $('adminTaskSubmissions').innerHTML=(d.submissions||[]).length?d.submissions.map(s=>`<div class="record"><div class="record-main"><b>Task submission</b><small>User ${esc(s.user_id)} · Task ${esc(s.task_id)}<br>${esc(s.proof)}</small></div><div class="record-actions"><button class="btn btn-primary" onclick="reviewTask('${s.id}','approved')">Approve</button><button class="btn btn-ghost" onclick="reviewTask('${s.id}','rejected')">Reject</button></div></div>`).join(''):'<div class="empty-state">No pending task submissions.</div>';
  $('adminSurveySubmissions').innerHTML=(d.surveySubmissions||[]).length?d.surveySubmissions.map(s=>`<div class="record"><div class="record-main"><b>Survey submission</b><small>User ${esc(s.user_id)} · Survey ${esc(s.survey_id)}<br>${esc(JSON.stringify(s.answers))}</small></div><div class="record-actions"><button class="btn btn-primary" onclick="reviewSurvey('${s.id}','approved')">Approve KSh 10</button><button class="btn btn-ghost" onclick="reviewSurvey('${s.id}','rejected')">Reject</button></div></div>`).join(''):'<div class="empty-state">No pending survey submissions.</div>';
  $('adminWithdrawalList').innerHTML=(d.withdrawals||[]).length?d.withdrawals.map(w=>`<div class="record"><div class="record-main"><b>${money(w.amount)} withdrawal</b><small>User ${esc(w.user_id)} · ${esc(w.phone)} · Fee ${money(w.fee)} · ${esc(w.status)}</small></div><div class="record-actions"><button class="btn btn-secondary" onclick="withdrawalStatus('${w.id}','processing')">Processing</button><button class="btn btn-primary" onclick="markPaid('${w.id}')">Mark paid</button><button class="btn btn-ghost" onclick="withdrawalStatus('${w.id}','rejected')">Reject</button></div></div>`).join(''):'<div class="empty-state">No pending withdrawals.</div>';
  $('adminPayments').innerHTML=(d.payments||[]).slice(0,20).map(p=>`<div class="record"><div class="record-main"><b>${esc(p.purpose)} · ${money(p.amount)}</b><small>${esc(p.phone)} · ${esc(p.status)} · ${p.mpesa_receipt?esc(p.mpesa_receipt):'Awaiting receipt'}</small></div><span class="status ${p.status}">${esc(p.status)}</span></div>`).join('')||'<div class="empty-state">No payments recorded.</div>';
  const [tasks,surveys]=await Promise.all([api('/admin/tasks'),api('/admin/surveys')]);
  $('adminTaskList').innerHTML=tasks.tasks.map(t=>`<div class="record"><div class="record-main"><b>${esc(t.title)}</b><small>${esc(t.category)} · ${money(t.reward)} · Unlock KSh 400</small></div><button class="btn ${t.active?'btn-ghost':'btn-primary'}" onclick="toggleTask('${t.id}',${!t.active})">${t.active?'Deactivate':'Activate'}</button></div>`).join('')||'<div class="empty-state">No tasks created.</div>';
  $('adminSurveyList').innerHTML=surveys.surveys.map(s=>`<div class="record"><div class="record-main"><b>${esc(s.title)}</b><small>${esc(s.category)} · ${s.questions.length} questions · KSh 400 unlock</small></div><button class="btn ${s.active?'btn-ghost':'btn-primary'}" onclick="toggleSurvey('${s.id}',${!s.active})">${s.active?'Deactivate':'Activate'}</button></div>`).join('')||'<div class="empty-state">No surveys created.</div>';
}
window.reviewTask=async(id,status)=>{try{await api(`/admin/submissions/${id}/review`,{method:'POST',body:JSON.stringify({status})});toast('Task submission '+status+'.');await loadAdmin();}catch(e){toast(e.message);}};
window.reviewSurvey=async(id,status)=>{try{await api(`/admin/surveys/submissions/${id}/review`,{method:'POST',body:JSON.stringify({status})});toast(status==='approved'?'Survey approved. KSh 10 credited to non-withdrawable survey balance.':'Survey rejected.');await loadAdmin();}catch(e){toast(e.message);}};
window.withdrawalStatus=async(id,status)=>{try{await api(`/admin/withdrawals/${id}/review`,{method:'POST',body:JSON.stringify({status})});toast('Withdrawal status updated.');await loadAdmin();}catch(e){toast(e.message);}};
window.markPaid=async id=>{const reference=prompt('Enter verified M-Pesa payout receipt/reference:');if(!reference)return;try{await api(`/admin/withdrawals/${id}/review`,{method:'POST',body:JSON.stringify({status:'paid',reference})});toast('Withdrawal marked paid.');await loadAdmin();}catch(e){toast(e.message);}};
window.toggleTask=async(id,active)=>{try{await api(`/admin/tasks/${id}`,{method:'PATCH',body:JSON.stringify({active})});await loadAdmin();}catch(e){toast(e.message);}};
window.toggleSurvey=async(id,active)=>{try{await api(`/admin/surveys/${id}`,{method:'PATCH',body:JSON.stringify({active})});await loadAdmin();}catch(e){toast(e.message);}};
$('refreshAdmin').onclick=()=>loadAdmin().catch(e=>toast(e.message));

(async()=>{const params=new URLSearchParams(location.search);if(params.get('ref'))$('referral').value=params.get('ref');if(token){try{await loadApp();}catch(e){toast(e.message);}}})();
