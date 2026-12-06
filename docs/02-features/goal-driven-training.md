# Goal-Driven Training System

## Overview

The Goal-Driven Training System is a core feature of Coach Row that transforms high-level athletic goals (regattas, head races, erg tests, other events, or fitness milestones) into dynamic, periodized training plans. Unlike static plans, this system uses AI to generate workouts "Just-In-Time," allowing for adaptation based on real-world constraints, illness, or missed sessions.

## 1. Architecture

The system follows a hierarchical periodization model:

1.  **Macrocycle (`TrainingPlan`)**: The overall plan spanning from the start date to the goal/target date.
2.  **Mesocycle (`TrainingBlock`)**: Distinct phases of training (e.g., Base 1, Build, Peak/Taper), typically 3-6 weeks long.
3.  **Microcycle (`TrainingWeek`)**: A single week within a block, defining targets for TSS, volume, and recovery status.
4.  **Session (`PlannedWorkout`)**: Individual workout sessions with structured interval data.

### 1.1 Data Model Hierarchy

```mermaid
graph TD
    User --> TrainingPlan
    Goal --> TrainingPlan
    TrainingPlan --> TrainingBlock
    TrainingBlock --> TrainingWeek
    TrainingWeek --> PlannedWorkout
    PlannedWorkout --> Workout(Matched Completed Activity)
```

## 2. Key Components

### 2.1 The Plan Wizard (`PlanWizard.vue`)

The interactive onboarding flow where users:

- Select or create a **Goal** (rowing goals: erg test targets, 2k watts, metres per week/month, sessions per week; see [goals/overview.md](./goals/overview.md)).
- Profile the **Event** (Distance, Elevation, Terrain).
- Choose the **Sports** for the plan (`selectedActivityTypes`, default `['Rowing']`; other sports are cross-training).
- Define **Training Availability** (Days of week, slots).
- Choose a **Strategy** (Linear, Polarized, etc.) and **Volume Preference**.
- Preview the **Block Structure** before activation.

### 2.2 Plan Dashboard (`PlanDashboard.vue`)

A specialized view for active plans that provides:

- **Timeline Visualization**: Horizontal view of the Mesocycle progression.
- **Week Overview**: Summary of TSS/Volume targets for the selected week.
- **Workout List**: Status tracking (Planned vs. Completed) and quick access to generation tools.

### 2.3 Workout Matcher (`WorkoutMatcher.vue`)

A utility to manually resolve discrepancies between planned and completed activities:

- Displays unlinked completed workouts side-by-side with pending planned workouts.
- Allows drag-and-drop or click-to-link pairing.
- Updates compliance metrics and plan status.

## 3. AI Generation Logic

The system utilizes Google Gemini (via Trigger.dev background tasks) for two-stage generation:

### 3.1 Block Generation (`generate-training-block`)

- **Input**: Block focus (e.g., UT2/UT1 aerobic base), User availability, Goal profile, rowing planning context.
- **Output**: High-level daily workout definitions (e.g., "Tue: 3×20′ UT1 / 2′r").
- **Context**: The AI is instructed to follow a specific "rhythm" (e.g., 3 loading weeks followed by 1 recovery week).

### 3.1.1 Rowing planning context

`buildRowingPlanningContext` and `ROWING_PLANNING_GUIDANCE` (`server/utils/rowing-coach-context.ts`) are added to the block and weekly-plan prompts (`generate-training-block`, `generate-weekly-plan`):

- `Rowing` is the primary workout type (erg or on-water). AI types such as Row/Erg/IndoorRowing/VirtualRow are normalized to `Rowing` (`server/utils/plans/workout-type.ts`).
- With a 2k on the rowing sport profile (`zoneConfiguration.rowing2kSec`), every band (Recovery, UT2, UT1, AT, TR, AN) is pre-computed in code as split /500m **and** watts **and** stroke rate, so the model never converts units itself. Concept2: `watts = 2.80 / (split/500)^3` (7:00.0 2k → 1:45.0 /500m · 302 W).
- Rowing threshold for TSS: the rowing profile's FTP, else 80% of 2k watts (top of AT). Rowing TSS = hours × (avg watts / threshold)² × 100.
- Without a 2k, intensities are described by band, rate and RPE, and the plan suggests a 2k or 6k test early.
- Erg targets are exact; on-water work is set by rate, HR and feel. Recovery days are light rowing or rest; Ride/Run/Swim/Gym are cross-training.

### 3.2 Structured Workout Generation (`generate-structured-workout`)

- **Input**: High-level workout title and the sport profile's thresholds (FTP, or for rowing the 2k-derived bands).
- **Output**: A granular JSON structure (the "AWP" - Atomic Workout Protocol) containing:
  - Warmup duration/ramp.
  - Main set intervals (% of threshold, repeats, rest periods; rowing steps also carry a stroke-rate target in spm).
- Rowing targets are displayed as split + watts, e.g. `1:52.2 /500m · 248 W` (`trigger/utils/planned-workout-targets.ts`).
  - Cooldown duration.

## 4. Dynamic Adaptation

The system is designed to handle the "Chaos of Life" via the **Adaptation Wizard**:

- **Push Forward**: Shifting the remaining schedule if a week is missed.
- **Recalculate**: Adjusting the intensity of the remaining block based on recent performance or fatigue.
- **Mark Sick**: Inserting rest periods and adjusting the ramp rate for the return to training.

## 5. External Integrations

- **Intervals.icu**: Planned workouts are synced outbound to the user's calendar. Completed activities are synced inbound and auto-matched to plan sessions where possible.
- **Whoop/Wellness**: Recovery scores and HRV are used as context for the adaptation logic to suggest easier days or rest.

## 6. Implementation Status

- **Models**: ✅ Complete
- **Wizard**: ✅ Complete
- **Dashboard**: ✅ Complete
- **Matcher**: ✅ Complete
- **AI Logic**: ✅ Basic Generation Implemented
- **Adaptation**: 🚧 Skeleton Implemented (AI Prompts Pending)
