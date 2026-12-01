-- NexaEarn Supabase migration (run in Supabase SQL Editor).
-- This migration preserves existing financial tables and rows. It adds only the columns/tables
-- and transactional RPCs required by the Supabase Auth + task/survey + M-Pesa backend.

begin;

-- Supabase Auth owns passwords. The legacy password_hash column is retained for compatibility,
-- but must not be populated or used for authentication.
alter table public.users alter column password_hash drop not null;

create unique index if not exists users_referral_code_uidx on public.users(referral_code);
create index if not exists users_referred_by_idx on public.users(referred_by);
create index if not exists ledger_user_created_idx on public.ledger(user_id, created_at desc);
create index if not exists submissions_status_created_idx on public.submissions(status, created_at desc);
create index if not exists withdrawals_user_status_idx on public.withdrawals(user_id, status);

-- Preserve existing task rows; add no demo tasks and do not activate anything automatically.
update public.tasks set unlocking_fee = 400 where unlocking_fee is null;

create table if not exists public.mpesa_payments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete restrict,
  purpose text not null check (purpose in ('registration','task_unlock','survey_unlock')),
  target_id uuid,
  amount integer not null check (amount > 0),
  phone text not null,
  status text not null default 'initiating' check (status in ('initiating','pending','completed','failed')),
  checkout_request_id text unique,
  merchant_request_id text,
  mpesa_receipt text unique,
  request_data jsonb,
  callback_data jsonb,
  created_at timestamptz not null default now(),
  verified_at timestamptz
);
create index if not exists mpesa_payments_user_created_idx on public.mpesa_payments(user_id, created_at desc);

create table if not exists public.task_unlocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete restrict,
  task_id uuid not null references public.tasks(id) on delete restrict,
  payment_id uuid not null unique references public.mpesa_payments(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique(user_id, task_id)
);

create table if not exists public.surveys (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  category text not null check (category in ('health','social_sciences')),
  description text not null,
  questions jsonb not null default '[]'::jsonb,
  reward integer not null default 10 check (reward = 10),
  unlocking_fee integer not null default 400 check (unlocking_fee = 400),
  active boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.survey_unlocks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete restrict,
  survey_id uuid not null references public.surveys(id) on delete restrict,
  payment_id uuid not null unique references public.mpesa_payments(id) on delete restrict,
  created_at timestamptz not null default now(),
  unique(user_id, survey_id)
);

create table if not exists public.survey_submissions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users(id) on delete restrict,
  survey_id uuid not null references public.surveys(id) on delete restrict,
  answers jsonb not null,
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  created_at timestamptz not null default now(),
  reviewed_at timestamptz,
  unique(user_id, survey_id)
);

create table if not exists public.survey_wallets (
  user_id uuid primary key references public.users(id) on delete restrict,
  balance integer not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

-- Withdrawal fee bands known from the project rules. Additional bands above KSh 5,000
-- must be configured before withdrawals in those ranges are enabled.
create table if not exists public.withdrawal_fee_rules (
  min_amount integer primary key,
  max_amount integer not null,
  fee integer not null check (fee >= 0),
  check (min_amount > 0 and max_amount >= min_amount)
);

-- All access to these new tables goes through the server using the service key.
-- RLS is enabled and no direct client policies are created.
alter table public.mpesa_payments enable row level security;
alter table public.task_unlocks enable row level security;
alter table public.surveys enable row level security;
alter table public.survey_unlocks enable row level security;
alter table public.survey_submissions enable row level security;
alter table public.survey_wallets enable row level security;
alter table public.withdrawal_fee_rules enable row level security;

insert into public.withdrawal_fee_rules(min_amount,max_amount,fee) values
  (200,500,30),(501,1000,50),(1001,5000,70)
on conflict (min_amount) do nothing;

-- Callback processing locks the payment row and marks it completed in the same transaction;
-- this makes retries idempotent without adding unique indexes that could conflict with legacy records.

-- Atomic M-Pesa callback finalization. The checkout ID, amount and phone must match the pending row.
create or replace function public.nexaearn_finalize_mpesa(
  p_checkout_request_id text,
  p_result_code integer,
  p_receipt text,
  p_amount integer,
  p_phone text,
  p_callback jsonb
) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_payment public.mpesa_payments%rowtype;
  v_referrer uuid;
  v_commission integer;
  v_unlock_id uuid;
begin
  select * into v_payment from public.mpesa_payments
   where checkout_request_id = p_checkout_request_id for update;
  if not found then return jsonb_build_object('ok',false,'reason','payment_not_found'); end if;
  if v_payment.status = 'completed' then return jsonb_build_object('ok',true,'already_processed',true); end if;
  if v_payment.status not in ('pending','initiating') then return jsonb_build_object('ok',false,'reason','payment_not_pending'); end if;

  if coalesce(p_result_code, -1) <> 0 then
    update public.mpesa_payments set status='failed', callback_data=p_callback where id=v_payment.id;
    if v_payment.purpose='registration' then
      update public.registration_payments set status='failed', callback_data=p_callback
       where checkout_request_id=p_checkout_request_id and status='pending';
    end if;
    return jsonb_build_object('ok',true,'paid',false);
  end if;

  if p_amount is null or p_amount <> v_payment.amount or coalesce(p_phone,'') <> regexp_replace(v_payment.phone,'[^0-9]','','g') or coalesce(p_receipt,'') = '' then
    update public.mpesa_payments set callback_data=p_callback where id=v_payment.id;
    return jsonb_build_object('ok',false,'reason','callback_details_mismatch');
  end if;

  update public.mpesa_payments set status='completed', mpesa_receipt=p_receipt,
    callback_data=p_callback, verified_at=now() where id=v_payment.id;
  select referred_by into v_referrer from public.users where id=v_payment.user_id;

  if v_payment.purpose='registration' then
    if v_payment.amount <> 100 then raise exception 'Registration amount mismatch'; end if;
    update public.users set is_active=true where id=v_payment.user_id;
    update public.registration_payments set status='completed', mpesa_receipt=p_receipt,
      callback_data=p_callback, verified_at=now()
     where checkout_request_id=p_checkout_request_id and status='pending';
    if v_referrer is not null then
      insert into public.ledger(user_id,amount,kind,reference_id,note)
       values(v_referrer,80,'referral_registration',v_payment.id,'80% referral commission for verified registration')
       on conflict do nothing;
      insert into public.admin_revenue(amount,kind,reference_id,note)
       values(20,'registration_fee',v_payment.id,'20% admin share of verified registration fee')
       on conflict do nothing;
    else
      insert into public.admin_revenue(amount,kind,reference_id,note)
       values(100,'registration_fee',v_payment.id,'Registration fee; no referring member')
       on conflict do nothing;
    end if;
  elsif v_payment.purpose='task_unlock' then
    if v_payment.amount <> 400 then raise exception 'Task unlocking amount mismatch'; end if;
    insert into public.task_unlocks(user_id,task_id,payment_id)
      values(v_payment.user_id,v_payment.target_id,v_payment.id)
      on conflict (user_id,task_id) do nothing returning id into v_unlock_id;
    if v_unlock_id is not null then
      if v_referrer is not null then
        insert into public.ledger(user_id,amount,kind,reference_id,note)
         values(v_referrer,200,'referral_task_unlock',v_payment.id,'50% referral share of task unlocking fee') on conflict do nothing;
        insert into public.admin_revenue(amount,kind,reference_id,note)
         values(200,'task_unlock_fee',v_payment.id,'50% admin share of task unlocking fee') on conflict do nothing;
      else
        insert into public.admin_revenue(amount,kind,reference_id,note)
         values(400,'task_unlock_fee',v_payment.id,'Task unlocking fee; no referring member') on conflict do nothing;
      end if;
    end if;
  elsif v_payment.purpose='survey_unlock' then
    if v_payment.amount <> 400 then raise exception 'Survey unlocking amount mismatch'; end if;
    insert into public.survey_unlocks(user_id,survey_id,payment_id)
      values(v_payment.user_id,v_payment.target_id,v_payment.id)
      on conflict (user_id,survey_id) do nothing returning id into v_unlock_id;
    -- Only the first successful unlock gets allocated commissions.
    -- Survey unlock fee: KSh 200 to the direct referrer and KSh 200 to admin.
    -- With no direct referrer, the full KSh 400 is admin revenue (same fallback as task unlocks).
    if v_unlock_id is not null then
      if v_referrer is not null then
        insert into public.ledger(user_id,amount,kind,reference_id,note)
         values(v_referrer,200,'referral_task_unlock',v_payment.id,'50% referral share of verified survey unlocking fee')
         on conflict do nothing;
        insert into public.admin_revenue(amount,kind,reference_id,note)
         values(200,'survey_unlock_fee',v_payment.id,'50% admin share of verified survey unlocking fee')
         on conflict do nothing;
      else
        insert into public.admin_revenue(amount,kind,reference_id,note)
         values(400,'survey_unlock_fee',v_payment.id,'Survey unlocking fee; no referring member')
         on conflict do nothing;
      end if;
    end if;
  end if;
  return jsonb_build_object('ok',true,'paid',true,'purpose',v_payment.purpose);
end;
$$;

-- Atomic task review and withdrawable reward credit.
create or replace function public.nexaearn_review_task_submission(p_submission_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_sub public.submissions%rowtype; v_reward integer;
begin
  if p_status not in ('approved','rejected') then raise exception 'Invalid status'; end if;
  select * into v_sub from public.submissions where id=p_submission_id for update;
  if not found or v_sub.status <> 'pending' then raise exception 'Pending task submission not found'; end if;
  select reward into v_reward from public.tasks where id=v_sub.task_id;
  update public.submissions set status=p_status where id=v_sub.id;
  if p_status='approved' then
    insert into public.ledger(user_id,amount,kind,reference_id,note)
     values(v_sub.user_id,v_reward,'task_reward',v_sub.id,'Approved task submission reward') on conflict do nothing;
  end if;
  return jsonb_build_object('ok',true,'status',p_status);
end; $$;

-- Survey completion rewards go to a separate non-withdrawable balance, never the main ledger.
create or replace function public.nexaearn_review_survey_submission(p_submission_id uuid, p_status text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_sub public.survey_submissions%rowtype;
begin
  if p_status not in ('approved','rejected') then raise exception 'Invalid status'; end if;
  select * into v_sub from public.survey_submissions where id=p_submission_id for update;
  if not found or v_sub.status <> 'pending' then raise exception 'Pending survey submission not found'; end if;
  update public.survey_submissions set status=p_status, reviewed_at=now() where id=v_sub.id;
  if p_status='approved' then
    insert into public.survey_wallets(user_id,balance) values(v_sub.user_id,10)
    on conflict(user_id) do update set balance=public.survey_wallets.balance+10, updated_at=now();
  end if;
  return jsonb_build_object('ok',true,'status',p_status,'survey_reward',case when p_status='approved' then 10 else 0 end,'withdrawable',false);
end; $$;

-- Reserve withdrawable funds atomically. Existing fee rules above KSh 5,000 must be added by admin.
create or replace function public.nexaearn_request_withdrawal(p_user_id uuid,p_amount integer,p_phone text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare v_fee integer; v_balance integer; v_reserved integer; v_withdrawal public.withdrawals%rowtype;
begin
  if p_amount < 200 or p_amount > 15000 then raise exception 'Withdrawal must be KSh 200 to KSh 15,000'; end if;
  select fee into v_fee from public.withdrawal_fee_rules where p_amount between min_amount and max_amount limit 1;
  if v_fee is null then raise exception 'Withdrawal fee for this amount has not yet been configured'; end if;
  select coalesce(sum(amount),0) into v_balance from public.ledger where user_id=p_user_id;
  select coalesce(sum(amount),0) into v_reserved from public.withdrawals where user_id=p_user_id and status in ('pending','processing','paid');
  if p_amount > v_balance-v_reserved then raise exception 'Insufficient available withdrawable balance'; end if;
  insert into public.withdrawals(user_id,amount,fee,payout_amount,phone,status)
   values(p_user_id,p_amount,v_fee,p_amount-v_fee,p_phone,'pending') returning * into v_withdrawal;
  return to_jsonb(v_withdrawal);
end; $$;

-- RPCs must not be callable by anonymous/authenticated clients; the server uses the service key.
revoke all on function public.nexaearn_finalize_mpesa(text,integer,text,integer,text,jsonb) from public, anon, authenticated;
revoke all on function public.nexaearn_review_task_submission(uuid,text) from public, anon, authenticated;
revoke all on function public.nexaearn_review_survey_submission(uuid,text) from public, anon, authenticated;
revoke all on function public.nexaearn_request_withdrawal(uuid,integer,text) from public, anon, authenticated;
grant execute on function public.nexaearn_finalize_mpesa(text,integer,text,integer,text,jsonb) to service_role;
grant execute on function public.nexaearn_review_task_submission(uuid,text) to service_role;
grant execute on function public.nexaearn_review_survey_submission(uuid,text) to service_role;
grant execute on function public.nexaearn_request_withdrawal(uuid,integer,text) to service_role;

commit;
