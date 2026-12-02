NEXAEARN REPLACEMENT FILES

Files:
- server.js                 -> project root
- public/index.html         -> public/index.html
- public/app.js             -> public/app.js
- public/styles.css         -> existing stylesheet, included unchanged for a complete frontend folder
- package.json              -> existing dependencies/scripts
- .env.example              -> required environment variable names

INSTALLATION
1. Back up the current project files and database before replacing anything.
2. Replace server.js in the project root.
3. Replace public/index.html and public/app.js. Keep public/styles.css (the included file is the existing v1.1 stylesheet).
4. Ensure Node.js 20+ and npm dependencies are installed with npm install.
5. Configure the server environment variables from .env.example. Keep SUPABASE_SECRET_KEY and Daraja credentials only on the server (Render environment variables), never in browser code.
6. In Supabase Authentication, enable Phone provider, enable phone confirmations, and configure a supported SMS provider/template. SMS OTP will not send until this is configured.
7. Configure Safaricom Daraja credentials and a publicly reachable HTTPS callback URL ending in /api/mpesa/callback. Test in sandbox first.
8. Confirm the existing Supabase tables and the NexaEarn v1.1 migration/RPCs are present before deployment. Do not rerun migrations blindly on production; back up first.
9. Deploy with npm start. Test registration, OTP verification, login, KSh 100 activation, callback verification, task/survey unlock, submission review, and withdrawal review in sandbox.

AUTHENTICATION
- Registration uses full name, Kenyan phone number and password.
- Supabase SMS OTP verifies the phone at registration.
- Login uses verified phone number and password.
- Referral attribution is automatic from a ?ref=CODE invitation URL; there is no manual referral-code field.
- A synthetic internal email value is written only to the legacy users.email database column if that column is required. No email is requested or displayed to members.

FINANCIAL SAFETY
- All commissions and rewards are processed server-side through existing database RPCs.
- M-Pesa callbacks are independently queried against Daraja before finalization.
- Survey rewards remain separate and non-withdrawable.
- Withdrawals are reserved against the withdrawable ledger and must be reviewed by an admin.
- KSh 200-5,000 withdrawal fee bands are configured in the existing migration. Amounts above KSh 5,000 remain unavailable until an admin configures the required fee bands.

IMPORTANT
These files are syntax-checked, but cannot be certified live-working without access to your deployed Supabase project, SMS provider, Safaricom Daraja credentials, and the actual production database schema. Verify in sandbox before taking real payments.
