# Deploy Smart Ride live (Supabase + GitHub + Vercel)

Do the steps in order. Total time: about 20 minutes.

## Step 1. Create the database on Supabase
1. Go to **supabase.com**, sign in, click **New project**.
2. Name it `smart-ride`. Choose a **strong database password and save it**. Pick the region closest to your users (for India choose **Mumbai (ap-south-1)**). Click Create and wait about 2 minutes.
3. Left menu, **SQL Editor**, **New query**.
4. Open the file `supabase/schema.sql` from this project, copy **everything**, paste it into the editor and press **Run**. You should see "Success. No rows returned".
5. If upgrading an older deployment that had seeded demo accounts, run `supabase/remove-demo-data.sql` in the SQL Editor to delete them.
6. Left menu, **Table Editor**: you should see User, TrustedContact, Ride, ShareLink, LocationPing, Alert, Escalation, AuditLog.

## Step 2. Get the connection string
1. Click the green **Connect** button at the top of the project.
2. Choose the **Transaction pooler** tab and copy the string. It looks like
   `postgresql://postgres.abcdefgh:[YOUR-PASSWORD]@aws-0-ap-south-1.pooler.supabase.com:6543/postgres`
3. Replace `[YOUR-PASSWORD]` with your database password (remove the brackets).
4. Add this to the very end of the string: `?pgbouncer=true&connection_limit=10&pool_timeout=20`

Final value for Vercel (example):
```
postgresql://postgres.abcdefgh:MyPass123@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?pgbouncer=true&connection_limit=10&pool_timeout=20
```
If the password contains `@ # / :` write them as `%40 %23 %2F %3A`.

## Step 3. Put the code on GitHub
1. Create an empty repository on github.com (no README).
2. In the VS Code terminal, inside the folder that has `package.json`:
```
git init
git add .
git commit -m "Smart Ride"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/YOUR-REPO.git
git push -u origin main
```
`.env` is excluded automatically, so your passwords are not uploaded.

## Step 4. Deploy on Vercel
1. Go to **vercel.com**, **Add New, Project**, import your GitHub repo. Framework is detected as Next.js.
2. Open **Environment Variables** and add:

| Name | Value |
|---|---|
| `DATABASE_URL` | the Transaction pooler string from Step 2 (with `?pgbouncer=true&connection_limit=10&pool_timeout=20`) |
| `AUTH_SECRET` | any long random text, 32+ characters |
| `CRON_SECRET` | any random text |
| `DISPATCH_MODE` | `mock` |
| `OSRM_URL` | `https://router.project-osrm.org` |

3. Click **Deploy**.
4. When it finishes, copy your URL (for example `https://smart-ride-abc.vercel.app`). Add one more variable `NEXT_PUBLIC_APP_URL` with that URL (no trailing slash), then go to **Deployments, Redeploy**. This makes tracking links use your real address.

## Step 5. Check that it works
1. Open `https://YOUR-URL/api/health`. You want `"ok": true` and `"db": "connected, tables up to date"`.
2. Open the site, create a Passenger account and a Driver account using **New here? Sign up**, add trusted contacts, and book a ride.

## Step 6. Turn on automatic SMS & WhatsApp alerts (Twilio)
Because websites cannot silently send SMS from your phone or press **Send** inside WhatsApp, automatic SOS and trip-start alerts are sent **by the server** using Smart Ride's Twilio numbers (never from the passenger's personal WhatsApp).

1. Create an account at **twilio.com** and copy your **Account SID** and **Auth Token** from the Twilio Console.
2. For **SMS**: get a Twilio SMS-capable phone number (`TWILIO_FROM`, e.g. `+14155550123`) or create a Messaging Service (`TWILIO_MESSAGING_SERVICE_SID`). Note: on a Twilio trial account you must verify each destination phone number before Twilio will send SMS to it.
3. For **WhatsApp**: enable the **Twilio WhatsApp Sandbox** (or connect your WhatsApp Business sender) and copy the sender number into `TWILIO_WHATSAPP_FROM` (e.g. `+14155238886`).
4. If you are using the Twilio WhatsApp Sandbox, copy its join phrase (e.g. `join happy-river`) into `TWILIO_WHATSAPP_JOIN_CODE` so Smart Ride can show the exact opt-in instruction on the Trusted Contacts card. Each trusted contact must send that join code once to the sandbox WhatsApp number before automated WhatsApp messages can reach them.
5. Add these environment variables in Vercel (**Settings > Environment Variables**) and **Redeploy**:

| Name | Example / Purpose |
|---|---|
| `TWILIO_ACCOUNT_SID` | `ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` |
| `TWILIO_AUTH_TOKEN` | Your Twilio Auth Token (kept secret on the server) |
| `TWILIO_FROM` | `+14155550123` (or leave empty if using `TWILIO_MESSAGING_SERVICE_SID`) |
| `TWILIO_MESSAGING_SERVICE_SID` | Optional `MGxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx` |
| `TWILIO_WHATSAPP_FROM` | `+14155238886` (or `whatsapp:+14155238886`) |
| `TWILIO_WHATSAPP_JOIN_CODE` | Optional sandbox opt-in code, e.g. `join happy-river` |

6. After redeploying, open the Passenger page, ask each trusted contact to save those SMS and WhatsApp numbers (and send the WhatsApp sandbox join code if applicable), then press **Send test alert** next to each contact to confirm both channels before booking a ride.

## Step 7. Login verification via Gmail / email (required on log in)
Every login sends a 6-digit approval code to the user's email/Gmail (and SMS if Twilio SMS + phone number exist) before creating a session cookie.

Choose **one** email provider and add it in Vercel (**Settings > Environment Variables**) then **Redeploy**:

### Option A (Free, uses your own Gmail — no custom domain needed)
1. Go to **script.google.com**, click **New project**, and paste:
   ```javascript
   function doPost(e) {
     var data = JSON.parse(e.postData.contents || "{}");
     var expected = "YOUR_WEBHOOK_SECRET"; // optional shared secret
     if (expected && data.secret !== expected) {
       return ContentService.createTextOutput(JSON.stringify({ ok: false, error: "Unauthorized" })).setMimeType(ContentService.MimeType.JSON);
     }
     GmailApp.sendEmail(data.to, data.subject, data.text, { htmlBody: data.html });
     return ContentService.createTextOutput(JSON.stringify({ ok: true })).setMimeType(ContentService.MimeType.JSON);
   }
   ```
2. Click **Deploy > New deployment > Web app**, set **Execute as: Me** and **Who has access: Anyone**, authorise Gmail once, and copy the `/exec` Web App URL.
3. Add `EMAIL_WEBHOOK_URL` (the `/exec` URL) and `EMAIL_WEBHOOK_SECRET` (matching `YOUR_WEBHOOK_SECRET`) in Vercel.

### Option B (Resend API)
- Set `RESEND_API_KEY` (from resend.com) and `EMAIL_FROM` (e.g. `Smart Ride <alerts@yourdomain.com>`). Note: Resend's default `onboarding@resend.dev` sender only delivers to your own Resend account email until you verify a domain.

## Step 8. Driver verification, Admin dashboard & safety checks
1. **Create the first Admin:** ADMINS cannot sign up on the website. Set `ADMIN_PHONE`, `ADMIN_EMAIL` (use a real Gmail/email so login codes can be delivered), and `ADMIN_PASSWORD`, then run:
   ```
   npm run create-admin
   ```
   Log in at `/` using `ADMIN_EMAIL` (or `ADMIN_PHONE`) and `ADMIN_PASSWORD`, then approve the Gmail OTP to open `/admin`.
2. **Existing databases:** If upgrading an older Supabase database, run `supabase/migrations/20261226_safety_and_driver_verification.sql` and `supabase/migrations/20261227_login_verification.sql` in the SQL Editor (both use `IF NOT EXISTS`). New driver sign-ups start `PENDING` until approved on `/admin`.
3. **Optional tuning:** Set `LONG_STOP_MINUTES="3"` in Vercel if you want a custom stationary-stop alert threshold (default `3` minutes).

## Run it on your own computer too (optional)
Put the **Session pooler** string (port 5432) in a local `.env` as `DATABASE_URL`, and set `AUTH_SECRET`. Then:
```
npm install
npm run dev
```
You do not need `npm run setup` because Step 1 already created the tables.

## Problems
| Problem | Fix |
|---|---|
| `/api/health` says "cannot connect" | Wrong password or string. Re-copy it, check the `?pgbouncer=true&connection_limit=10&pool_timeout=20` ending, redeploy |
| `/api/health` says tables missing | Run `supabase/schema.sql` in the SQL Editor (Step 1) |
| "prepared statement already exists" | `?pgbouncer=true` is missing from the Vercel `DATABASE_URL` |
| Login says Server error on the live site | Check `AUTH_SECRET` is set in Vercel, then redeploy |
| Tracking links show localhost | Set `NEXT_PUBLIC_APP_URL` and redeploy |
| Site stopped working after a week | Supabase free projects pause after a week of no use. Open the dashboard and click Restore |

## Before real users
- Run `supabase/remove-demo-data.sql` if you previously inserted sample accounts.
- Row level security is already ON for every table, so Supabase's public API cannot read your data. Keep it that way.
- Add real phone verification, password reset and rate limiting.
- Location data is deleted 7 days after a ride ends by the daily job in `vercel.json`.
