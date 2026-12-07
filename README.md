# Smart Ride

Cab booking with **transparent fares**, **SOS and trusted-contact safety**, **internet + SMS emergency communication** and **route deviation detection**.
Next.js 14 (TypeScript) · Prisma + Postgres · Leaflet/OpenStreetMap · OSRM routing · deploys to Vercel.

## 1. Set up
**Going live (Supabase + GitHub + Vercel): follow `DEPLOY.md`.** It is the complete step-by-step guide.

**Run on your computer:**
1. Install **Node.js LTS** from nodejs.org, then open a new terminal and check `node -v`.
2. Create the database on Supabase and run `supabase/schema.sql` in its SQL Editor (DEPLOY.md, Step 1). Optionally run `supabase/demo-data.sql` for demo accounts.
3. In the folder that contains `package.json`:
   ```
   npm install
   npm run dev
   ```
   The first `npm run dev` creates `.env` and stops. Paste your Supabase **Session pooler** string (port 5432) into `DATABASE_URL`, set `AUTH_SECRET` to any long text, save, and run `npm run dev` again.
4. Open http://localhost:3000. Check the setup any time at http://localhost:3000/api/health

### Demo accounts (password `smartride123`, only if you ran `demo-data.sql`)
| Role | Email |
|---|---|
| Passenger (has 2 trusted contacts) | `passenger@smartride.demo` |
| Driver | `driver1@smartride.demo` |
| Driver | `driver2@smartride.demo` |

You can also create your own account with **Sign up**.

## 2. Demo script (use two browsers, or one normal and one private window)
1. **Passenger window:** log in, search pickup and drop (or tap the map), compare the itemised fares, press Book.
2. **Driver window:** log in as a driver, accept the request, press *I have arrived*.
3. **Passenger:** a 4-digit **trip OTP** appears. Tell it to the driver.
4. **Driver:** type the OTP, press *Start trip*, then *Start driving* (simulator).
5. **Passenger page:** the cab moves on the map. Under *Trusted contacts*, press **Open contact view** to see what a trusted contact sees.
6. **Route deviation:** in the driver window press **Take a wrong turn**. After about 45 seconds the passenger gets an "Are you safe?" prompt.
   - *I am OK* clears it. *I need help* starts SOS. Ignoring it for 60 seconds alerts the contacts.
   - Instead pick *Alternative route* in the simulator: no alert is raised.
7. **SOS:** the passenger holds the red button 1.5 s. The contact view turns red.
8. **Escalation:** on the contact view hold the red button 2 s, choose Police or Ambulance, confirm.
9. **Cancel:** only the passenger can press *Cancel SOS*.
10. **No data test:** in the browser's developer tools set the network to Offline. The passenger page switches to the SMS fallback with a pre-filled message.
11. **Complete the trip** from the driver window to see the final fare next to the estimate.

## 3. Deploy
See `DEPLOY.md` (Supabase, GitHub, Vercel).

## 4. Troubleshooting
| Symptom | Fix |
|---|---|
| "Server error" / "tables are out of date" | Run `supabase/schema.sql` in the Supabase SQL Editor, restart `npm run dev` |
| "Cannot connect to the database" | Re-copy the connection string into `.env`, replace `[YOUR-PASSWORD]`, restart |
| Login says incorrect password | Run `supabase/demo-data.sql`, or sign up with a new number |
| Map is blank | Check your internet connection (tiles load from OpenStreetMap) |
| Route is a straight line | The public routing server was busy. Try again, or set `OSRM_URL` to your own server |
| `npm` or `node` not recognised | Install Node LTS, then open a **new** terminal |
| PowerShell says scripts are disabled | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |

## 5. Project map
| Area | Files |
|---|---|
| Fare engine | `lib/fare.ts`, `components/FareBreakdown.tsx` |
| Routing and geometry | `lib/routing.ts`, `lib/geo.ts` |
| Route deviation | `lib/deviation.ts`, `lib/rides.ts` (timeout), `app/ride/[id]` (prompt) |
| SOS and escalation | `lib/sos.ts`, `lib/dispatch.ts`, `app/track/[token]` |
| Alerts and SMS | `lib/notify.ts`, `lib/message.ts` |
| Ride lifecycle and trip OTP | `lib/rides.ts`, `app/api/rides/**` |
| Accounts | `lib/auth.ts`, `lib/password.ts`, `app/api/auth/**` |
| Screens | `app/page.tsx` (login), `app/passenger`, `app/ride/[id]`, `app/driver`, `app/track/[token]` |
| Database | `prisma/schema.prisma`, `prisma/seed.ts` |
| Privacy cleanup | `app/api/cron/cleanup`, `vercel.json` |

## 6. Honest limitations
- **ERSS 112:** a third-party app cannot dispatch police or ambulances without official authorisation. Without ERSS credentials the result shows **SIMULATED** or **MANUAL REQUIRED** with a Call 112 / 108 button. It never claims dispatch unless a real provider confirmed. The ERSS request format in `lib/dispatch.ts` is a placeholder to replace with the official specification.
- **Web app limits:** browsers stop sending location when the tab is closed or the phone is locked. Keep the ride page open (it requests a screen wake lock). A website cannot send SMS silently: the SMS fallback opens the SMS app with the message filled in, and the user presses send.
- **Tracking links** are texted to contacts only if you configure Twilio. Otherwise use *Open contact view* or *Copy link* on the passenger ride page.
- Real-time uses 3-second polling (works on Vercel with no extra service).
- Login is email + password with no email verification or password reset yet. The trip OTP is real and enforced by the server (5 wrong tries lock it).
- Tolls use a demo formula. The public OSRM and Nominatim servers are for light use only.
- Not security-audited. Add rate limiting and proper consent text before real use.
