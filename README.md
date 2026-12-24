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
| Route deviation | `lib/deviation.ts`, `lib/rides.ts` (timeout), `app/ride/[id]` (prompt) |
| SOS and escalation | `lib/sos.ts`, `lib/dispatch.ts`, `app/track/[token]` |
| WhatsApp, SMS & live links | `lib/notify.ts`, `lib/message.ts`, `lib/mapLinks.ts` |
| Ride lifecycle and trip OTP | `lib/rides.ts`, `app/api/rides/**` |
| Accounts | `lib/auth.ts`, `lib/password.ts`, `app/api/auth/**` |
| Screens | `app/page.tsx` (login), `app/passenger`, `app/ride/[id]`, `app/driver`, `app/track/[token]` |
| Database | `prisma/schema.prisma`, `supabase/schema.sql` |
| Privacy cleanup | `app/api/cron/cleanup`, `vercel.json` |

## 6. Quiet SOS
- **How it works:** When enabled (**Quick SOS (5 taps)** is ON by default in the passenger Safety card), tapping 5 times quickly anywhere outside buttons, links, inputs, or Leaflet map controls triggers SOS without any confirmation dialog or loud banner—leaving only a small 8 px top-right dot (`SOS active`) to inspect contact delivery status or cancel.
- **Browser scope & hardware limits:** Because Smart Ride runs inside your web browser, Quiet SOS works **only while the ride page is open and the phone screen is on**. A web app cannot detect the phone's physical power button, flashlight gestures, or taps when the screen is locked/off.
- **Recommended device setting:** Also turn on your phone's built-in **Emergency SOS** (for example, pressing the power button 5 times in Android / iPhone settings) so you have hardware-level emergency calling even if the screen is off.

## 7. Operational notes
- **Active internet required:** offline mode is disabled because cab booking, route estimation, and live GPS location sharing require an internet connection.
- **ERSS 112:** a third-party app cannot dispatch police or ambulances without official authorisation. Without ERSS credentials, the contact view provides manual 112 / 108 dial links (`MANUAL_REQUIRED`).
- **WhatsApp / SMS gateways:** background automatic dispatch uses `TWILIO_ACCOUNT_SID` / `TWILIO_AUTH_TOKEN` / `TWILIO_FROM` / `TWILIO_WHATSAPP_FROM`, Meta `WHATSAPP_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID`, or `ALERT_WEBHOOK_URL`. Without server credentials, the passenger view provides 1-tap `WhatsApp` and `SMS` deep links addressed to each contact's phone number.
- Real-time updates use polling (3s) over HTTPS.
- Tolls use a placeholder formula (`Rs 65` per 30 km); public OSRM/Nominatim endpoints are for light usage.
