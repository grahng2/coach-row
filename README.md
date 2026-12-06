# Run Coach Row on your computer

Coach Row runs from one folder. No Docker or cloud account needed; all your data stays in the folder.

## 1. Install

1. Install **Node.js 24 (LTS)** from [nodejs.org](https://nodejs.org). pnpm comes with Node 24 (the start script turns it on with `corepack enable`). Node 25 and newer no longer include it: run `npm install -g pnpm` once.
2. Get the app folder: `git clone https://github.com/grahng2/coach-row.git` (the repo is private, so you need an invite), or copy the folder from someone who has it.

## 2. Add your keys

Copy `.env.example` to `.env` in the folder and fill in:

- **Required:** `GEMINI_API_KEY`, a Google AI (Gemini) key from [aistudio.google.com](https://aistudio.google.com/apikey). The AI coach needs it.
- **Optional:** `STRAVA_CLIENT_ID`/`STRAVA_CLIENT_SECRET` (Strava), `OURA_CLIENT_ID`/`OURA_CLIENT_SECRET` (Oura).
- **Concept2 Logbook and Garmin (personal API key)** need nothing in `.env`: paste their keys in the app under **Settings → Apps**.
- **Strava/Oura apps:** set the callback (redirect) URL to `http://localhost:3099/api/integrations/<provider>/callback`, e.g. `.../strava/callback` (use your `COACH_PORT` if you changed it).

## 3. Start

Double-click **`start.command`** (Mac) or **`start.bat`** (Windows). Or in a terminal: `pnpm local:start`.

The first start installs the app and downloads a ready-made build from GitHub (Intel Macs (x64) with Node 24 only; Apple-silicon Macs build locally; needs the [GitHub CLI](https://cli.github.com) logged in with `gh auth login` to an account with access to the private repo). Otherwise it builds the app itself, which takes ~3 minutes and up to ~8 GB of memory. Later starts are quick. The app opens at <http://localhost:3099> and signs you in automatically (it only accepts connections from this computer). Keep the window open while you use it; press Ctrl-C or close the window to stop. On Mac/Linux, starting (app or dev) first stops a Coach Row already running from this folder; set `COACH_KEEP_RUNNING=1` to keep it.

- Login is automatic: there is one local user, and the app only listens on this computer (127.0.0.1).
- Coming from the old Docker setup? Run `pnpm local:import-docker` **before** the first start. The first start creates a default user (`me@coach.local`) in an empty database, and after that the import needs `--force`.
- Developing (hot reload): double-click **`start-dev.command`** / **`start-dev.bat`**, or `pnpm local:dev`. It runs `nuxt dev` on the same `data/` database as the app, with no Docker or Redis, on port 3099 (3100 if 3099 is busy). It stops the app if it's running from this folder (unless `COACH_KEEP_RUNNING=1`).
- Developers: `pnpm dev` also uses port 3099. To run both, start the app with another port and keep dev running, e.g. `COACH_KEEP_RUNNING=1 COACH_PORT=3100 pnpm local:start`. Don't run `start` or `build` while `pnpm dev` runs from the same folder: the build rewrites `.nuxt`.

## 4. Update

Stop the app, then double-click **`update.command`** / **`update.bat`** (runs `git pull` and `pnpm install`). The next start downloads the new build from GitHub, or builds it (~3 min) if none is available yet (GitHub needs a few minutes after each change to make one).

The start scripts also check GitHub for updates on every start and ask before installing them (skipped if you have local changes or are offline). Set `COACH_NO_UPDATE_CHECK=1` to turn this off. Set `COACH_NO_PREBUILT=1` to always build locally instead of downloading.

## 5. Backup and restore

- Backup: `pnpm local:backup` saves the database to `data/backups/`.
- Restore: stop the app, then `pnpm local:restore data/backups/<file>.dump`.
- Coming from the old Docker setup: `pnpm local:import-docker` copies that database in (run it before the first start, see above).
- Backup and restore need the PostgreSQL 16 client tools (`pg_dump`/`pg_restore`) on your PATH, or `COACH_PG_BIN` pointing to their folder, or Docker Desktop running. Without them, `backup` saves a copy of the data folder instead, which only restores on the same OS and CPU type.

## 6. Move to another computer

Stop the app first.

- **Same OS and CPU type** (e.g. Mac to Mac with Apple chip): copy the whole folder and start it.
- **Different OS or CPU** (e.g. Mac to Windows): run `pnpm local:backup`, copy the folder, then on the new computer run `pnpm install`, `pnpm local:restore data/backups/<file>.dump`, and start.

## Where your data lives

Everything is in the `data/` folder: `data/postgres` (database), `data/uploads` (photos and files), `data/backups`, and `data/secrets.json` (generated login secrets). Your API keys are in `.env`. Both are kept out of git, so back them up yourself.

---

# Coach Watts

<div align="center">
  <p align="center">
    <strong>Your Open Source AI-Powered Endurance Coach</strong>
  </p>

  <p align="center">
    <a href="https://nuxt.com"><img src="https://img.shields.io/badge/Nuxt-4.2-00DC82?style=flat-square&logo=nuxt.js&logoColor=white" alt="Nuxt 4" /></a>
    <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-5.0-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" /></a>
    <a href="https://trigger.dev"><img src="https://img.shields.io/badge/Trigger.dev-Background_Jobs-4F46E5?style=flat-square" alt="Trigger.dev" /></a>
    <a href="https://ai.google.dev/"><img src="https://img.shields.io/badge/Gemini-AI-8E75B2?style=flat-square" alt="Google Gemini" /></a>
    <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-blue.svg?style=flat-square" alt="License" /></a>
  </p>

  <p align="center">
    <a href="#key-features">Key Features</a> •
    <a href="#quick-start">Quick Start</a> •
    <a href="#integrations">Integrations</a> •
    <a href="./docs/INDEX.md">Documentation</a> •
    <a href="./public/content/releases">Release Notes</a> •
    <a href="./ACKNOWLEDGEMENTS.md">Acknowledgements</a>
  </p>
</div>

---

## 🚀 Overview

**Coach Watts** is a comprehensive, self-hosted endurance coaching platform designed for cyclists, runners, and triathletes. It acts as your "Digital Twin," aggregating data from your favorite fitness platforms and using **Google Gemini AI** to provide professional-level analysis, personalized training plans, and daily recommendations.

Unlike static dashboards, Coach Watts understands context—analyzing not just your power numbers, but your recovery, sleep, nutrition, and life stress to guide you toward peak performance.

<p align="center">
  <img src="docs/assets/images/dashboard_full.png" alt="Coach Watts Dashboard" width="100%">
</p>

## ✨ Key Features

- **🔗 Unified Data Hub:** Syncs automatically with multiple fitness platforms to create a 360° view of your athlete profile.
- **🤖 AI Coach:**
  - **Workout Analysis:** Detailed breakdown of every session with execution scores.
  - **Daily Recommendations:** Smart suggestions ("Push hard" vs "Rest") based on HRV and sleep.
  - **Interactive Chat:** High-performance AI SDK v5 powered chat for data-backed answers to your training questions.
- **📈 Advanced Analytics:** Track Fitness (CTL), Fatigue (ATL), Form (TSB), and Power Curves with intuitive visualizations.
- **🥗 Nutrition Tracking:** Metabolic fueling logic (Eco/Steady/Performance) based on training intensity.
- **📅 Smart Planning:** Generate adaptive training plans that fit your schedule and goals.
- **🌍 Global Localization:** Fully localized platform supporting over 10 languages with smart timezone handling.
- **📢 System Messages:** Stay informed with important updates and coaching alerts directly in your dashboard.

## 🖼️ Visual Tour

|                                  **Performance Analytics**                                   |                                  **Training Calendar**                                  |
| :------------------------------------------------------------------------------------------: | :-------------------------------------------------------------------------------------: |
| <img src="docs/assets/images/performance_full.png" alt="Performance Analytics" width="100%"> | <img src="docs/assets/images/activities_full.png" alt="Activity Calendar" width="100%"> |

|                                 **AI Workout Analysis**                                  |                             **Adaptive Planning**                             |
| :--------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------: |
| <img src="docs/assets/images/workout_detail_complex.png" alt="AI Analysis" width="100%"> | <img src="docs/assets/images/plan_full.png" alt="Training Plan" width="100%"> |

|                                     **Planned Workouts**                                     |                               **AI Coach Settings**                                |
| :------------------------------------------------------------------------------------------: | :--------------------------------------------------------------------------------: |
| <img src="docs/assets/images/planned_workout_detail.png" alt="Planned Workout" width="100%"> | <img src="docs/assets/images/ai_settings_full.png" alt="AI Settings" width="100%"> |

## 🔌 Integrations

Coach Watts connects with your favorite endurance and wellness platforms:

| Platform          | Features Synced                                    |
| ----------------- | -------------------------------------------------- |
| **Intervals.icu** | Workouts, Calendar, Power Metrics, Wellness/Weight |
| **Strava**        | Activity Data, GPS Streams, Heart Rate             |
| **Whoop**         | Recovery, HRV, Sleep, Strain                       |
| **Oura**          | Readiness, Sleep, HRV, SpO2, Stress, VO2 Max       |
| **Withings**      | Body Composition (Weight, Fat %), Sleep, Wellness  |
| **Garmin**        | Activity Data, Wellness, Health Metrics            |
| **Wahoo**         | Activity Data, Workouts                            |
| **Polar**         | Training Sessions, Wellness, Recovery              |
| **Yazio**         | Nutrition Logs, Macros, Hydration                  |
| **Hevy**          | Strength Training, Exercises, Sets & Reps          |
| **Fitbit**        | Steps, Sleep, Activity, Heart Rate                 |
| **Rouvy**         | Indoor Cycling Workouts                            |
| **Ultrahuman**    | CGM Data, Glucose Monitoring                       |
| **Telegram**      | AI Coaching via Chat, Notifications                |

## 🌍 Localization

Coach Watts is built for the global endurance community. We currently support:

- **English** (en), **German** (de), **Spanish** (es), **French** (fr)
- **Hungarian** (hu), **Italian** (it), **Japanese** (ja), **Dutch** (nl)
- **Russian** (ru), **Chinese** (zh)

We use **Tolgee** for managing translations. If you'd like to help translate Coach Watts into your language, please join our [Discord](https://discord.gg/dPYkzg49T9)!

## ⚡ Quick Start

### Prerequisites

- Node.js 24 (Active LTS — see `.nvmrc`)
- Docker (for PostgreSQL)
- Google Cloud Account (for Auth & Gemini API)

### 1. Clone & Install

```bash
git clone git@github.com:hdkiller/coach.git
cd coach
cp .env.example .env
pnpm install
```

### 2. Start Database

```bash
docker-compose up -d
# Starts PostgreSQL on port 5439
```

> **Note for MacOS users:** Ensure Docker Desktop is running (e.g. open Docker.app via Spotlight).

### 3. Configure Environment

Edit the `.env` file to fill in your own API keys (see below):

```bash
vim .env # or on MacOS: open -a TextEdit .env
```

> **Note:** You will need API keys for Google (Auth & Gemini), and optionally Intervals.icu, Strava, etc. See [Getting Credentials](./docs/04-guides/implementation-guide.md#prerequisites).

### 4. Run Migrations

```bash
pnpm prisma:generate
npx prisma migrate dev
```

### 5. Launch Development Server

```bash
pnpm dev
```

Visit `http://localhost:3099` and log in!

### 🛠️ CLI Tools

Coach Watts includes a powerful CLI for administrative tasks:

```bash
# General help
pnpm cw:cli --help

# Monitor Trigger.dev status
pnpm cw:cli trigger list --prod

# Manage users and locations
pnpm cw:cli users location list-missing
```

## 📚 Documentation

We have extensive documentation available in the [`docs/`](./docs) directory:

- [**Architecture**](./docs/01-architecture/system-overview.md): System design and data flow.
- [**Database Schema**](./docs/01-architecture/database-schema.md): Detailed Prisma models.
- [**Timezone Handling**](./docs/04-guides/timezone-handling.md): How we manage global athlete data.
- [**Chat Development**](./docs/04-guides/chat-development.md): Strict AI SDK & Gemini sequencing rules.
- [**Release Notes**](./public/content/releases): Detailed change logs for each version.
- **Feature Guides**:
  - [AI Chat System](./docs/02-features/chat/overview.md)
  - [Nutrition Logic](./docs/02-features/nutrition/fueling-logic.md)
  - [Scoring System](./docs/02-features/analytics/scoring-system.md)
  - [Integration Guides](./docs/INDEX.md#03-integrations)

## 🤝 Contributing

We welcome contributions! Whether it's fixing bugs, improving documentation, or suggesting new features.

1. Fork the repo.
2. Create a branch from `develop` (`git checkout -b feature/amazing-feature develop`).
3. Commit your changes.
4. Push to the branch.
5. Open a Pull Request targeting the **`develop`** branch.

> **Note on Release Workflow:** All PRs are merged into `develop`. Releases and production deployments occur when `develop` is merged into `master`.

## 📄 License

Distributed under the Apache License 2.0. See [`LICENSE`](./LICENSE) for more information. Acknowledgements of third-party assets and contributors can be found in [`ACKNOWLEDGEMENTS.md`](./ACKNOWLEDGEMENTS.md).

### Is Coach Watts open source?

Yes. Coach Watts is open source using the Apache 2.0 license. We are committed to open source software and working with our community to build a great product.

## ❤️ Community & Support

- **Discord:** [Join our Server](https://discord.gg/dPYkzg49T9)
- **GitHub:** [Star us on GitHub](https://github.com/hdkiller/coach)
- **Issues:** [Report a Bug](https://github.com/hdkiller/coach/issues)

---

<p align="center">
  Made with ❤️ for endurance athletes.
</p>
