/* NexaEarn frontend. All financial decisions and payment confirmation happen on the server. */
'use strict';
const $ = id => document.getElementById(id);
const money = n => 'KSh ' + Number(n || 0).toLocaleString('en-KE');
let token = localStorage.getItem('nexaearn_access_token') || '';
let mode = 'login';
let authStep = 'credentials';
let pendingPhone = '';
let me = null;
let tasksCache = [];
let surveysCache = [];
const referralFromLink = (new URLSearchParams(location.search).get('ref') || '').trim().toUpperCase();

function toast(message) {
  const el = $('toast'); if (!el) return;
  el.textContent = message; el.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 4500);
}
function setMessage(id, message, ok = false) {
  const el = $(id); if (!el) return;
  el.textContent = message; el.style.color = ok ? '#5ee0a0' : '#ff9caf';
}
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function dateText(value) {
  if (!value) return '';
  const d = new Date(value); return Number.isNaN(d.getTime()) ? '' : d.toLocaleString('en-KE');
}
async function api(path, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch('/api' + path, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || data.message || `Request failed (${response.status})`);
  return data;
}
function persistSession(data) {
  token = data.access_token || data.session?.access_token || '';
  if (!token) throw new Error('Verification succeeded but no login session was returned. Please sign in.');
  localStorage.setItem('nexaearn_access_token', token);
  const refresh = data.refresh_token || data.session?.refresh_token;
  if (refresh) localStorage.setItem('nexaearn_refresh_token', refresh);
}
function authMode(next) {
  mode = next; authStep = 'credentials';
  const signup = mode === 'register';
  $('loginTab').classList.toggle('active', !signup);
  $('registerTab').classList.toggle('active', signup);
  $('nameField').classList.toggle('hidden', !signup);
  $('otpField').classList.add('hidden');
  $('resendOtp').classList.add('hidden');
  $('authTitle').textContent = signup ? 'Create your account' : 'Welcome back';
  $('authHint').textContent = signup ? 'Register with your phone number and verify it by SMS.' : 'Sign in with your phone number and password.';
  $('authSubmit').textContent = signup ? 'Create account' : 'Sign in';
  $('password').autocomplete = signup ? 'new-password' : 'current-password';
  $('password').classList.remove('hidden');
  $('phone').disabled = false; $('password').disabled = false; $('name').disabled = false;
  $('password').required = true;
  $('name').required = signup;
  $('phone').disabled = false; $('password').disabled = false; $('name').disabled = false;
  $('otp').required = false; $('otp').value = '';
  setMessage('authMessage', '');
}
function showOtpStep(phone) {
  authStep = 'otp'; pendingPhone = phone;
  $('nameField').classList.add('hidden');
  $('password').classList.add('hidden');
  $('otpField').classList.remove('hidden');
  $('resendOtp').classList.remove('hidden');
  $('phone').disabled = true;
  $('password').disabled = true;
  $('name').disabled = true;
  $('otp').required = true;
  $('authTitle').textContent = 'Verify your phone';
  $('authHint').textContent = `Enter the SMS verification code sent to ${phone}.`;
  $('authSubmit').textContent = 'Verify & continue';
  $('otp').focus();
}
function restoreCredentialStep() {
  authStep = 'credentials';
  $('nameField').classList.toggle('hidden', mode !== 'register');
  $('password').classList.remove('hidden');
  $('otpField').classList.add('hidden');
  $('resendOtp').classList.add('hidden');
  $('phone').disabled = false; $('password').disabled = false; $('name').disabled = false;
  $('otp').required = false; $('otp').value = '';
  $('authTitle').textContent = mode === 'register' ? 'Create your account' : 'Welcome back';
  $('authHint').textContent = mode === 'register' ? 'Register with your phone number and verify it by SMS.' : 'Sign in with your phone number and password.';
  $('authSubmit').textContent = mode === 'register' ? 'Create account' : 'Sign in';
}
$('loginTab').addEventListener('click', () => authMode('login'));
$('registerTab').addEventListener('click', () => authMode('register'));
$('authForm').addEventListener('submit', async e => {
  e.preventDefault();
  const submit = $('authSubmit'); submit.disabled = true;
  setMessage('authMessage', 'Please wait…', true);
  try {
    if (authStep === 'otp') {
      const result = await api('/verify-otp', { method: 'POST', body: JSON.stringify({ phone: pendingPhone, token: $('otp').value.trim() }) });
      persistSession(result);
      setMessage('authMessage', 'Phone verified. Loading your account…', true);
      await loadApp();
      return;
    }
    const phone = $('phone').value.trim();
    const password = $('password').value;
    let result;
    if (mode === 'register') {
      result = await api('/register', { method: 'POST', body: JSON.stringify({
        name: $('name').value.trim(), phone, password, referral_code: referralFromLink || null
      }) });
      if (result.access_token) { persistSession(result); await loadApp(); return; }
      showOtpStep(result.phone || phone);
      setMessage('authMessage', result.message || 'We sent an SMS verification code to your phone.', true);
      return;
    }
    result = await api('/login', { method: 'POST', body: JSON.stringify({ phone, password }) });
    persistSession(result);
    await loadApp();
  } catch (err) {
    setMessage('authMessage', err.message);
  } finally { submit.disabled = false; }
});
$('resendOtp').addEventListener('click', async () => {
  $('resendOtp').disabled = true;
  try {
    const d = await api('/resend-otp', { method: 'POST', body: JSON.stringify({ phone: pendingPhone }) });
    setMessage('authMessage', d.message || 'A new verification code has been sent.', true);
  } catch (e) { setMessage('authMessage', e.message); }
  finally { $('resendOtp').disabled = false; }
});
$('logoutBtn').addEventListener('click', async () => {
  try { await api('/logout', { method: 'POST' }); } catch (_) {}
  token = ''; me = null;
  localStorage.removeItem('nexaearn_access_token');
  localStorage.removeItem('nexaearn_refresh_token');
  $('appView').classList.add('hidden'); $('authView').classList.remove('hidden');
  $('logoutBtn').classList.add('hidden'); $('headerName').textContent = '';
  authMode('login');
});
function greetingForKenya() {
  const parts = new Intl.DateTimeFormat('en-KE', { timeZone: 'Africa/Nairobi', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const hour = Number(parts.find(p => p.type === 'hour')?.value || 0);
  return hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
}
async function loadApp() {
  try {
    const data = await api('/me'); me = data; renderMe(data);
    $('authView').classList.add('hidden'); $('appView').classList.remove('hidden');
    $('logoutBtn').classList.remove('hidden');
    await showView('overview');
  } catch (err) {
    const msg = err.message.toLowerCase();
    if (msg.includes('session') || msg.includes('log in') || msg.includes('unauthorized')) {
      token = ''; localStorage.removeItem('nexaearn_access_token'); localStorage.removeItem('nexaearn_refresh_token');
      $('appView').classList.add('hidden'); $('authView').classList.remove('hidden'); $('logoutBtn').classList.add('hidden');
      setMessage('authMessage', 'Your session expired. Please sign in again.'); return;
    }
    throw err;
  }
}
function renderMe(data) {
  const u = data.user || {};
  $('greeting').textContent = greetingForKenya();
  $('memberName').textContent = u.name || 'Member';
  $('memberStatus').textContent = u.phone ? `Phone: ${u.phone}` : 'Your account overview';
  $('headerName').textContent = u.name || 'Member';
  $('adminNav').classList.toggle('hidden', u.role !== 'admin');
  $('statusPill').textContent = u.is_active ? 'Active member' : 'Pending activation';
  $('statusPill').classList.toggle('active', !!u.is_active);
  $('activationBox').classList.toggle('hidden', !!u.is_active || u.role === 'admin');
  $('walletBalance').textContent = money(data.balance);
  $('lifetimeBalance').textContent = money(data.lifetime_earnings ?? (Number(data.balance || 0) + Number(data.reserved || 0)));
  $('surveyBalance').textContent = money(data.survey_reward_balance);
  $('referralCode').textContent = u.referral_code || '—';
  $('inviteLink').value = u.referral_code ? `${location.origin}/?ref=${encodeURIComponent(u.referral_code)}` : '';
  $('withdrawPhone').value = u.phone || '';
  renderTransactions(data.transactions || []);
}
$('activateBtn').addEventListener('click', async () => {
  const btn = $('activateBtn'); btn.disabled = true;
  try { const d = await api('/registration/pay', { method: 'POST', body: JSON.stringify({}) }); toast(d.message || 'M-Pesa prompt sent. Complete payment on your phone.'); }
  catch (e) { toast(e.message); }
  finally { btn.disabled = false; }
});
$('copyLink').addEventListener('click', async () => {
  const value = $('inviteLink').value;
  if (!value) return toast('Your referral link is not available yet.');
  try { await navigator.clipboard.writeText(value); toast('Referral link copied.'); }
  catch (_) { $('inviteLink').select(); toast('Copy the selected referral link.'); }
});
$('memberNav').addEventListener('click', e => {
  const btn = e.target.closest('[data-view]'); if (btn) showView(btn.dataset.view);
});
async function showView(view) {
  document.querySelectorAll('.nav-tab').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.querySelectorAll('.view').forEach(v => v.classList.add('hidden'));
  const target = $(view + 'View'); if (!target) return;
  target.classList.remove('hidden');
  try {
    if (view === 'tasks') await loadTasks();
    if (view === 'surveys') await loadSurveys();
    if (view === 'referrals') await loadReferrals();
    if (view === 'history') await loadHistory();
    if (view === 'admin') await loadAdmin();
  } catch (e) { toast(e.message); }
}
function renderTransactions(items) {
  const html = items.length ? items.map(x => `<div class="record"><div class="record-main"><b>${esc(String(x.kind || 'transaction').replaceAll('_',' '))}</b><small>${esc(x.note || '')} · ${esc(dateText(x.created_at))}</small></div><b>${money(x.amount)}</b></div>`).join('') : '<div class="empty-state">No wallet transactions yet.</div>';
  $('recentTransactions').innerHTML = html;
}
async function loadTasks() {
  const d = await api('/tasks'); tasksCache = d.tasks || [];
  $('taskList').innerHTML = tasksCache.length ? tasksCache.map(t => `<article class="activity-card">
    <div class="card-meta"><span class="tag">${esc((t.category || 'task').replaceAll('_',' '))}</span><span class="tag">Reward ${money(t.reward)}</span><span class="tag">Unlock ${money(t.unlocking_fee)}</span></div>
    <h3>${esc(t.title)}</h3><p>${esc(t.description)}</p>
    ${t.instructions ? `<p><b>Instructions:</b> ${esc(t.instructions)}</p>` : ''}${t.requirements ? `<p><b>Requirements:</b> ${esc(t.requirements)}</p>` : ''}
    <div class="activity-actions">${t.unlocked ? `<textarea id="proof-${t.id}" placeholder="Paste your completion evidence here"></textarea><button class="btn btn-primary" onclick="submitTask('${t.id}')">Submit proof</button>` : `<button class="btn btn-primary" onclick="unlockTask('${t.id}')">Unlock for ${money(t.unlocking_fee)}</button>`}</div>
  </article>`).join('') : '<div class="panel empty-state">No active tasks are available right now.</div>';
}
window.unlockTask = async id => {
  try { const d = await api(`/tasks/${id}/unlock`, { method: 'POST', body: JSON.stringify({}) }); toast(d.message || 'M-Pesa prompt sent. Complete payment on your phone.'); }
  catch (e) { toast(e.message); }
};
window.submitTask = async id => {
  try { const proof = $('proof-' + id).value; const d = await api(`/tasks/${id}/submit`, { method: 'POST', body: JSON.stringify({ proof }) }); toast(d.message); await loadTasks(); }
  catch (e) { toast(e.message); }
};
async function loadSurveys() {
  const d = await api('/surveys'); surveysCache = d.surveys || [];
  $('surveyList').innerHTML = surveysCache.length ? surveysCache.map(s => `<article class="activity-card">
    <div class="card-meta"><span class="tag">${esc(s.category === 'health' ? 'Health' : 'Social Sciences')}</span><span class="tag">Reward KSh 10</span><span class="tag">Unlock KSh 400</span></div>
    <h3>${esc(s.title)}</h3><p>${esc(s.description)}</p>
    ${s.unlocked ? `<div class="activity-actions">${(s.questions || []).map((q,i) => `<label class="field"><b>${i+1}. ${esc(q)}</b><input id="answer-${s.id}-${i}" placeholder="Your answer" required></label>`).join('')}<button class="btn btn-primary" onclick="submitSurvey('${s.id}',${(s.questions || []).length})">Submit survey</button></div>` : `<button class="btn btn-primary" onclick="unlockSurvey('${s.id}')">Unlock survey — KSh 400</button>`}
  </article>`).join('') : '<div class="panel empty-state">No active surveys are available right now.</div>';
}
window.unlockSurvey = async id => {
  try { const d = await api(`/surveys/${id}/unlock`, { method: 'POST', body: JSON.stringify({}) }); toast(d.message || 'M-Pesa prompt sent.'); }
  catch (e) { toast(e.message); }
};
window.submitSurvey = async (id, count) => {
  try {
    const answers = Array.from({ length: count }, (_, i) => $('answer-' + id + '-' + i).value);
    if (answers.some(a => !a.trim())) throw new Error('Please answer every question.');
    const d = await api(`/surveys/${id}/submit`, { method: 'POST', body: JSON.stringify({ answers }) });
    toast(d.message); await loadSurveys();
  } catch (e) { toast(e.message); }
};
async function loadReferrals() {
  const d = await api('/referrals'); const referrals = d.referrals || [];
  $('referralCount').textContent = referrals.length;
  $('referralList').innerHTML = referrals.length ? referrals.map(r => `<div class="record"><div class="record-main"><b>${esc(r.name || 'Member')}</b><small>Joined ${esc(new Date(r.created_at).toLocaleDateString('en-KE'))}</small></div><span class="status ${r.is_active ? 'approved' : ''}">${r.is_active ? 'Active' : 'Not activated'}</span></div>`).join('') : '<div class="empty-state">No direct referrals yet. Share your referral link to invite members.</div>';
}
$('withdrawForm').addEventListener('submit', async e => {
  e.preventDefault(); setMessage('withdrawMessage', 'Submitting…', true);
  try {
    const d = await api('/withdraw', { method: 'POST', body: JSON.stringify({ amount: Number($('withdrawAmount').value), phone: $('withdrawPhone').value }) });
    setMessage('withdrawMessage', d.message, true); $('withdrawForm').reset();
    if (me?.user?.phone) $('withdrawPhone').value = me.user.phone;
    const fresh = await api('/me'); me = fresh; renderMe(fresh);
  } catch (err) { setMessage('withdrawMessage', err.message); }
});
async function loadHistory() {
  const d = await api('/my/submissions');
  const list = [...(d.tasks || []).map(x => ({ ...x, type: 'Task' })), ...(d.surveys || []).map(x => ({ ...x, type: 'Survey' }))].sort((a,b) => new Date(b.created_at) - new Date(a.created_at));
  $('submissionHistory').innerHTML = list.length ? list.map(x => `<div class="record"><div class="record-main"><b>${x.type} submission</b><small>${esc(dateText(x.created_at))}</small></div><span class="status ${esc(x.status)}">${esc(x.status)}</span></div>`).join('') : '<div class="empty-state">No submissions yet.</div>';
  const tx = me?.transactions || [];
  $('transactionHistory').innerHTML = tx.length ? tx.map(x => `<div class="record"><div class="record-main"><b>${esc(String(x.kind || '').replaceAll('_',' '))}</b><small>${esc(x.note || '')} · ${esc(dateText(x.created_at))}</small></div><b>${money(x.amount)}</b></div>`).join('') : '<div class="empty-state">No transactions yet.</div>';
}
$('taskForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const d = await api('/admin/tasks', { method: 'POST', body: JSON.stringify({ title: $('taskTitle').value, description: $('taskDescription').value, category: $('taskCategory').value, reward: Number($('taskReward').value), instructions: $('taskInstructions').value, requirements: $('taskRequirements').value, unlocking_fee: 400 }) });
    toast(d.message); e.target.reset(); await loadAdmin();
  } catch (err) { toast(err.message); }
});
$('surveyForm').addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const questions = $('surveyQuestions').value.split('\n').map(x => x.trim()).filter(Boolean);
    const d = await api('/admin/surveys', { method: 'POST', body: JSON.stringify({ title: $('surveyTitle').value, description: $('surveyDescription').value, category: $('surveyCategory').value, questions }) });
    toast(d.message); e.target.reset(); await loadAdmin();
  } catch (err) { toast(err.message); }
});
async function loadAdmin() {
  const d = await api('/admin/overview');
  $('adminMembers').textContent = d.users ?? 0;
  $('adminPending').textContent = d.pendingSubmissions ?? 0;
  $('adminWithdrawals').textContent = d.pendingWithdrawals ?? 0;
  $('adminTaskSubmissions').innerHTML = (d.submissions || []).length ? d.submissions.map(s => `<div class="record"><div class="record-main"><b>Task submission</b><small>User ${esc(s.user_id)} · Task ${esc(s.task_id)}<br>${esc(s.proof)}</small></div><div class="record-actions"><button class="btn btn-primary" onclick="reviewTask('${s.id}','approved')">Approve</button><button class="btn btn-ghost" onclick="reviewTask('${s.id}','rejected')">Reject</button></div></div>`).join('') : '<div class="empty-state">No pending task submissions.</div>';
  $('adminSurveySubmissions').innerHTML = (d.surveySubmissions || []).length ? d.surveySubmissions.map(s => `<div class="record"><div class="record-main"><b>Survey submission</b><small>User ${esc(s.user_id)} · Survey ${esc(s.survey_id)}<br>${esc(JSON.stringify(s.answers))}</small></div><div class="record-actions"><button class="btn btn-primary" onclick="reviewSurvey('${s.id}','approved')">Approve KSh 10</button><button class="btn btn-ghost" onclick="reviewSurvey('${s.id}','rejected')">Reject</button></div></div>`).join('') : '<div class="empty-state">No pending survey submissions.</div>';
  $('adminWithdrawalList').innerHTML = (d.withdrawals || []).length ? d.withdrawals.map(w => `<div class="record"><div class="record-main"><b>${money(w.amount)} withdrawal</b><small>User ${esc(w.user_id)} · ${esc(w.phone)} · Fee ${money(w.fee)} · ${esc(w.status)}</small></div><div class="record-actions"><button class="btn btn-secondary" onclick="withdrawalStatus('${w.id}','processing')">Processing</button><button class="btn btn-primary" onclick="markPaid('${w.id}')">Mark paid</button><button class="btn btn-ghost" onclick="withdrawalStatus('${w.id}','rejected')">Reject</button></div></div>`).join('') : '<div class="empty-state">No pending withdrawals.</div>';
  $('adminPayments').innerHTML = (d.payments || []).slice(0,20).map(p => `<div class="record"><div class="record-main"><b>${esc(p.purpose)} · ${money(p.amount)}</b><small>${esc(p.phone)} · ${esc(p.status)} · ${p.mpesa_receipt ? esc(p.mpesa_receipt) : 'Awaiting receipt'}</small></div><span class="status ${esc(p.status)}">${esc(p.status)}</span></div>`).join('') || '<div class="empty-state">No payments recorded.</div>';
  const [tasks, surveys] = await Promise.all([api('/admin/tasks'), api('/admin/surveys')]);
  $('adminTaskList').innerHTML = (tasks.tasks || []).map(t => `<div class="record"><div class="record-main"><b>${esc(t.title)}</b><small>${esc(t.category)} · ${money(t.reward)} · Unlock KSh 400</small></div><button class="btn ${t.active ? 'btn-ghost' : 'btn-primary'}" onclick="toggleTask('${t.id}',${!t.active})">${t.active ? 'Deactivate' : 'Activate'}</button></div>`).join('') || '<div class="empty-state">No tasks created.</div>';
  $('adminSurveyList').innerHTML = (surveys.surveys || []).map(s => `<div class="record"><div class="record-main"><b>${esc(s.title)}</b><small>${esc(s.category)} · ${(s.questions || []).length} questions · KSh 400 unlock</small></div><button class="btn ${s.active ? 'btn-ghost' : 'btn-primary'}" onclick="toggleSurvey('${s.id}',${!s.active})">${s.active ? 'Deactivate' : 'Activate'}</button></div>`).join('') || '<div class="empty-state">No surveys created.</div>';
}
window.reviewTask = async (id, status) => { try { await api(`/admin/submissions/${id}/review`, { method: 'POST', body: JSON.stringify({ status }) }); toast('Task submission ' + status + '.'); await loadAdmin(); } catch (e) { toast(e.message); } };
window.reviewSurvey = async (id, status) => { try { await api(`/admin/surveys/submissions/${id}/review`, { method: 'POST', body: JSON.stringify({ status }) }); toast(status === 'approved' ? 'Survey approved. KSh 10 credited to the non-withdrawable survey balance.' : 'Survey rejected.'); await loadAdmin(); } catch (e) { toast(e.message); } };
window.withdrawalStatus = async (id, status) => { try { await api(`/admin/withdrawals/${id}/review`, { method: 'POST', body: JSON.stringify({ status }) }); toast('Withdrawal status updated.'); await loadAdmin(); } catch (e) { toast(e.message); } };
window.markPaid = async id => {
  const reference = prompt('Enter the verified M-Pesa payout receipt/reference:'); if (!reference) return;
  try { await api(`/admin/withdrawals/${id}/review`, { method: 'POST', body: JSON.stringify({ status: 'paid', reference }) }); toast('Withdrawal marked paid.'); await loadAdmin(); }
  catch (e) { toast(e.message); }
};
window.toggleTask = async (id, active) => { try { await api(`/admin/tasks/${id}`, { method: 'PATCH', body: JSON.stringify({ active }) }); await loadAdmin(); } catch (e) { toast(e.message); } };
window.toggleSurvey = async (id, active) => { try { await api(`/admin/surveys/${id}`, { method: 'PATCH', body: JSON.stringify({ active }) }); await loadAdmin(); } catch (e) { toast(e.message); } };
$('refreshAdmin').addEventListener('click', () => loadAdmin().catch(e => toast(e.message)));

(async () => {
  authMode('login');
  if (token) { try { await loadApp(); } catch (e) { toast(e.message); } }
  if (referralFromLink) { authMode('register'); setMessage('authMessage', 'You opened a referral invitation. Create your account to join.', true); }
})();
