---
title: Concept2 Logbook Integration
description: Import your RowErg, SkiErg, BikeErg and on-water results from the Concept2 Logbook, with stroke data, splits and intervals.
---

The [Concept2 Logbook](https://log.concept2.com) is the recommended activity source for Coach Row. Every piece you save from a PM5 (directly, through ErgData, or entered by hand) lands in the Logbook, and Coach Row imports it with splits, stroke rate and intervals.

## Setup Guide

Coach Row connects with your **personal Logbook token**, not an OAuth login.

1. Sign in to the [Concept2 Logbook](https://log.concept2.com) and open **Edit Profile → Applications**.
2. Under **Concept2 Logbook API integration**, copy your personal token.
3. In Coach Row, open **Settings → Apps** and select **Connect** on the **Concept2 Logbook** card (it is also the featured provider during onboarding).
4. Paste the token and select **Connect**.

Coach Row checks the token with Concept2, saves it, and starts the first sync right away. The first sync imports the last 90 days.

::alert{type="warning"}
Treat the token like a password: anyone holding it can read your Logbook. If you think it leaked, generate a new one in the Logbook and reconnect.
::

## What gets imported

| Logbook type     | Coach Row workout type |
| ---------------- | ---------------------- |
| RowErg, on-water | Rowing                 |
| SkiErg           | NordicSki              |
| BikeErg          | Ride                   |

For each result Coach Row stores:

- **Summary**: time, distance, average split /500m, watts, stroke rate, calories and heart rate when recorded.
- **Streams**: when the result has stroke data, the stroke-by-stroke power, heart rate, cadence (spm) and pace. These drive the workout charts, the Power Curve and Pacing sections.
- **Intervals**: interval and split rows from the Logbook appear in the interval list on the workout page (time, distance, split, watts, HR, SPM). Click a row to see a chart of just that interval.
- **Title**: in PM5 style, for example `2000m`, `30:00`, `3x20:00/2:00r`, `8x500m/1:00r`. SkiErg and BikeErg pieces get a `SkiErg ` / `BikeErg ` prefix and water pieces `On-water `. If you rename a workout, later syncs keep your name.

Rowing numbers are shown as split /500m **and** watts, using the Concept2 formula `watts = 2.80 / (split / 500)³`. For example, a 7:00.0 2k is a 1:45.0 /500m average, which is 302 W. Watts are derived from pace for RowErg and SkiErg only.

## Sync behaviour

- Coach Row syncs automatically when you open the app and every few minutes while it is open. Use **Sync Now** on the Concept2 card for an immediate sync.
- Results that were already imported only get their description and raw data refreshed. Streams are not downloaded again.
- New rowing results also refresh the progress of your active [rowing goals](/documentation/athletes/goals-events).

## Strava duplicates

If Concept2 also posts your workouts to Strava, the same piece arrives twice. Coach Row runs duplicate detection after each Concept2 import; review any remaining pairs in [Duplicate Workouts & Versions](/documentation/athletes/duplicate-workouts) and keep the Concept2 version as primary, since it carries the stroke data and intervals.

## Troubleshooting

### "Failed to connect to Concept2"

The token was rejected. Copy it again from **Edit Profile → Applications** without leading or trailing spaces, and make sure you copied the token itself, not the application name.

### A result has no charts

Only results with stroke data get streams. Results typed in by hand, or from an older monitor that did not save stroke data, show the summary and splits only.

### Intervals look like one long block

Interval rows come from the Logbook. Check that the piece was set up as an interval workout on the PM5. A "Just Row" or single-distance piece shows its splits instead of work/rest intervals.

### Power values look wrong

In the Logbook's stroke data, the first stroke after a rest can carry an unrealistic power spike. Coach Row replaces strokes above 2000 W before saving the streams, so peak watts reflect real strokes.

## Related guides

- [Activities & Workout Analysis](/documentation/athletes/activities-workouts)
- [Sport Profiles, Thresholds & Zones](/documentation/athletes/settings/sport-profiles)
- [Goals & Events](/documentation/athletes/goals-events)
- [Connected Apps & Sync Settings](/documentation/athletes/settings/apps-sync)
