# Smart Ride

Cab booking with **transparent fares**, **SOS and trusted-contact safety**, **WhatsApp + SMS live location sharing**, **UPI pay-before/pay-after ride**, and **route deviation detection**.
Next.js 14 (TypeScript) · Prisma + Postgres · Leaflet/OpenStreetMap · OSRM routing · deploys to Vercel.

## 1. Set up
**Going live (Supabase + GitHub + Vercel): follow `DEPLOY.md`.** It is the complete step-by-step guide.

**Run on your computer:**
1. Install **Node.js LTS** from nodejs.org, then open a new terminal and check `node -v`.
2. Create the database on Supabase and run `supabase/schema.sql` in its SQL Editor (`DEPLOY.md`, Step 1).
3. In the folder that contains `package.json`:
   ```
   npm install
   npm run dev
   ```
   The first `npm run dev` creates `.env` and stops. Paste your Supabase **Session pooler** string (port 5432) into `DATABASE_URL`, set `AUTH_SECRET` to any long text, save, and run `npm run dev` again.
4. Open http://localhost:3000 and sign up for passenger and driver accounts. Check health any time at http://localhost:3000/api/health

## 2. Standard trip flow (active internet required)
1. **Passenger:** sign up or log in, add at least one trusted contact, search pickup and drop (or tap the map), inspect the itemised fare, pick a payment method (`UPI — Pay before ride`, `UPI — Pay after ride`, or `Cash`), and book.
2. **Driver:** log in on a driver account, accept the request, press *I have arrived at pickup*.
3. **Passenger:** a 4-digit **trip OTP** appears. Tell it to the driver.
4. **Driver:** type the OTP and press *Start trip*. Live device GPS streams every 3 seconds when online.
5. **Ride start alerts:** as soon as the trip starts, Smart Ride generates per-contact live tracking links and prepares WhatsApp and SMS messages addressed to each trusted contact's mobile number (or sends automatically in the background when Twilio / Meta WhatsApp Cloud API / webhook keys are set).
6. **SOS (silent to driver):** passenger holds the red SOS button for 1.5 s. Trusted contacts receive alerts without showing any SOS indicator on the driver screen.
7. **Complete trip:** driver presses *Complete trip*, passenger sees the final fare alongside the estimate and can pay via UPI (`upi://pay?...`) if postpaid.

## 3. Deploy
See `DEPLOY.md` (Supabase, GitHub, Vercel).

## 4. Troubleshooting
| Symptom | Fix |
|---|---|
| "Server error" / "tables are out of date" | Run `supabase/schema.sql` in the Supabase SQL Editor, restart `npm run dev` |
| "Cannot connect to the database" | Re-copy the connection string into `.env`, replace `[YOUR-PASSWORD]`, restart |
| Booking or GPS says "Internet connection is required" | Reconnect mobile data or Wi-Fi and tap Retry (offline mode is disabled) |
| Map is blank | Check your internet connection (tiles load from OpenStreetMap) |
| Route is a straight line | The public routing server was busy. Try again, or set `OSRM_URL` to your own server |
| `npm` or `node` not recognised | Install Node LTS, then open a **new** terminal |
| PowerShell says scripts are disabled | `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` |

## 5. Project map
| Area | Files |
|---|---|
| Fare engine | `lib/fare.ts`, `components/FareBreakdown.tsx` |
| UPI payments | `lib/upi.ts`, `components/UpiPaymentBox.tsx`, `app/api/rides/[id]/payment` |
| Routing and geometry | `lib/routing.ts`, `lib/geo.ts` |
| Route deviation & safety checks | `lib/safetyChecks.ts`, `lib/deviation.ts`, `lib/rides.ts` (`tick`), `app/ride/[id]` |
| SOS and escalation | `lib/sos.ts`, `lib/dispatch.ts`, `app/track/[token]` |
| WhatsApp, SMS & live links | `lib/channels.ts`, `lib/reach.ts`, `lib/retry.ts`, `lib/notify.ts`, `lib/message.ts`, `lib/mapLinks.ts` |
| Driver verification & Admin | `lib/validation.ts`, `lib/photoClient.ts`, `scripts/create-admin.ts`, `app/admin`, `app/api/admin/**` |
| Ride lifecycle and trip OTP | `lib/rides.ts`, `app/api/rides/**` |
| Accounts | `lib/auth.ts`, `lib/password.ts`, `lib/loginApproval.ts`, `app/api/auth/**` |
| Screens | `app/page.tsx` (login + show/hide password + OTP verify), `app/passenger`, `app/ride/[id]`, `app/driver`, `app/admin`, `app/track/[token]` |
| Database | `prisma/schema.prisma`, `supabase/schema.sql`, `supabase/migrations/**` |
| Privacy cleanup | `app/api/cron/cleanup`, `vercel.json` |

## 6. Quiet SOS
- **How it works:** When enabled (**Quick SOS (5 taps)** is ON by default in the passenger Safety card), tapping 5 times quickly anywhere outside buttons, links, inputs, or Leaflet map controls triggers SOS without any confirmation dialog or loud banner—leaving only a small 8 px top-right dot (`SOS active`) to inspect contact delivery status or cancel.
- **Browser scope & hardware limits:** Because Smart Ride runs inside your web browser, Quiet SOS works **only while the ride page is open and the phone screen is on**. A web app cannot detect the phone's physical power button, flashlight gestures, or taps when the screen is locked/off.
- **Recommended device setting:** Also turn on your phone's built-in **Emergency SOS** (for example, pressing the power button 5 times in Android / iPhone settings) so you have hardware-level emergency calling even if the screen is off.

## 7. Login approval verification & password visibility
- **Show/Hide password:** both **Log in** and **Create your account** forms include a **Show / Hide** button beside the password input (`aria-pressed`) so users can verify what they typed before submitting.
- **Email/Gmail approval on log in (`lib/loginApproval.ts`, `app/api/auth/login/route.ts`):** entering the right password does **not** immediately create a session cookie. The server generates a 6-digit one-time code (hashed with HMAC-SHA256 in Postgres, 10-minute expiry, max 5 attempts, 30-second resend cooldown), sends it to the user's Gmail/email (`EMAIL_WEBHOOK_URL` Google Apps Script or `RESEND_API_KEY` + `EMAIL_FROM`, plus Twilio SMS when configured and a phone exists), and signs the user in only after the code is verified.

## 8. Automatic safety checks & driver verification
- **Automatic checks (`DEVIATION`, `CHECK_IN`, `LONG_STOP`, `COMPLETION`):** driven server-side by `tick()` and location pings. A missed check-in timer (10 min to 3 h), a prolonged stop (> 3 min / `LONG_STOP_MINUTES` outside 150 m of pickup/drop, ignoring < 90s corridor traffic-light stops), off-route movement, or completing > 500 m from drop (`COMPLETION_CHECK`) all trigger the single passenger safety prompt before notifying contacts (`"Possible risk (<reason>) ... not a confirmed emergency"`). All safety/SOS state is stripped for driver viewers via `sanitizeForDriver`.
- **Driver verification & `/admin`:** new drivers submit vehicle plate, licence, and a `<= 200 KB` JPEG profile photo and start `PENDING` until reviewed by an `ADMIN` (created only via `npm run create-admin` using `ADMIN_PHONE` / `ADMIN_PASSWORD`). Passengers and tracking contacts see the driver's photo and plate in `"Check before you get in"`.

## 9. Automatic SMS & WhatsApp alerts (how it works honestly)
- **Server-sent, not from your personal phone/WhatsApp:** No website or web app can press **Send** inside a passenger's own WhatsApp or silently send SMS from their SIM card. When online, pressing SOS sends `POST /api/rides/[id]/sos` to the server, and **Smart Ride's server** automatically sends SMS and WhatsApp alerts via Twilio (`DEPLOY.md` Step 6).
- **Save the site's numbers & Sandbox opt-in:** Alerts arrive from Smart Ride's configured server SMS number and WhatsApp number (shown on the passenger Trusted Contacts card), **not** from the passenger's own WhatsApp. Ask your trusted contacts to save those numbers. If the site uses the Twilio WhatsApp Sandbox, each contact must first send the sandbox join code (shown in Trusted Contacts) to that WhatsApp number once before automated WhatsApp alerts will be delivered.
- **Test before riding:** Use **Send test alert** next to each contact on the passenger page (rate-limited to 1 per minute per user) to verify SMS and WhatsApp delivery before booking a ride.
- **Offline & no-internet live location via SMS (`lib/gpsQueue.ts`, `buildOfflineLocationSmsText`):** Even when internet drops, the phone's GPS continues reading live coordinates locally and queues unsent points (`<= 50`) for automatic batch sync once signal improves. During SOS or a no-internet drop, Smart Ride surfaces a one-tap SMS composer containing the latest live GPS coordinates, accuracy, Google Maps pin, cab plate, and tracking link (remembering that browsers cannot send carrier SMS silently without a tap).

## 10. Operational notes
- **Low-internet & tracking resilience:** Weak/2G signal adapts poll intervals/timeouts automatically, buffers unsent GPS fixes into `localStorage` for batch upload (`POST /api/rides/[id]/ping`), caches active ride/tracking state locally, and shows live follow, speed, remaining distance to drop, and GPS freshness on `/track/[token]`.
- **ERSS 112:** a third-party app cannot dispatch police or ambulances without official authorisation. Without ERSS credentials, the contact view provides manual 112 / 108 dial links (`MANUAL_REQUIRED`).
- **WhatsApp / SMS gateways:** background automatic dispatch uses `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` (or `TWILIO_MESSAGING_SERVICE_SID`), `TWILIO_WHATSAPP_FROM`, `TWILIO_WHATSAPP_JOIN_CODE`, Meta `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID`, or `ALERT_WEBHOOK_URL` (`DEPLOY.md` Step 6).
- Real-time updates use polling (3s) over HTTPS.
- Tolls use a placeholder formula (`Rs 65` per 30 km); public OSRM/Nominatim endpoints are for light usage.

## 11. Frontend & backend resource protection
- **What is enforced:**
  - `next.config.mjs` sets `productionBrowserSourceMaps: false`, `poweredByHeader: false`, strips `console.log`/`debug` in production bundles, and attaches strict transport/resource isolation headers (`X-Frame-Options: DENY`, `Cross-Origin-Resource-Policy: same-origin`, `Cross-Origin-Opener-Policy: same-origin`, `X-Content-Type-Options: nosniff`).
  - `middleware.ts` + `lib/security.ts` enforce `Content-Security-Policy` (`frame-ancestors 'none'`, blocking iframe embedding/wrapper clones), block cross-origin API reuse (`Origin`, `Referer`, `Sec-Fetch-Site`), block automated mirror tools (`HTTrack`, `SiteSucker`, `WebCopier`), apply edge rate limits (`/api/auth/login`, `/api/track/*`, `/api/*`), enforce `Cache-Control: no-store` + `X-Robots-Tag: noindex`, and verify the `sr_session` JWT at the edge before serving protected routes (`/passenger`, `/driver`, `/ride`, `/admin`) or protected APIs.
  - `app/robots.ts` blocks indexing of app and API routes; Postgres Row Level Security (`supabase/schema.sql`, `scripts/enable-rls.ts`) blocks public Supabase anon API reads/writes.
- **Honest browser boundary:** no web app can completely prevent someone from viewing rendered HTML/CSS, copying visible text, taking screenshots, or reading minified client JavaScript sent to their own browser. Keep your GitHub repository **Private** so server source code (`app/api/**`, `lib/**`, schema) stays hidden.
