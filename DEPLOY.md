# Deploy Smart Ride live (Supabase + GitHub + Vercel)

Do the steps in order. Total time: about 20 minutes.

## Step 1. Create the database on Supabase
1. Go to **supabase.com**, sign in, click **New project**.
2. Name it `smart-ride`. Choose a **strong database password and save it**. Pick the region closest to your users (for India choose **Mumbai (ap-south-1)**). Click Create and wait about 2 minutes.
3. Left menu, **SQL Editor**, **New query**.
4. Open the file `supabase/schema.sql` from this project, copy **everything**, paste it into the editor and press **Run**. You should see "Success. No rows returned".
5. (Optional, for a demo) do the same with `supabase/demo-data.sql`. It adds three demo accounts with password `smartride123`. Delete those users before sharing the site publicly.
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
2. Open the site and log in with a demo account, or sign up.
3. Test with two browsers: a passenger and a driver (see README, demo script).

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
- Delete the demo accounts, or change their password.
- Row level security is already ON for every table, so Supabase's public API cannot read your data. Keep it that way.
- Add real phone verification, password reset and rate limiting.
- Location data is deleted 7 days after a ride ends by the daily job in `vercel.json`.
