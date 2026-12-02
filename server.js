require('dotenv').config();
const express = require('express');
const helmet = require('helmet');
const crypto = require('crypto');
const path = require('path');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false }));
const publicDir = path.join(__dirname, 'public');

// Serve the homepage explicitly. Keep static assets (CSS, JS, images) available.
app.get('/', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'), (err) => {
    if (err) {
      console.error('Could not serve public/index.html:', err.message);
      if (!res.headersSent) {
        res.status(404).send('NexaEarn homepage not found. Check that index.html exists inside the public folder.');
      }
    }
  });
});

app.use(express.static(publicDir, { index: false }));

const requiredEnv = ['SUPABASE_URL', 'SUPABASE_SECRET_KEY'];
for (const key of requiredEnv) if (!process.env[key]) console.warn(`Missing ${key}; API calls will fail until configured.`);
const supabase = createClient(process.env.SUPABASE_URL || 'http://127.0.0.1:54321', process.env.SUPABASE_SECRET_KEY || 'missing-secret', {
  auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false }
});
const clean = v => String(v ?? '').trim();
const isUuid = v => /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(v));
const phoneKE = value => {
  let p = clean(value).replace(/[\s-]/g, '');
  if (p.startsWith('+')) p = p.slice(1);
  if (p.startsWith('0')) p = '254' + p.slice(1);
  if (p.startsWith('7') || p.startsWith('1')) p = '254' + p;
  return /^254[17]\d{8}$/.test(p) ? p : null;
};
const fail = (res, status, error) => res.status(status).json({ error });

// Every protected request is authenticated against Supabase Auth. Never trust a user id sent by the browser.
async function auth(req, res, next) {
  try {
    const header = req.headers.authorization || '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    if (!token) return fail(res, 401, 'Please log in.');
    const { data, error } = await supabase.auth.getUser(token);
    if (error || !data.user) return fail(res, 401, 'Your session has expired. Please log in again.');
    req.authUser = data.user;
    const { data: profile, error: profileError } = await supabase.from('users').select('id,name,phone,referral_code,referred_by,role,is_active,created_at').eq('id', data.user.id).maybeSingle();
    if (profileError) throw profileError;
    if (!profile) return fail(res, 403, 'Your member profile is not ready. Contact support.');
    req.profile = profile;
    next();
  } catch (e) { next(e); }
}
function admin(req, res, next) {
  if (req.profile?.role !== 'admin') return fail(res, 403, 'Administrator access required.');
  next();
}
function activeMember(req, res, next) {
  if (!req.profile?.is_active && req.profile?.role !== 'admin') return fail(res, 403, 'Complete your KSh 100 registration payment before accessing earning activities.');
  next();
}

async function db(query) {
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

// ---------- Phone/password authentication with Supabase SMS OTP ----------
function e164(phone) { return '+' + phone; }
async function resolveReferrer(referralCode) {
  const code = clean(referralCode).toUpperCase();
  if (!code) return null;
  const referrer = await db(supabase.from('users').select('id').eq('referral_code', code).maybeSingle());
  if (!referrer) throw Object.assign(new Error('This invitation link is invalid or expired.'), { status: 400 });
  return referrer.id;
}
async function ensureMemberProfile(authUser) {
  const existing = await db(supabase.from('users').select('id,name,phone,referral_code,role,is_active,created_at').eq('id', authUser.id).maybeSingle());
  if (existing) return existing;
  const phone = phoneKE(authUser.phone || authUser.user_metadata?.phone);
  if (!phone) throw new Error('Verified account is missing a valid Kenyan phone number. Contact support.');
  const meta = authUser.user_metadata || {};
  let referredBy = null;
  const candidateReferrer = meta.referrer_id;
  if (candidateReferrer && isUuid(candidateReferrer) && candidateReferrer !== authUser.id) {
    const found = await db(supabase.from('users').select('id').eq('id', candidateReferrer).maybeSingle());
    referredBy = found?.id || null;
  }
  // Keep the legacy email column populated without collecting or displaying an email address.
  const internalEmail = `${phone}@phone.nexaearn.invalid`;
  let profile = null;
  for (let attempt = 0; attempt < 5; attempt++) {
    const referralCode = crypto.randomBytes(5).toString('hex').toUpperCase();
    const { data, error } = await supabase.from('users').insert({
      id: authUser.id, name: clean(meta.name) || 'Member', email: internalEmail, phone,
      referral_code: referralCode, referred_by: referredBy, role: 'member', is_active: false, password_hash: null
    }).select('id,name,phone,referral_code,role,is_active,created_at').single();
    if (!error) { profile = data; break; }
    if (error.code !== '23505' || attempt === 4) throw error;
  }
  return profile;
}
app.post('/api/register', async (req, res, next) => {
  try {
    const name = clean(req.body.name);
    const phone = phoneKE(req.body.phone);
    const password = String(req.body.password || '');
    if (name.length < 2 || name.length > 100 || !phone || password.length < 10 || password.length > 128)
      return fail(res, 400, 'Enter your full name, valid Kenyan phone number and a password of at least 10 characters.');
    const referredBy = await resolveReferrer(req.body.referral_code);
    const { data, error } = await supabase.auth.signUp({
      phone: e164(phone), password,
      options: { data: { name, referrer_id: referredBy } }
    });
    if (error) return fail(res, 400, error.message);
    if (!data.user) return fail(res, 400, 'Registration could not be started. Please try again.');
    if (data.session) {
      // Some Supabase configurations auto-confirm phone numbers. Ensure the profile exists in that case.
      await ensureMemberProfile(data.user);
      return res.status(201).json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token, phone, message: 'Account created and phone verified.' });
    }
    return res.status(202).json({ otp_required: true, phone, message: `A verification code has been sent by SMS to ${phone}. Enter it to finish creating your account.` });
  } catch (e) { next(e); }
});
app.post('/api/verify-otp', async (req, res, next) => {
  try {
    const phone = phoneKE(req.body.phone);
    const otp = clean(req.body.token).replace(/\s/g, '');
    if (!phone || !/^\d{4,8}$/.test(otp)) return fail(res, 400, 'Enter your Kenyan phone number and the SMS verification code.');
    const { data, error } = await supabase.auth.verifyOtp({ phone: e164(phone), token: otp, type: 'sms' });
    if (error || !data.session || !data.user) return fail(res, 400, error?.message || 'The verification code is invalid or expired.');
    const profile = await ensureMemberProfile(data.user);
    return res.json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token, user: profile, message: 'Phone verified successfully.' });
  } catch (e) { next(e); }
});
app.post('/api/resend-otp', async (req, res, next) => {
  try {
    const phone = phoneKE(req.body.phone);
    if (!phone) return fail(res, 400, 'Enter a valid Kenyan phone number.');
    const { error } = await supabase.auth.resend({ type: 'sms', phone: e164(phone) });
    if (error) return fail(res, 400, error.message);
    res.json({ ok: true, message: `A new verification code has been sent to ${phone}.` });
  } catch (e) { next(e); }
});
app.post('/api/login', async (req, res, next) => {
  try {
    const phone = phoneKE(req.body.phone);
    const password = String(req.body.password || '');
    if (!phone || !password) return fail(res, 400, 'Enter your phone number and password.');
    const { data, error } = await supabase.auth.signInWithPassword({ phone: e164(phone), password });
    if (error || !data.session || !data.user) return fail(res, 401, error?.message || 'Unable to sign in. Verify your phone number first.');
    const profile = await ensureMemberProfile(data.user);
    res.json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token, user: profile });
  } catch (e) { next(e); }
});
app.post('/api/logout', auth, async (req, res, next) => {
  try { // JWT-based client sessions are invalidated in the browser; server never stores passwords or sessions.
    res.json({ ok: true, message: 'Signed out. Clear the stored access and refresh tokens in the browser.' });
  } catch (e) { next(e); }
});
app.get('/api/me', auth, async (req, res, next) => {
  try {
    const [ledger, withdrawals, transactions, surveyWallet] = await Promise.all([
      db(supabase.from('ledger').select('amount').eq('user_id', req.profile.id)),
      db(supabase.from('withdrawals').select('amount,fee,status').eq('user_id', req.profile.id).in('status', ['pending','processing','paid'])),
      db(supabase.from('ledger').select('id,amount,kind,note,created_at').eq('user_id', req.profile.id).order('created_at', { ascending: false }).limit(15)),
      db(supabase.from('survey_wallets').select('balance').eq('user_id', req.profile.id).maybeSingle())
    ]);
    const lifetime = ledger.reduce((n, x) => n + Number(x.amount), 0);
    const reserved = withdrawals.reduce((n, x) => n + Number(x.amount), 0);
    const balance = Math.max(0, lifetime - reserved);
    res.json({ user: req.profile, balance, reserved, pending: reserved, lifetime_earnings: lifetime, survey_reward_balance: surveyWallet?.balance || 0, transactions });
  } catch (e) { next(e); }
});

app.get('/api/referrals', auth, async (req, res, next) => {
  try {
    const referrals = await db(supabase.from('users').select('id,name,is_active,created_at').eq('referred_by', req.profile.id).order('created_at', { ascending: false }));
    res.json({ referrals });
  } catch (e) { next(e); }
});
app.get('/api/my/submissions', auth, async (req, res, next) => {
  try {
    const [tasks, surveys] = await Promise.all([
      db(supabase.from('submissions').select('id,task_id,proof,status,created_at').eq('user_id', req.profile.id).order('created_at', { ascending: false }).limit(100)),
      db(supabase.from('survey_submissions').select('id,survey_id,status,created_at').eq('user_id', req.profile.id).order('created_at', { ascending: false }).limit(100))
    ]);
    res.json({ tasks, surveys });
  } catch (e) { next(e); }
});

// ---------- Tasks ----------
app.get('/api/tasks', auth, activeMember, async (req, res, next) => {
  try {
    const tasks = await db(supabase.from('tasks').select('id,title,description,reward,active,category,unlocking_fee,instructions,requirements,max_submissions,created_at').eq('active', true).order('created_at', { ascending: false }));
    const unlocks = await db(supabase.from('task_unlocks').select('task_id').eq('user_id', req.profile.id));
    const unlocked = new Set(unlocks.map(x => x.task_id));
    res.json({ tasks: tasks.map(t => ({ ...t, unlocking_fee: 400, unlocked: unlocked.has(t.id) })) });
  } catch (e) { next(e); }
});
app.post('/api/tasks/:id/unlock', auth, activeMember, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, 'Invalid task.');
    const task = await db(supabase.from('tasks').select('id,title,unlocking_fee,active').eq('id', req.params.id).eq('active', true).single());
    const existing = await db(supabase.from('task_unlocks').select('id').eq('user_id', req.profile.id).eq('task_id', task.id).maybeSingle());
    if (existing) return res.json({ unlocked: true, message: 'This task is already unlocked.' });
    const pending = await db(supabase.from('mpesa_payments').select('id').eq('user_id', req.profile.id).eq('purpose', 'task_unlock').eq('target_id', task.id).in('status', ['initiating','pending']).maybeSingle());
    if (pending) return fail(res, 409, 'A task unlock payment is already awaiting confirmation. Check your M-Pesa messages.');
    return await startStkPayment(req, res, next, { purpose: 'task_unlock', targetId: task.id, amount: 400 });
  } catch (e) { next(e); }
});
app.post('/api/tasks/:id/submit', auth, activeMember, async (req, res, next) => {
  try {
    const proof = clean(req.body.proof);
    if (!isUuid(req.params.id) || proof.length < 5 || proof.length > 5000) return fail(res, 400, 'Provide valid task completion evidence.');
    const unlocked = await db(supabase.from('task_unlocks').select('id').eq('user_id', req.profile.id).eq('task_id', req.params.id).maybeSingle());
    if (!unlocked) return fail(res, 403, 'Pay the task unlocking fee and wait for M-Pesa confirmation before submitting.');
    const task = await db(supabase.from('tasks').select('id,active').eq('id', req.params.id).single());
    if (!task.active) return fail(res, 404, 'This task is no longer active.');
    const existing = await db(supabase.from('submissions').select('id').eq('user_id', req.profile.id).eq('task_id', task.id).in('status', ['pending','approved']).maybeSingle());
    if (existing) return fail(res, 409, 'You have already submitted this task.');
    const submission = await db(supabase.from('submissions').insert({ user_id: req.profile.id, task_id: task.id, proof, status: 'pending' }).select().single());
    res.status(201).json({ submission, message: 'Submission received. Rewards are credited only after administrator verification.' });
  } catch (e) { next(e); }
});

// ---------- Surveys ----------
app.get('/api/surveys', auth, activeMember, async (req, res, next) => {
  try {
    const surveys = await db(supabase.from('surveys').select('id,title,category,description,questions,reward,unlocking_fee,active,created_at').eq('active', true).order('created_at', { ascending: false }));
    const unlocks = await db(supabase.from('survey_unlocks').select('survey_id').eq('user_id', req.profile.id));
    const unlocked = new Set(unlocks.map(x => x.survey_id));
    res.json({ surveys: surveys.map(s => ({ ...s, unlocked: unlocked.has(s.id) })) });
  } catch (e) { next(e); }
});
app.post('/api/surveys/:id/unlock', auth, activeMember, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, 'Invalid survey.');
    const survey = await db(supabase.from('surveys').select('id,unlocking_fee,active').eq('id', req.params.id).eq('active', true).single());
    const existing = await db(supabase.from('survey_unlocks').select('id').eq('user_id', req.profile.id).eq('survey_id', survey.id).maybeSingle());
    if (existing) return res.json({ unlocked: true, message: 'This survey is already unlocked.' });
    const pending = await db(supabase.from('mpesa_payments').select('id').eq('user_id', req.profile.id).eq('purpose', 'survey_unlock').eq('target_id', survey.id).in('status', ['initiating','pending']).maybeSingle());
    if (pending) return fail(res, 409, 'A survey unlock payment is already awaiting confirmation. Check your M-Pesa messages.');
    return await startStkPayment(req, res, next, { purpose: 'survey_unlock', targetId: survey.id, amount: Number(survey.unlocking_fee || 400) });
  } catch (e) { next(e); }
});
app.post('/api/surveys/:id/submit', auth, activeMember, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id) || !Array.isArray(req.body.answers)) return fail(res, 400, 'Submit survey answers in the required format.');
    const unlocked = await db(supabase.from('survey_unlocks').select('id').eq('user_id', req.profile.id).eq('survey_id', req.params.id).maybeSingle());
    if (!unlocked) return fail(res, 403, 'Unlock this survey and wait for M-Pesa confirmation first.');
    const survey = await db(supabase.from('surveys').select('id,questions,active').eq('id', req.params.id).eq('active', true).single());
    if (!Array.isArray(survey.questions) || req.body.answers.length !== survey.questions.length) return fail(res, 400, 'Please answer every survey question.');
    const answers = req.body.answers.map((a, i) => ({ question_index: i, answer: clean(a).slice(0, 2000) }));
    const submission = await db(supabase.from('survey_submissions').insert({ user_id: req.profile.id, survey_id: survey.id, answers, status: 'pending' }).select().single());
    res.status(201).json({ submission, message: 'Survey submitted. KSh 10 will be added to your non-withdrawable survey reward balance only after verification.' });
  } catch (e) { if (e.code === '23505') return fail(res, 409, 'You have already submitted this survey.'); next(e); }
});

// ---------- M-Pesa Daraja STK Push ----------
function darajaBase() { return process.env.MPESA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke'; }
function darajaTimestamp() {
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date());
  const value = Object.fromEntries(parts.filter(x => x.type !== 'literal').map(x => [x.type, x.value]));
  return `${value.year}${value.month}${value.day}${value.hour}${value.minute}${value.second}`;
}
async function darajaToken() {
  const key = process.env.MPESA_CONSUMER_KEY, secret = process.env.MPESA_CONSUMER_SECRET;
  if (!key || !secret) throw new Error('M-Pesa Daraja credentials are not configured.');
  const auth = Buffer.from(`${key}:${secret}`).toString('base64');
  const r = await fetch(`${darajaBase()}/oauth/v1/generate?grant_type=client_credentials`, { headers: { Authorization: `Basic ${auth}` } });
  const d = await r.json(); if (!r.ok || !d.access_token) throw new Error('Could not authenticate with Safaricom Daraja.');
  return d.access_token;
}
async function startStkPayment(req, res, next, { purpose, targetId, amount }) {
  try {
    if (!Number.isInteger(amount) || amount < 1) return fail(res, 400, 'Invalid payment amount.');
    const phone = phoneKE(req.body.phone || req.profile.phone);
    if (!phone) return fail(res, 400, 'Enter a valid Kenyan M-Pesa number.');
    if (!process.env.MPESA_SHORTCODE || !process.env.MPESA_PASSKEY || !process.env.MPESA_CALLBACK_URL) return fail(res, 503, 'M-Pesa is not fully configured yet. No payment was initiated.');
    const payment = await db(supabase.from('mpesa_payments').insert({ user_id: req.profile.id, purpose, target_id: targetId || null, amount, phone, status: 'initiating' }).select().single());
    const token = await darajaToken();
    const timestamp = darajaTimestamp();
    const password = Buffer.from(`${process.env.MPESA_SHORTCODE}${process.env.MPESA_PASSKEY}${timestamp}`).toString('base64');
    const payload = { BusinessShortCode: process.env.MPESA_SHORTCODE, Password: password, Timestamp: timestamp,
      TransactionType: process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline', Amount: amount,
      PartyA: phone, PartyB: process.env.MPESA_SHORTCODE, PhoneNumber: phone,
      CallBackURL: process.env.MPESA_CALLBACK_URL, AccountReference: 'NEXAEARN',
      TransactionDesc: purpose === 'registration' ? 'NexaEarn registration' : purpose === 'task_unlock' ? 'NexaEarn task unlock' : 'NexaEarn survey unlock' };
    const r = await fetch(`${darajaBase()}/mpesa/stkpush/v1/processrequest`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const d = await r.json();
    if (!r.ok || !d.CheckoutRequestID) {
      await supabase.from('mpesa_payments').update({ status: 'failed', callback_data: d }).eq('id', payment.id);
      return fail(res, 502, d.errorMessage || d.ResponseDescription || 'Safaricom did not accept the STK Push request.');
    }
    await db(supabase.from('mpesa_payments').update({ status: 'pending', checkout_request_id: d.CheckoutRequestID, merchant_request_id: d.MerchantRequestID, request_data: d }).eq('id', payment.id));
    if (purpose === 'registration') await db(supabase.from('registration_payments').insert({ user_id: req.profile.id, amount: 100, provider: 'mpesa', checkout_request_id: d.CheckoutRequestID, merchant_request_id: d.MerchantRequestID, status: 'pending' }));
    res.status(202).json({ ok: true, payment_id: payment.id, checkout_request_id: d.CheckoutRequestID, message: 'STK Push sent. Enter your M-Pesa PIN on your phone. Access is granted only after payment confirmation.' });
  } catch (e) { next(e); }
}
app.post('/api/registration/pay', auth, async (req, res, next) => {
  try {
    if (req.profile.is_active) return res.json({ active: true, message: 'Your account is already active.' });
    const prior = await db(supabase.from('mpesa_payments').select('id,status').eq('user_id', req.profile.id).eq('purpose', 'registration').eq('status', 'pending').maybeSingle());
    if (prior) return fail(res, 409, 'A registration payment is already awaiting confirmation. Check your M-Pesa messages.');
    return startStkPayment(req, res, next, { purpose: 'registration', targetId: null, amount: 100 });
  } catch (e) { next(e); }
});

async function verifyDarajaCheckout(checkoutRequestId) {
  if (!process.env.MPESA_SHORTCODE || !process.env.MPESA_PASSKEY) throw new Error('M-Pesa query credentials are not configured.');
  const token = await darajaToken();
  const timestamp = darajaTimestamp();
  const password = Buffer.from(`${process.env.MPESA_SHORTCODE}${process.env.MPESA_PASSKEY}${timestamp}`).toString('base64');
  const r = await fetch(`${darajaBase()}/mpesa/stkpushquery/v1/query`, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ BusinessShortCode: process.env.MPESA_SHORTCODE, Password: password, Timestamp: timestamp, CheckoutRequestID: checkoutRequestId })
  });
  const d = await r.json();
  if (!r.ok || String(d.ResponseCode) !== '0' || !Number.isFinite(Number(d.ResultCode))) throw new Error('Safaricom STK query has not independently confirmed the payment result.');
  return d;
}

// Public Safaricom callback. A callback alone is not trusted: the server also queries Daraja before crediting.
app.post('/api/mpesa/callback', async (req, res) => {
  try {
    const callback = req.body?.Body?.stkCallback;
    if (!callback?.CheckoutRequestID) return res.json({ ResultCode: 0, ResultDesc: 'Callback received' });
    const resultCode = Number(callback.ResultCode);
    // Query Safaricom directly before finalizing either success or failure; unverified callbacks cannot credit balances.
    let darajaQuery;
    try { darajaQuery = await verifyDarajaCheckout(callback.CheckoutRequestID); }
    catch (verificationError) {
      console.warn('Daraja callback awaits independent query verification:', verificationError.message);
      return res.json({ ResultCode: 0, ResultDesc: 'Callback received; awaiting payment verification' });
    }
    const verifiedResultCode = Number(darajaQuery.ResultCode);
    const metadata = callback.CallbackMetadata?.Item || [];
    const item = key => metadata.find(x => x.Name === key)?.Value;
    const receipt = item('MpesaReceiptNumber') || null;
    const amount = Number(item('Amount') || 0);
    const phone = String(item('PhoneNumber') || '');
    const { error } = await supabase.rpc('nexaearn_finalize_mpesa', {
      p_checkout_request_id: callback.CheckoutRequestID,
      p_result_code: verifiedResultCode === 0 ? 0 : (Number.isFinite(verifiedResultCode) ? verifiedResultCode : resultCode),
      p_receipt: receipt,
      p_amount: amount,
      p_phone: phone,
      p_callback: { callback: req.body, daraja_query: darajaQuery }
    });
    if (error) console.error('M-Pesa callback finalization failed:', error.message);
    res.json({ ResultCode: 0, ResultDesc: 'Callback received' });
  } catch (e) { console.error('M-Pesa callback error:', e.message); res.json({ ResultCode: 0, ResultDesc: 'Callback received' }); }
});

// ---------- Withdrawals ----------
app.post('/api/withdraw', auth, activeMember, async (req, res, next) => {
  try {
    const amount = Number(req.body.amount), phone = phoneKE(req.body.phone || req.profile.phone);
    if (!Number.isInteger(amount) || amount < 200 || amount > 15000 || !phone) return fail(res, 400, 'Withdrawal must be KSh 200–15,000. Enter a valid M-Pesa number.');
    const { data, error } = await supabase.rpc('nexaearn_request_withdrawal', { p_user_id: req.profile.id, p_amount: amount, p_phone: phone });
    if (error) throw error;
    res.status(201).json({ ok: true, withdrawal: data, message: 'Withdrawal request submitted. It will be reviewed; no M-Pesa payout has been sent yet.' });
  } catch (e) { next(e); }
});

// ---------- Admin ----------
app.get('/api/admin/overview', auth, admin, async (req, res, next) => {
  try {
    const [users, subs, surveys, withdrawals, payments] = await Promise.all([
      db(supabase.from('users').select('id').eq('role', 'member')),
      db(supabase.from('submissions').select('id,user_id,task_id,proof,status,created_at').eq('status', 'pending').order('created_at', { ascending: false }).limit(100)),
      db(supabase.from('survey_submissions').select('id,user_id,survey_id,answers,status,created_at').eq('status', 'pending').order('created_at', { ascending: false }).limit(100)),
      db(supabase.from('withdrawals').select('*').in('status', ['pending','processing']).order('created_at', { ascending: false }).limit(100)),
      db(supabase.from('mpesa_payments').select('*').order('created_at', { ascending: false }).limit(100))
    ]);
    res.json({ users: users?.length ?? 0, pendingSubmissions: subs.length + surveys.length, pendingWithdrawals: withdrawals.length, submissions: subs, surveySubmissions: surveys, withdrawals, payments });
  } catch (e) { next(e); }
});
app.get('/api/admin/tasks', auth, admin, async (req, res, next) => {
  try { const tasks = await db(supabase.from('tasks').select('*').order('created_at', { ascending: false }).limit(200)); res.json({ tasks }); } catch (e) { next(e); }
});
app.get('/api/admin/surveys', auth, admin, async (req, res, next) => {
  try { const surveys = await db(supabase.from('surveys').select('*').order('created_at', { ascending: false }).limit(200)); res.json({ surveys }); } catch (e) { next(e); }
});
app.post('/api/admin/tasks', auth, admin, async (req, res, next) => {
  try {
    const { title, description, category, instructions, requirements } = req.body;
    const reward = Number(req.body.reward), unlocking_fee = Number(req.body.unlocking_fee ?? 400);
    const allowed = ['chat_earn','teach_swahili','ai_training','map_reviews','app_testing','website_testing','hotels_evaluation','apps_rating','walk_earn','paid_surveys'];
    if (clean(title).length < 3 || clean(description).length < 5 || !allowed.includes(category) || !Number.isInteger(reward) || reward < 0 || !Number.isInteger(unlocking_fee) || unlocking_fee !== 400)
      return fail(res, 400, 'Check task details, category, reward and KSh 400 unlocking fee.');
    const task = await db(supabase.from('tasks').insert({ title: clean(title), description: clean(description), category, reward, unlocking_fee, instructions: clean(instructions), requirements: clean(requirements), active: false }).select().single());
    res.status(201).json({ task, message: 'Task saved as inactive. Activate it after confirming the task is genuine and funded.' });
  } catch (e) { next(e); }
});
app.patch('/api/admin/tasks/:id', auth, admin, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, 'Invalid task id.');
    const patch = {};
    for (const key of ['title','description','category','instructions','requirements']) if (req.body[key] !== undefined) patch[key] = clean(req.body[key]);
    if (req.body.reward !== undefined) patch.reward = Number(req.body.reward);
    if (req.body.active !== undefined) patch.active = Boolean(req.body.active);
    const task = await db(supabase.from('tasks').update(patch).eq('id', req.params.id).select().single());
    res.json({ task });
  } catch (e) { next(e); }
});
app.post('/api/admin/surveys', auth, admin, async (req, res, next) => {
  try {
    const { title, description, category, questions } = req.body;
    if (!['health','social_sciences'].includes(category) || clean(title).length < 3 || clean(description).length < 5 || !Array.isArray(questions) || !questions.length || questions.length > 40 || questions.some(q => typeof q !== 'string' || !q.trim()))
      return fail(res, 400, 'Provide a title, description, Health or Social Sciences category and valid questions.');
    const survey = await db(supabase.from('surveys').insert({ title: clean(title), description: clean(description), category, questions, reward: 10, unlocking_fee: 400, active: false }).select().single());
    res.status(201).json({ survey, message: 'Survey saved as inactive. Review privacy and consent wording before activation.' });
  } catch (e) { next(e); }
});
app.patch('/api/admin/surveys/:id', auth, admin, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id)) return fail(res, 400, 'Invalid survey id.');
    const patch = {};
    for (const key of ['title','description']) if (req.body[key] !== undefined) patch[key] = clean(req.body[key]);
    if (req.body.active !== undefined) patch.active = Boolean(req.body.active);
    const survey = await db(supabase.from('surveys').update(patch).eq('id', req.params.id).select().single());
    res.json({ survey });
  } catch (e) { next(e); }
});
app.post('/api/admin/submissions/:id/review', auth, admin, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id) || !['approved','rejected'].includes(req.body.status)) return fail(res, 400, 'Invalid submission review.');
    const { data, error } = await supabase.rpc('nexaearn_review_task_submission', { p_submission_id: req.params.id, p_status: req.body.status });
    if (error) throw error;
    res.json({ ok: true, result: data });
  } catch (e) { next(e); }
});
app.post('/api/admin/surveys/submissions/:id/review', auth, admin, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id) || !['approved','rejected'].includes(req.body.status)) return fail(res, 400, 'Invalid survey review.');
    const { data, error } = await supabase.rpc('nexaearn_review_survey_submission', { p_submission_id: req.params.id, p_status: req.body.status });
    if (error) throw error;
    res.json({ ok: true, result: data });
  } catch (e) { next(e); }
});
app.post('/api/admin/withdrawals/:id/review', auth, admin, async (req, res, next) => {
  try {
    if (!isUuid(req.params.id) || !['processing','rejected','paid'].includes(req.body.status)) return fail(res, 400, 'Invalid withdrawal status.');
    const reference = clean(req.body.reference);
    if (req.body.status === 'paid' && reference.length < 3) return fail(res, 400, 'Enter the verified M-Pesa B2C receipt/reference before marking paid.');
    const w = await db(supabase.from('withdrawals').select('*').eq('id', req.params.id).single());
    if (!['pending','processing'].includes(w.status)) return fail(res, 409, 'Withdrawal is no longer open.');
    const updated = await db(supabase.from('withdrawals').update({ status: req.body.status, reference: reference || null }).eq('id', w.id).in('status', ['pending','processing']).select().single());
    res.json({ withdrawal: updated, message: 'Status updated. Verify any M-Pesa payout independently.' });
  } catch (e) { next(e); }
});

app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'NexaEarn API' }));
app.use('/api', (_req, res) => fail(res, 404, 'API route not found.'));
app.use((err, _req, res, _next) => {
  console.error(err?.message || err);
  const status = Number(err?.status) >= 400 && Number(err?.status) < 600 ? Number(err.status) : 500;
  const message = process.env.NODE_ENV === 'production' && status === 500 ? 'A server error occurred.' : (err?.message || 'Server error');
  res.status(status).json({ error: message });
});

const port = Number(process.env.PORT || 3000);
app.listen(port, () => console.log(`NexaEarn API listening on port ${port}`));
