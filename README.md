# NexaEarn — full-stack starter

NexaEarn is a Node.js/Express application with Supabase Auth and Postgres. The browser talks only to the Express API; the Supabase secret key and Daraja credentials remain on the server.

## Included
- Responsive member website: registration, login, member dashboard, tasks, surveys, referrals, wallet, submissions and history
- Admin dashboard: create/activate tasks and surveys, review submissions, review withdrawals and inspect payments
- Supabase Auth; protected routes validate bearer access tokens and load the member role from the database
- M-Pesa STK Push for KSh 100 registration and KSh 400 task/survey unlocks
- Verified payment finalization through a transaction-safe SQL RPC; callback retries are idempotent
- Registration commission: KSh 80 referrer / KSh 20 admin
- Task unlock: KSh 200 referrer / KSh 200 admin
- Survey unlock: KSh 200 referrer / KSh 200 admin; if there is no direct referrer, the full fee is recorded as admin revenue
- Survey completion: KSh 10 after admin approval, held in `survey_wallets` and not withdrawable
- Withdrawals KSh 200–15,000; only fee bands KSh 200–5,000 are seeded in this migration. Configure the remaining fee bands before allowing larger withdrawals.

## Database setup
1. Back up the Supabase database.
2. Open Supabase SQL Editor and inspect the existing `public.users`, `public.tasks`, `public.submissions`, `public.ledger`, `public.admin_revenue`, `public.registration_payments`, and `public.withdrawals` columns. This migration targets the existing NexaEarn table layout (`users.id`, `ledger.user_id`, etc.), not the older `members`-based draft schema.
3. Run `nexaearn_supabase_migration.sql`. Review errors and resolve any schema differences before deploying. The migration enables RLS on the new tables and intentionally creates no browser policies; the Express server uses its server-only Supabase secret.
4. Make sure `public.users.id` is the UUID from `auth.users.id` and `password_hash` is nullable. New signups create the Auth user first and then the matching profile.
5. Promote the real administrator from a trusted SQL session, e.g. `update public.users set role='admin', is_active=true where email='YOUR_ADMIN_EMAIL';`. Never expose the secret key in the browser.

## Run locally
1. Use Node.js 20 or newer.
2. Copy `.env.example` to `.env` and fill in the Supabase URL and server-only secret key.
3. Install and start:
   ```sh
   npm install
   npm start
   ```
4. Open `http://localhost:3000`.

## M-Pesa configuration
- Configure Daraja credentials and use the sandbox until Safaricom production credentials are approved.
- `MPESA_CALLBACK_URL` must be a public HTTPS URL reachable by Safaricom.
- A successful STK request is not proof of payment. The callback handler queries Daraja and calls the SQL finalization RPC. The RPC checks payment amount, phone, checkout ID and receipt presence, and locks the payment row so retries do not double-credit.
- Do not mark a payment complete manually. Do not place Daraja secrets or the Supabase secret key in `public/`.

## Important limitations before launch
- This source package has not been connected to your live Supabase project or Safaricom Daraja account. Live payment, auth email settings, production callback delivery, and hosting must be tested with your own credentials.
- The current withdrawal workflow is admin-reviewed/manual payout recording; it does not automatically send M-Pesa B2C payments.
- Configure KSh 5,001–15,000 withdrawal fee bands in `withdrawal_fee_rules` before enabling withdrawals above KSh 5,000.
- Admin-created tasks and surveys start inactive. Publish only legitimate, funded tasks and surveys with clear consent and privacy wording. Do not collect unnecessary sensitive health information.
- The dashboard displays only the last 15 wallet ledger entries. Survey reward balances are shown separately and cannot be withdrawn.
