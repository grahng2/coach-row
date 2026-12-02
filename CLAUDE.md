# CLAUDE.md

Claude, please refer to **[AGENTS.md](./AGENTS.md)** and **[docs/04-guides/issue-management.md](./docs/04-guides/issue-management.md)** for the primary repository context, architecture, commands, operational rules, and Linear issue management standards.

This file (CLAUDE.md) is an entry point to ensure you find the centralized instructions.

## Local development notes

- **Background jobs without Trigger.dev:** `getTaskDriver()` picks Trigger.dev whenever `TRIGGER_SECRET_KEY` is set, including the `.env.example` placeholder, and every sync then fails with "Failed to trigger sync: Invalid API key". Locally, set `TASK_QUEUE_DRIVER=redis` and run `pnpm dev:worker` alongside `pnpm dev`.
- **`NUXT_PUBLIC_SITE_URL` must not end with `/`.** About 250 call sites build `${siteUrl}/api/...`, and a trailing slash breaks OAuth callbacks (e.g. Strava → `//api/integrations/strava/callback` 404). Nuxt applies this env var at runtime as-is, so fix the value, not `nuxt.config.ts`.
- **Login bypass:** `AUTH_BYPASS_USER=<email of an existing user>` auto-signs-in on every request (`server/plugins/auth-bypass.ts`). Ignored when `E2E_MODE=true`.
- **Fresh local database:** run `pnpm exec prisma migrate deploy` before creating users. A new `watts-postgres` volume has no tables.

## Garmin Personal API integration (`garmin_personal`)

A separate provider from the partner OAuth `garmin` integration. It uses Garmin's self-service Personal API key: single-user, pull-only, no webhooks.

- `server/utils/garmin-personal.ts`: token exchange (`POST personal.connectapi.garmin.com/.../personal-api-key/token` with `Authorization: ApiKey <key>`, returns a JWT valid ~24h, no refresh tokens), activity list, FIT download (ZIP, unpacked by the built-in `extractFitFromZip`), and wellness fetch/merge. Endpoints mirror Garmin's reference client `github.com/garmin/connect-personal-api-python`. Responses use Garmin Connect's own JSON, **not** the partner Health/Activity API shapes, so `garminService` converters don't apply.
- Storage: `Integration.refreshToken` = the API key, `accessToken` = bearer JWT, `expiresAt` = JWT `exp`. Re-exchanged within 1h of expiry.
- `trigger/ingest-garmin-personal.ts` (task `ingest-garmin-personal`): activities from `startDate` (default sync window 90 days) are imported via FIT as `source: 'garmin'`, `externalId: activityId`, reusing `GarminService.ingestFitArtifactsForWorkout`. Wellness (sleep, HRV, resting HR, steps, stress) covers the full window on the first sync (`initialSyncCompleted=false`) and the last 28 days afterwards. Range endpoints are fetched in 28-day chunks; results are merged per date, days with only placeholders are dropped, and Garmin's stress `-1` means no data and written with `wellnessRepository.upsert(..., 'garmin')`. Raw payloads go in `rawJson.garminPersonal`.
- Wiring: `server/api/integrations/garmin_personal.post.ts` (validates key with Garmin, then saves it), `garmin_personal/disconnect.delete.ts`, `sync.post.ts` provider list, `cli/worker/task-handler-loader.ts`, `server/utils/task-manifest.json`, the provider sets in `integration-settings.ts` and `onboarding-status.ts`, the card in `ConnectedApps.vue` + `settings/apps.vue`, and the page `app/pages/connect-garmin-personal.vue`.
- Verified live (2026-12-02): activities + FIT streams (stored in `WorkoutStreamV2`, not `WorkoutStream`), steps, stress and resting HR. Sleep and HRV mapping is still unverified: the test account had no sleep/HRV data (`dailySleep` returns an all-null flat DTO; HRV range returns 204). Not imported: Body Battery, VO2 max, weight.
- Tests: `tests/unit/server/utils/garmin-personal.test.ts`. Adding a trigger task also means bumping the count in `tests/unit/server/utils/task-handler-loader.test.ts`.

## Rowing-first rebuild (in progress)

Decisions (2026-12-02): rowing-first (other sports keep working), both erg and on-water. Phases: 1) rowing metrics ✅, 2) rowing zones ✅, 3) rowing AI coach prompts (workout analysis ✅; athlete profile pending), 4) Concept2 Logbook sync. Also added: rowing test scores ✅.

- `shared/rowing.ts`: `isRowingWorkoutType` (strict pattern, so "Throwing" doesn't match), `speedToSplit`, `averageSplit`, Concept2 power↔split (`watts = 2.80 / (split/500)^3`), `formatSplit` (PM5 style `1:45.0 /500m`). Tests: `shared/rowing.test.ts`.
- Workout detail (`app/pages/workouts/[id]/index.vue`): rowing shows a Split /500m hero tile, cadence labelled SPM, and the velocity stream is labelled Split. `StreamChartModal.vue` plots velocity as split (s/500m, clamped at 5:00), and the average split is computed from the mean speed, with Best/Slowest instead of Min/Max.

- **Rowing zones** (`shared/rowing.ts`): bands Recovery/UT2/UT1/AT/TR/AN from the Interactive 2000m Programme (as in github.com/guyru/calculators). Power upper bounds are 45/60/70/80/105% of 2k average watts; HR upper bounds are 65/70/80/85/95% of heart-rate reserve (Karvonen). `rowingPowerZones`/`rowingHrZones` produce contiguous integer bands in the normal `{name,min,max}` zone format stored in `SportSettings.powerZones/hrZones`.
- The 2k test time is stored in `SportSettings.zoneConfiguration.rowing2kSec` (no schema change) and edited via the "2k test time" card in `SportSettings.vue`, shown for profiles whose `types` include rowing. Rowing profiles recalculate zones with rowing bands, and resting-HR edits trigger an HR recalculation.
- `athleteMetricsService.applyThresholdRecommendation` uses `withRowingZones` so FTP/LTHR/max-HR recommendations never overwrite a rowing profile's zones with cycling zones (power zones untouched; HR rebuilt via Karvonen when resting HR is known). FTP stays a separate field (used for TSS).

- **Rowing AI coach (workout analysis):** `server/utils/rowing-coach-context.ts` provides `ROWING_COACH_GUIDANCE` (splits, stroke rate as spm, typical rate caps UT2 18–20 … AN 34+, erg vs water, 2k/6k benchmarks) and `buildRowingMetricsSection` (split, rate, distance per stroke, power vs 2k with band, Paul's-Law 6k/distance predictions; numbers computed in code). Wired into `workout-analysis-prompt.ts` (coach persona "rowing coach", rowing guidance, cadence relevant, section before Power Metrics; 2k from `sportSettings.zoneConfiguration.rowing2kSec`). `resolveCadenceUnit` returns `spm` for rowing. Tests: `tests/unit/server/utils/rowing-coach-context.test.ts`.
- **Rowing test scores:** stored as `MetricHistory` rows with `type` `ROWING_TEST_{500M,1K,2K,5K,6K,10K,30MIN,60MIN}` (`ROWING_TESTS` in `shared/rowing.ts`; value = seconds for distance tests, metres for timed tests; `source: MANUAL`; stroke rate is put in `notes` as `r32`). Service `server/utils/services/rowingTestService.ts`; API `GET/POST /api/performance/rowing-tests`, `DELETE /api/performance/rowing-tests/:id` (POST rejects splits outside 1:00–4:00/500m). The newest 2k updates every rowing sport profile's `rowing2kSec` + power zones. Page `app/pages/performance/tests.vue` (linked from the Performance header "Tests" button). Tests: `tests/unit/server/utils/rowingTestService.test.ts`.
- Chat agent: the chat already has ~90 tools (`server/utils/ai-tools/*`) with an optional approval flow (`aiRequireToolApproval`). The chat file picker (`ChatInput.vue`) accepts only image/video, not PDF.

## Branding: Coach Row (red/orange)

- Display name "Coach Watts"/"Coach Wattz" → "Coach Row" in app, server, shared, trigger, cli, content, tests, `public/manifest.json`. **Not** renamed: the `coachwatts.com` domain, emails, identifiers (`CoachWatts*` components, `coach_wattz_*` cookies, `COACH_WATTZ` workoutProvider), stored values.
- Colors: `app.config.ts` `primary: 'orange'`; landing tokens (`tokens.css`, `main.css` oklch hue 155→45); brand hex greens → orange (`#00dc82→#fb923c`, `#00c16a→#f97316`, `#00a155→#ea580c`), including emails (snapshots updated). Hard-coded Tailwind green/blue classes were deliberately **kept**, because 57+ components use green/orange/red as good/caution/bad traffic lights and blue as info, and a blanket swap made good = caution.
- Images: logo/icons/favicon recolored by hue shift; wordmark `public/media/coach_watts_text_cropped.webp` (filename kept) and `logo_with_text_cropped.webp` / `images/og-image.png` regenerated with "COACH ROW" (Pillow, Impact font). The shield still shows a **cyclist**; a rowing logo needs a designer.
- `tests/unit/app/stores/coaching.test.ts` fails (9 tests) on Node 26 because `localStorage` is undefined. This predates these changes.
- After Nuxt-dev restarts, `pnpm typecheck:app` may report bogus "Cannot find name useToast" errors; run `pnpm typecheck:prepare` first.
