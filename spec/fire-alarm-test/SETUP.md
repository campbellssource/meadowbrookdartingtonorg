# Fire alarm test log: setup and go-live

What the code needs that a deploy can't do. Built from `README.md` in this folder.

## Where things are

| | Production | PR previews and local dev |
|---|---|---|
| Sheet | **Fire alarm test log** `1LqxAIZD…VFlI` | **Fire alarm test log (PREVIEW TEST, not the real log)** `1OQuRVld…94XG0` |
| Sheets identity | `fire-test-sheets@meadowbrook-booking` (impersonated) | previews: `site-preview-runtime`; local: `booking-app` (both shared on the test sheet and its `Responses` protection) |
| Firestore | default database, via `booking-app` | `preview` database |
| Email | Brevo | none on previews; `console` locally |

Both sheet IDs are in `.github/workflows/*.yml` as plain env vars, not Secret Manager, like
`GIFT_AID_SHEET_ID`. The ID grants nothing on its own (the sheet is shared with the domain only),
and keeping it in the workflow lets `test/preview-isolation.test.ts` prove previews never write to
the real log.

Keystatic content (steps, call points, video URL) is at `src/content/fire-alarm-test.yaml`, not
`src/content/misc-pages/` as the README says: a singleton inside the `miscPages` collection's
folder would be read as a broken collection entry.

## Drive

There is no Health & Safety shared drive yet. Recommended: create a **"Health and Safety"**
shared drive, separate from "Management and Facilities Group", because:

- Management and Facilities Group is *domain users only*, which blocks adding a service account
  as a member.
- Making the service account a Content manager there would give it every management file.

Then:

1. Members: the Meadowbrook domain (or the relevant group) as **Content manager**, so anyone can
   edit `Testers` and `Settings`; `fire-test-sheets@meadowbrook-booking.iam.gserviceaccount.com`
   as **Content manager**.
2. Move **Fire alarm test log** into it. The file ID doesn't change. The test sheet can stay where
   it is.
3. Later: move `Management and Facilities Group / fire risk assessment` in, along with scans of
   the paper log and contractor certificates.

## Google Cloud (project `meadowbrook-booking`)

```bash
gcloud iam service-accounts create fire-test-sheets --project=meadowbrook-booking \
  --display-name="Fire alarm test sheet writer (no roles; shared on the H&S drive only)"
```

```bash
gcloud iam service-accounts add-iam-policy-binding \
  fire-test-sheets@meadowbrook-booking.iam.gserviceaccount.com --project=meadowbrook-booking \
  --member=serviceAccount:589136616970-compute@developer.gserviceaccount.com \
  --role=roles/iam.serviceAccountTokenCreator
```

Locally, use the test sheet, not this account. Google blocks the Sheets scope for gcloud's own
sign-in (`gcloud auth application-default login --scopes=...spreadsheets` says "This app is
blocked"), so plain ADC can't reach Sheets. Instead set
`FIRE_TEST_SHEETS_IMPERSONATE_SA=booking-app@meadowbrook-booking.iam.gserviceaccount.com` in your
`.env`: you can already impersonate it for Firestore. It needs Editor on the test sheet and a
place in its `Responses` protection (both set up on 2026-12-14; the share expires 2026-12-21, so
re-share it when you next test locally).

Facilities Chat posts use an incoming webhook, held in Secret Manager (project
`meadowbrookdartington`) as `FIRE_TEST_CHAT_WEBHOOK_URL`. It is the booking system's alerts webhook
(`GOOGLE_CHAT_WEBHOOK_URL` in `ttlock-calendar-integration`), stored on 2026-12-22, so posts appear
under that webhook's name. The URL contains its own key: never put it in this repo. If it is ever
replaced in Chat, add a new version here as well as there, then redeploy. Without it, or if a post
fails, the DRA's reminder is emailed to facilities@, which posts to the same space.

Daily job, 09:00 London (moved from 20:00 on 2026-12-22): Thursday's run sends the rota reminder, Sunday's flags a missed Friday:

```bash
gcloud scheduler jobs create http fire-test-overdue --project=meadowbrook-booking \
  --location=europe-west2 --schedule="0 9 * * *" --time-zone="Europe/London" \
  --uri="https://meadowbrookdartington.org/api/fire-test/cron/overdue" --http-method=POST \
  --headers="Origin=https://meadowbrookdartington.org" --attempt-deadline=180s \
  --oidc-service-account-email=booking-scheduler@meadowbrook-booking.iam.gserviceaccount.com \
  --oidc-token-audience="https://meadowbrookdartington.org/api/fire-test/cron/overdue"
```

The `Origin` header is required: the site refuses a POST without one as cross-site, so the job
would fail every night. The other POST jobs (`gift-aid-sheet-sync`) send it too. Created this way
on 2026-12-15; a manual run (`gcloud scheduler jobs run fire-test-overdue ...`) returned 200.

The first run starts the "watching since" clock, so set it up on or after launch day.

Optional: a Firestore TTL policy on `fireTestLinks.expiresAt` to tidy up spent links.

## OAuth client

Same client as `/admin`. Add the authorised redirect URIs:

- `https://meadowbrookdartington.org/fire-alarm-test/auth/callback`
- `http://localhost:4321/fire-alarm-test/auth/callback` (local)

PR previews can't sign in (no OAuth client or Brevo key, and dev login is refused in production).
They show the signed-out page only. Test the signed-in flow locally with
`BOOKING_ADMIN_DEV_LOGIN=true`, `BOOKING_EMAIL_TRANSPORT=console`,
`BOOKING_FIRESTORE_DATABASE=preview`, the test sheet's ID as `FIRE_TEST_SHEET_ID`, and the
booking-app impersonation above. Run the daily job locally with
`curl -H "x-cron-secret: $BOOKING_CRON_SECRET" http://localhost:4321/api/fire-test/cron/overdue`
(GET: a POST without an Origin header is refused as cross-site).

## Sheet, by hand

The sheet was built by Claude, with:

- tabs `Responses`, `Testers`, `Rota`, `Settings`, `Summary`
- `Responses` protected so only Michael can edit it (plus `site-preview-runtime` on the test copy)
- `Summary` holding formulas (last tested per call point, next due, tests and fails per month)

Still to do by hand on **Fire alarm test log**:

- [ ] `Settings!B2`: type the panel code, with the keypad hint. The cell is formatted as text, so
      leading zeros are kept. Nowhere else, ever.
- [ ] `Testers`: add your personal (non-Workspace) email, `Organisation = DRA`, tick `Active`.
- [ ] Data > Protect sheets and ranges > `Responses`: add
      `fire-test-sheets@meadowbrook-booking.iam.gserviceaccount.com` as an editor, once the
      account exists. Without this, every append fails. Tests are still kept in Firestore, and
      `it@` is alerted.
- [ ] Share with the domain as Editor, if drive membership doesn't already give that.
- [x] `Rota`: three groups, filled in 2026-12-22. DRA is one row with `Chat` in the email column;
      each business has a row per person. Everyone emailed also needs an Active `Testers` row.
      Changes reach the Thursday reminder within 5 minutes.
- [ ] `Rota` and `Testers`: replace Pizza Logica's placeholder address once they agree.
- [ ] `Settings`: delete the old `overdue_days` row once the group rota is deployed.
      `overdue_alert_days` replaces it.

## Before the QR goes up

- [ ] Deploy; open `/fire-alarm-test` signed out: no steps, video, code or history.
- [ ] Sign in with a Workspace account; then a personal Google account is refused.
- [ ] Email link to your personal address: arrives, works once, refused after 15 minutes.
- [ ] Untick your `Active`: your open session is refused within 5 minutes (Testers cache).
- [ ] Submit a test: row in `Responses`, a doc in Firestore `fireAlarmTests`, email column from
      the session.
- [ ] Submit with a No: healthandsafety@ gets the fault email.
- [ ] Repo grep for the panel code finds nothing.
- [ ] Move the sheet within the H&S drive, submit again, row still lands.
- [ ] Film the video (no code on screen), set `videoUrl` in Keystatic.
- [ ] Print the QR sign ("Weekly test: Fridays", URL), fix it by the main panel.
- [ ] One real Friday test, including one by a Things Happen Here tester.
