# 01 — Meadowbrook community survey (the pool survey)

The Pool Refurbishment Working Group's research plan ("DRA Community Mapping", Dec 2026)
needs a survey that does two things:

1. **Evidence Meadowbrook's existing reach**: who visits, from where, how often, and what for.
2. **Size the pool's potential**: who swims now and where, and who would use a pool here,
   telling apart people who are merely interested from likely regular users.

Results go to funders as maps and summaries, with an earlier data cut for a National Lottery
bid. The survey runs through the Our Dartington spring issue (copy due 5 Feb 2027, published
5 Mar 2027), then closes.

It's built into the site rather than as a Google Form so it looks and feels like the pool
project and is easy to share, while responses still end up in a Google Sheet the group can
work in.

## v2: after the Totnes Town Council clerk's input (18 Dec 2026)

Bex's marked-up copy of the preview, with the clerk's advice, asked for:

| Ask | Built |
|---|---|
| Frame it as mapping users, not a pool design consultation | Retitled **Meadowbrook community survey**; heading "Do you know Meadowbrook? Do you enjoy swimming? Help us!"; purpose first, pool background second; "show funders **who visits Meadowbrook** and what the pool would mean" |
| Keep the full postcode, to map pockets of deprivation (Bridgetown) | **Full postcode in, area out** (below). The full postcode is never stored. |
| Q7: pick from named pools instead of typing | Totnes Pavilions, Kingsbridge LC, Dartmouth LC, Ashburton / Bovey Tracey / Buckfastleigh / Dartmouth / Salcombe outdoor pools, Devon Hills, river, sea, holiday, "another pool or somewhere else" (text) |
| Frequencies per person, not per household (Q5, Q8, Q12) | Q3 is now **who lives in your household** (adults incl. you, and four child bands). Visit, swim and new-pool frequency are asked **per person**, one dropdown each. The old "who would use it" question is answered by those rows and is gone. A **People** tab in the sheet has one row per person. |
| Delete the barriers question | Removed. |
| "Stronger the **funding** case" | Done. |

### Full postcode -> area and deprivation

`lib/pool-survey/area.ts`. At submission the full postcode is looked up once on postcodes.io
(`/postcodes/{pc}`) for its 2021 **LSOA** (Lower Layer Super Output Area, ~1,500 people). The
LSOA's **IMD 2025 decile** comes from `src/data/imd2025-deciles.json`, built from MHCLG's
*English indices of deprivation 2025, File 1* by `scripts/build-imd-deciles.py` (33,755 LSOAs).
Stored: postcode sector, district, LSOA code and name, decile. **Not** stored or logged: the
full postcode.

- Unknown postcode (postcodes.io 404): sent back to be checked (almost always a typo).
- postcodes.io down or slow (3 s): saved without the area rather than lost.
- An LSOA is too big to identify a household with an age band, so the page can still say
  "anonymous" and the privacy policy stays true. A full postcode (~15 households) could not.

### Local areas on the results map

The map has two views: **postcode sectors** (circles, as before) and **local areas** (LSOAs,
shaded by count for the chosen layer, with counts). Either view can outline England's 30% most
deprived areas (IMD 2025 deciles 1–3). LSOAs are finer than sectors in towns (Totnes has five
in TQ9 5) and coarser in the countryside, so the two views complement each other.

The shapes are `public/data/lsoa-south-devon.geojson` (293 LSOAs within 30 km of Meadowbrook,
~250 KB, fetched only when needed), built by `scripts/build-lsoa-areas.py` from an extract of
the ONS **National Statistics Postcode Lookup** (Nov 2026): each live postcode gets the land
nearest it (Voronoi, capped at 1.5 km), merged by LSOA, simplified to 25 m. Approximate edges,
no extra download. A response from an LSOA outside that area is listed under the map. Sample
data uses real LSOAs for each sector, weighted by their postcodes, with real deciles.

The results page adds a deprivation chart, a "from England's 30% most deprived areas" tile, and
a map layer for it. v1 test responses (preview only) are left out and counted separately.

## Where things are

| What | Where |
|---|---|
| Survey | `/pool-survey`. Not in the nav, `noindex`. Linked from a call to action at the top of `/facilities/pool` (`?src=pool-page`). |
| Thank-you | `/pool-survey/thank-you`: share the survey, donate, get involved, DRA social, updates, socials, back to the pool page |
| Questions and options | `src/lib/pool-survey/questions.ts`. The page, the API and the sheet headings all read from it. |
| Validation and skip logic | `src/lib/pool-survey/validate.ts` (pure, tested) |
| Sheet row | `src/lib/pool-survey/sheet-row.ts` (column order pinned by a test) |
| Store | Firestore `poolSurveyResponses/{PS-XXXXXX}`, same database and identity as bookings |
| Area lookup | `src/lib/pool-survey/area.ts`, with `src/data/imd2025-deciles.json` |
| Sheet sync | `src/lib/pool-survey/sheets.ts` |
| API | `POST /api/pool-survey`, `POST /api/pool-survey/cron/sync` |
| Tests | `test/pool-survey.test.ts` |

## Results page: `/admin/pool-survey`

For the working group, behind the admin Google sign-in.

- **Who:** `POOL_SURVEY_ADMIN_EMAILS` (a repo variable, passed by `deploy.yml`) for pool group members, plus anyone on the bookings or Gift Aid lists. Pool-group-only people land here after signing in. Linked from the bookings and Gift Aid admin headers.
- **Headline tiles:** responses, % visiting Meadowbrook now, % who'd definitely/probably use a pool, likely regulars, households with children, non-swimmers.
- **Map:** one circle per postcode sector, sized by count (area proportional, all layers on the same scale, so they're comparable). Layers: all responses / visit Meadowbrook now (existing catchment) / would use the pool / likely regulars (potential catchment), plus a table of every sector.
  - Positions come from postcodes.io (ONS open data, no key): the average of the sector's postcodes, falling back to the district centre (drawn dashed, marked approximate). Each sector is looked up once and cached in Firestore (`postcodeSectorCentroids`). Map tiles are OpenStreetMap, as on the leaflet page.
- **Charts:** every question, each with its own base (e.g. swim frequency is out of people who swim), plus where the link came from (`?src=`).
- **Comments and "other" answers**, newest first.
- **Date filter** (from/to, London days, inclusive) for data cuts such as the lottery deadline.
- **Previews and local development:** admin sign-in doesn't work there, and the database holds only test answers, so the page opens without signing in, with a banner, and `?sample=1` shows 180 made-up responses (`lib/pool-survey/sample.ts`). Both are build-time checks; production always requires sign-in (pinned by a test).

## v1: changes from the draft in the research plan (some since superseded by v2, above)

| Draft | Built | Why |
|---|---|---|
| Q1: first part of postcode (TQ9) | **Postcode sector** (TQ9 6). People can type their full postcode; only the sector is kept, client and server side, and the page shows "We'll keep: TQ9 6". | TQ9 covers Totnes, Dartington and most of the villages, so the catchment map would be one blob. A sector is a few hundred to a few thousand households: still anonymous, but mappable. The district is stored too. |
| Q5–6 for everyone | Only if Q4 = Yes | Skip logic |
| Q8–9 for everyone | Skipped if "I don't currently swim" | Skip logic |
| Q10: Definitely / Probably / Possibly / Definitely not | Adds **Probably not** | Balanced scale, so "interest" vs "likely user" isn't skewed |
| Q11: no option for a single person | Adds **Me** and **No one in my household** | Someone on their own ticks "Me" (= just me); "Me" alongside children shows whether the adult would swim too. "No one" skips Q12–13. |
| Q12: "you" / "household" | **Household**, with a hint on how to count | One unit, so the frequency figures can be added up |
| (none) | **New Q14: what might stop you** (price, opening times, part-year opening, getting there/parking, changing, accessibility, confidence, nothing) | Shows funders the group has thought about actual uptake, not just interest. It also feeds the business plan (pricing, season, changing) and lets the analysis focus on the barriers of "possibly" respondents, the ones the project can most likely win over. |
| Intro with funding figures and PV detail | Short, date-free intro that links to the pool page for progress | Survives months of running and figures changing. The pool page is where progress is kept up to date. |
| Under-18s | Allowed. A note appears if "Under 18" is picked: under-13s should ask a parent or carer to help. | No names or contact details are collected, so there is no consent-to-processing issue, but a parent nearby is good practice. |
| — | Optional `?src=` on links (e.g. `?src=ptfa`, `?src=qr-market`), recorded per response | Shows which channels actually reach people |
| — | "Likely regular" column: Yes if Q10 is definitely/probably **and** household weekly or more | The research plan's "distinguish interest from likely regular users", ready to filter |

## Behaviour

- **Steps.** Five short steps with a lane-rope progress bar and the life ring moving along it.
  Required answers are checked per step. Without JavaScript every question shows and the form
  posts normally (works on the live site; previews only accept the JavaScript path, because
  Astro's origin check only lists the production hostnames).
- **Skip logic runs twice.** Hidden questions are disabled in the browser, so nothing is sent.
  The server also drops any answer to a question that should have been skipped, so a changed
  mind never leaves contradictory answers in the sheet.
- **Exclusive options.** "I don't currently swim", "No one in my household" and "Nothing, we'd
  definitely use it" clear the other ticks, and the other ticks clear them.
- **Spam.** Honeypot field, a minimum of 4 seconds to fill in, and 60 responses per address per
  hour (high on purpose: a market stall or after-school session may put a queue through one
  tablet). Bots are told it worked.
- **Closing.** Set `CLOSES_AT` in `questions.ts`. After that the page says the survey has closed
  and the API refuses responses. No code change is needed for a data cut (the lottery
  deadline): filter the sheet on **Submitted**.

## Storage and the sheet

Same pattern as Gift Aid (`spec/gift-aid/01`), simplified because survey rows never change
after they're written:

1. The response is written to Firestore with `sheetPending: true`. If that fails, the person
   is asked to try again.
2. It is appended to the sheet straight away, before the reply (Cloud Run throttles the CPU
   after a response is sent).
   - An empty tab gets its header row first.
   - The ID column is read first. A row already there isn't appended again (no idempotent
     append in the Sheets API).
   - A 2-minute lease on the record stops two syncs racing.
   - Every free-text cell is prefixed with `'`, so a comment like `=IMPORTXML(…)` stays text.
3. If the sheet is down, the response stays pending. The next successful submission sweeps up
   to 10 pending responses, and `/api/pool-survey/cron/sync` sends the rest hourly.

| | Sheet | Shared with (Editor) |
|---|---|---|
| Production | [Pool survey responses](https://docs.google.com/spreadsheets/d/1ce186U-dVmCPOQqLcAkXtftIcxxg3SYzII0E9yfT9Rw) | Cloud Run runtime SA, `589136616970-compute@developer.gserviceaccount.com` (as for the leaflet sheet) |
| PR previews | [Pool survey responses (PREVIEW TEST)](https://docs.google.com/spreadsheets/d/1pWTMx0y_hSyfZrpl1duKt3DySO5mJSNdv6sC_6GEts8) | `site-preview-runtime@meadowbrookdartington.iam.gserviceaccount.com` |

Both live in the same Drive folder as the Gift Aid register. Tabs: **Responses** (one row per response) and **People** (one row per person, with the area repeated, for pivots). Each tab is checked for the ID and appended independently; a response is synced once both have it. The test sheet also keeps the v1 test rows on **Responses (v1 tests)**.
`POOL_SURVEY_SHEET_ID` is set by `deploy.yml` and `preview.yml`. Unset, sync is off and
responses wait in Firestore.

**Why not a dedicated service account, as Gift Aid has?** Gift Aid rows hold home addresses.
Survey rows are anonymous (postcode sector, age band, ticked options). The runtime identity
already writes the leaflet sheet; the same arrangement is proportionate here.

The group can add their own columns, charts and pivot tables to the **right** of the data or
on other tabs. Appends never insert rows, so nothing they build moves.

### Human setup

```bash
# 1. Share the sheets (Drive UI is fine): Editor for the identities in the table above.

# 2. Hourly backstop sync (optional but recommended), as for Gift Aid:
gcloud scheduler jobs create http pool-survey-sync --project=meadowbrook-booking \
  --location=europe-west2 --schedule="17 * * * *" --time-zone="Europe/London" \
  --uri="https://meadowbrookdartington.org/api/pool-survey/cron/sync" --http-method=POST \
  --headers=Origin=https://meadowbrookdartington.org \
  --oidc-service-account-email=booking-scheduler@meadowbrook-booking.iam.gserviceaccount.com \
  --oidc-token-audience="https://meadowbrookdartington.org/api/pool-survey/cron/sync"
```

## Retention

Responses are anonymous research data. Proposed: keep the Firestore copy until the funding
applications it supports are decided, and **no later than 31 December 2028**, then delete
the collection. The sheet stays with the working group as the research record. Nothing is
automated; it's a single collection delete.

## Privacy policy

Applied to the live Google Doc behind `/privacy` on 10 Dec 2026 ("Last updated" bumped):
sections 2, 3, 4, 5, 7, 11 and 12. What was added, roughly:

### Section 2: What we collect

> **Surveys.** From time to time we run surveys, such as our community survey about the
> swimming pool. These are anonymous: we don't ask for your name or contact details. We
> collect your answers and, where a survey asks, the first part of your postcode and the
> first number after the space (for example TQ9 6), never your full postcode.

### Section 4: How we use it

> **To plan and fund our facilities.** We use survey answers to understand how Meadowbrook
> is used and what local people need, and we share summaries, charts and maps (never
> individual answers) with funders and partners when we apply for grants.

### Section 7: Retention

> **Surveys.** We keep survey answers for as long as we need them for the project they
> support, including any funding applications, and then delete them.

### Section 12: Legal basis

> - **For our legitimate interests**: running surveys to plan our facilities and support
>   funding applications.

(Survey answers that can't identify anyone aren't personal data, but a free-text comment
could, so the policy should cover them.)
