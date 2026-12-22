# Fire alarm test log

Replace the paper weekly fire alarm log with: QR code by the panel → `/fire-alarm-test` →
sign in → video + steps → record the test → row in a Google Sheet.

Weekly tests are an insurance requirement and this log is the evidence. It has to be complete,
attributable to a real person, and hard to lose.

Built into the existing Astro site, reusing what the booking system already has: Google sign-in
with a hosted-domain check (`src/pages/admin/auth/callback.ts`), HMAC-signed session cookies
(`src/lib/booking/admin-auth.ts`), magic-link tokens (`src/lib/booking/token.ts`), service-account
writes to Sheets (`src/lib/leaflet-sheet.ts`), Brevo email (`src/lib/booking/email.ts`) and
Scheduler-authenticated cron endpoints (`src/lib/booking/cron-auth.ts`).

## What the log must capture

UK fire-service guidance (BS 5839-1): test weekly, at about the same time each week, from a
**different manual call point each time** so all are tested in rotation. Each entry records the
call point, date/time, who tested, whether the sounders operated, and any fault and the action
taken.

## Who can test

| Group | How they prove who they are |
|---|---|
| Anyone with a `@meadowbrookdartington.org` Google account | Sign in with Google, `hd` check only (no allowlist) |
| Named people from Things Happen Here, Pizza Logica, etc. who have no account | Email magic link, **only to addresses on the `Testers` tab** of the sheet |

Identity is proved **before** the page shows anything sensitive, not after the form is
submitted, because the signed-in view shows the alarm panel code. An unlisted email gets the
same "check your inbox" response as a listed one (no enumeration) but no email is sent.

The `Testers` tab is the allowlist for external people. Michael owns it, but **anyone with a
`@meadowbrookdartington.org` account can add or remove testers** (see sheet permissions below),
without a deploy. Columns: `Email`, `Name`, `Organisation`, `Active` (TRUE/FALSE). Read on every
request (cache ≤ 5 min), so removing someone locks them out promptly.

**Seed row for testing:** Michael's personal (non-Workspace) email, `Organisation = DRA`,
`Active = TRUE`, added directly in the sheet when it's created. Real addresses go in the sheet
only, never in this repo.

## Flow

1. QR code by the main panel → `https://meadowbrookdartington.org/fire-alarm-test`.
2. **Signed out:** one line on what this is, and two options:
   - **Sign in with Google** (Meadowbrook account)
   - **Email me a link** (email field)
3. Magic link: single use, 15-minute expiry, signed with a domain-separated key
   (`firetest:${BOOKING_MAGIC_LINK_SECRET}`, same pattern as `admin-auth.ts`), redirect to
   `/fire-alarm-test` with a session.
4. **Session:** cookie `mb_firetest`, HMAC-signed `{email, org, via, exp}`, 30 days so a regular
   tester on their own phone isn't re-authenticating every week. Re-verified on every request:
   Workspace users must still be `@meadowbrookdartington.org`; external users must still be
   `Active` on the `Testers` tab. Separate from `mb_admin`; neither grants the other.
5. **Signed in:** the page shows
   - The panel code, as plain text, next to the steps (from `Settings`, see below)
   - Video (see below)
   - Written steps (Keystatic-editable, below)
   - **Rooms today**: whether the Lounge, Studio and snooker room are all free now, and if not when
     they next are (a gap of 15 minutes or more), then each room's bookings for the rest of today.
     Free/busy only, from the booking system's calendars: no names. A calendar that can't be read is
     shown as unknown, never free. It doesn't cover Things Happen Here or Pizza Logica events.
   - **Next call point due** (the one with the oldest last-tested date, from the sheet)
   - **Last 5 tests**: date/time, call point, outcome, organisation. Tester names shown only to
     Workspace users; external testers see the organisation, not who. This is the only view of
     the log externals get: they never have access to the sheet.
   - The form
   - "Signed in as … / Sign out"
6. Submit → server appends a row to `Responses` → confirmation screen showing what was recorded.
   If any check failed, the confirmation says the H&S team has been emailed.

## Page rules

- `/fire-alarm-test`, `prerender = false`, `noindex`, not in nav or sitemap.
- Headers as `ADMIN_HEADERS` (`no-store, private`, `no-referrer`, `noindex`). The signed-in HTML
  and the video must never be cached by anything.
- Mobile-first: it's read standing next to the panel.

## Video and the panel code

The code is shown as plain text on the signed-in page, read from the `Settings` tab
(`panel_code`). Changing the code means editing one cell.

- **The video is an unlisted YouTube Short**, linked from Keystatic and shown only on the
  signed-in view. It shows the code being keyed in at the panel, so it must **never** go in
  `public/` or anywhere in the repo, and it needs re-filming (or taking down) if the code changes.
  Keystatic's Video URL takes any YouTube link (Shorts, watch, youtu.be); the page turns it into a
  `youtube-nocookie.com` embed, portrait for Shorts. A file in `public/` is only for a video
  that shows no code.
- The panel code must **never** be committed to this repo: not in this spec, not in Keystatic
  content, not in tests. It lives only in the sheet's `Settings` tab and is rendered server-side
  to a valid session. Responses carrying it are `no-store`.

## Test day

**Fridays.** Shown on the page and the QR sign ("Weekly test: Fridays"). The overdue check
(below) fires on the Saturday after a missed Friday.

## Written steps (Keystatic, `src/content/misc-pages/fire-alarm-test`)

Michael's wording, lightly tidied. `{code}` is substituted server-side from `Settings.panel_code`
and is never stored in Keystatic.

1. **Get the key.** It's stuck magnetically to the side of the alarm panel.
2. **Go to the call point and use the key.** Go to the call point that's due (shown above).
   Insert the key into the holes underneath to make the panel pop open. The alarm should start
   after a few beeps.
3. **Slide the panel shut.** This **does not** stop the alarm.
4. **Back at the control panel.** Press **Reset**, then enter the code: **{code}**.
5. **Put the key back** on the side of the panel, then record the test below.

**The test has passed if** the alarm went off when you opened the call point.

**Decided (Michael, December 2026):** the steps and form are kept short so testers actually
complete them. There is no separate silence step, and no "silenced and reset" or "panel back to
normal" question. Accepted trade-off: a test where the alarm sounds but the panel won't reset
is recorded as a Pass with no fault email, unless the tester writes it in Faults (which they are
told to do, and to email H&S). Revisit if that happens.

**If the alarm couldn't be activated, or anything else went wrong,** record it below (that alerts
the H&S team automatically) and email healthandsafety@meadowbrookdartington.org.

The system is not monitored by an outside company, so there's no one to call before testing.
Don't test while any of the rooms (Lounge, Studio, snooker room) are in use. Tell anyone in the
building that a test is about to happen, and let Pizza Logica know if you're
testing 16 or 21.

## Call points

One panel covers the whole building, including Pizza Logica's area (they have no separate
system). Numbers are the ones physically on each call point. 8 call points, so each is tested
once every 8 weeks.

| No. | Location | Area |
|---|---|---|
| 2 | Main entrance | DRA |
| 23 | Top of stairs | DRA |
| 27 | Studio fire exit | DRA |
| 29 | Lounge fire exit | DRA |
| 12 | Pool side fire exit | Things Happen Here |
| 15 | Road side fire exit | Things Happen Here |
| 16 | Restaurant entrance | Pizza Logica |
| 21 | Restaurant side door | Pizza Logica |

Listed by group, because ties in the rotation go to list order: four DRA weeks, then two for
Things Happen Here, then two for Pizza Logica.

Held in Keystatic (number, location, area) so a change to the building doesn't need a deploy.
The call point select shows "No. – Location", ordered as above. Testing 16 or 21 means going into
Pizza Logica's area: the steps should say to let them know first.

## The form

| Field | Source | Required |
|---|---|---|
| Email, sign-in method | Session (never a form field) | — |
| Timestamp | Server (Europe/London) | — |
| Name | Prefilled from Google profile / `Testers` tab, editable | Yes |
| Testing on behalf of | DRA / Things Happen Here / Pizza Logica / Other (prefilled from `Testers` org) | Yes |
| Call point | Select, defaults to next due | Yes |
| Call point clearly marked, unobstructed and undamaged? | Yes / No | Yes |
| Did the alarm go off? | Yes / No | Yes |
| Faults / anything unusual | Text | Required if any answer is No |
| Action taken | Text | No |

When the name and organisation are both known from sign-in, the form shows them as one line
("Recording as **Name**, Org") with a Change button, so most testers only answer the two checks.

Server-side validation of all of the above; the client is not trusted for identity or timestamp.

**Outcome** is derived server-side, not asked: **Pass** if the alarm went off; otherwise
**Fail**. A damaged or obstructed call point
with an otherwise good test is a Pass with a note, and still triggers the fault email.

### Logbook minimum

The record must always contain these, as separate columns in `Responses` (fire-safety logbook
guidance):

| Logbook item | Column(s) |
|---|---|
| Date and time | `Timestamp` (Europe/London) |
| Name of the person testing | `Name`, plus `Email` and `Organisation` |
| Location of the call point | `Call point no.` and `Call point location` (both written, so the row reads on its own) |
| Pass or fail | `Outcome` |
| Notes on faults or repairs | `Faults`, `Action taken` |

Plus the individual check answers and `Sign-in method`.

## The sheet

Lives in the **Health & Safety shared drive**. Referenced by `FIRE_TEST_SHEET_ID` (Secret
Manager), never by name or path.

| Tab | Contents | Edited by |
|---|---|---|
| `Responses` | One row per test, append-only | The site only |
| `Testers` | External allowlist | H&S lead |
| `Rota` | Which group looks after which call points: `Name`, `Email or Chat`, `Organisation`, `Call points` (`16, 21` or `All`), `Active` | H&S lead |
| `Settings` | `panel_code` (incl. the keypad hint), `alert_email`, `overdue_alert_days` (2) | H&S lead |
| `Summary` | Formulas: last tested per call point, next due, tests per month | — |

**Permissions:**
- Shared with the Meadowbrook domain as **Editor**, so any Workspace user can maintain `Testers`
  and `Settings` (they're entitled to see the panel code anyway).
- `Responses` is a **protected range**: editable only by the runtime service account and Michael,
  so the log can't be altered by accident. Everyone else in the domain can read it.
- External testers get no access to the sheet at all.

**Moving the sheet:** safe. Moves within Drive don't change the file ID. The runtime service
account must keep edit access: add it as a **member of the H&S shared drive** (Content manager)
rather than sharing the file, so access survives moves within that drive. After any move, the
first test submission confirms it still works.

**Durability:** also write each submission to Firestore (`fireAlarmTests`). If the Sheets append
fails, the Firestore row is kept, the tester sees a success message, and `it@` gets an alert. The
sheet is the readable log; Firestore means a Sheets outage or bad permission never loses a test.

## Emails (Brevo, templates in code like `06-emails.md`)

To `healthandsafety@meadowbrookdartington.org` (from `Settings.alert_email`):

1. **Fault reported**: sent immediately when any check is No. Includes the full entry, and leads
   with who tested (name in the subject and the first line).
2. **Test overdue**: daily Cloud Scheduler job (`/api/fire-test/cron/overdue`, `authoriseCron`).
   Tests are due on Fridays, and one test in a Monday-to-Sunday week covers that week's Friday. If
   there is none `overdue_alert_days` after the Friday (2: Sunday morning), send once for that
   Friday. A gap that goes on is therefore emailed about every Sunday. It says which call point and
   group are waiting, lists the last 5 tests (tester's name in bold, organisation, call point,
   Pass/Fail) and links to the page.
3. **Magic link** to external testers.

To the group on the `Rota` tab:

4. **Your turn** (rota reminder): the same daily job, on **Thursdays** only (09:00 London). DRA,
   Things Happen Here and Pizza Logica share one round robin of all 8 call points. The job works out
   the call point due on Friday, the same way the page does (longest since tested, from Firestore),
   and reminds the group whose `Call points` include it:
   - **DRA**: `Chat` in the email column. A plain-text post in the Facilities Google Chat space,
     asking people to react 🙋 (I'll do it) or ✅ (done). Sent by an incoming webhook
     (`FIRE_TEST_CHAT_WEBHOOK_URL`, a secret), the pattern `ttlock-calendar-integration` uses. If
     the webhook isn't set or fails, facilities@ is emailed instead, which reaches the same space.
     The post never has a sign-in link: the space signs in with Google.
   - **The businesses**: an email to each person, with their own sign-in link, single use, valid 7
     days (until the next reminder; an asked-for link is still 15 minutes). Being on the `Rota` does
     not let anyone in: the address must also be `Active` on `Testers`, checked when the link is
     sent and again when it's used. If it isn't, they get the reminder without a link and `it@` is
     told.

   A call point that isn't tested stays due, so the same group is reminded the next week. Nobody on
   the rota for it: it goes to `Settings.alert_email` instead, saying so. No reminder if the week
   already has a test. Each Friday is reminded about at most once (`fireTestState/rota`, with a send
   lease like the overdue email's). If nothing at all could be sent on Thursday, Friday's run tries
   once more, saying "today"; `it@` is told either way.

Failures sending any of these → `it@` as for bookings.

## Out of scope

- Monthly emergency-lighting test (same pattern later: add a "test type" field).
- Six-monthly contractor service certificates (upload to the same drive folder by hand).
- Re-keying the paper log (scan it and file it alongside).

## Insurance

Checked against the Aviva Commercial Combined schedule and wording (policy 100676176CCI,
2026-27), 14 Dec 2026: **no condition on fire alarm testing or how it's logged.** The only
fire-detection mention is keeping power to it if the building is unoccupied. The weekly test is
driven by fire safety law and the fire risk assessment, and the log above meets the usual
logbook contents. Re-check at each renewal.

The policy does have other weekly/periodic conditions that this same pattern could log later:
weekly playground inspection by a competent person (Public Liability condition), and Pizza
Logica's monthly extract-hood and six-monthly duct cleaning (Cooking Equipment condition).

## Open questions

None outstanding.

## Acceptance criteria

- [ ] Signed-out `/fire-alarm-test` shows no steps, video, code or test history
- [ ] Workspace sign-in works for any `@meadowbrookdartington.org` account; any other Google
      account is refused
- [ ] Magic link sends only to `Active` addresses on `Testers`; same response either way; link
      is single-use and expires after 15 min
- [ ] Setting a tester to `Active = FALSE` locks out their existing session on the next request
- [ ] Panel code appears only on the signed-in page; `grep` of the repo finds it nowhere
- [ ] Signed-in page shows the last 5 tests; external testers don't see tester names
- [ ] Every `Responses` row has date/time, name, call point no. and location, Outcome, and notes columns
- [ ] A domain user who isn't Michael can edit `Testers` but not `Responses`
- [ ] Submission writes to Firestore and the sheet, with email from the session, not the form
- [ ] A "No" answer emails healthandsafety@ within a minute
- [ ] Overdue email sends 2 days after a Friday with no test that week, and not before
- [ ] Thursday reminder reaches only the group whose call point is due: Chat for DRA, email with a sign-in link for the businesses
- [ ] Moving the sheet within the H&S shared drive doesn't break submissions
- [ ] QR sign printed and fixed by the main panel
- [ ] Magic-link path tested end to end with Michael's personal email
- [ ] One real Friday test logged end to end, including one by a Things Happen Here tester
