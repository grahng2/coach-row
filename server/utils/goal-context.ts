import { formatDateUTC, formatUserDate, getUserLocalDate } from './date'
import {
  formatRowingGoalValue,
  getRowingGoalMetric,
  getRowingTest,
  rowingGoalProgress
} from '../../shared/rowing'

type GoalDateFields = {
  eventDate?: Date | null
  targetDate?: Date | null
}

export function filterGoalsForContext<T extends GoalDateFields>(
  goals: T[] | null | undefined,
  timezone: string = 'UTC',
  referenceDate: Date = new Date()
): T[] {
  if (!goals?.length) return []

  const localToday = getUserLocalDate(timezone, referenceDate)

  return goals.filter((goal) => {
    const relevantDate = goal.eventDate || goal.targetDate
    if (!relevantDate) return true
    return new Date(relevantDate).getTime() >= localToday.getTime()
  })
}

/**
 * Goal target dates come in two shapes: UTC midnight (date-only, e.g. AI suggestions) and local
 * 23:59:59 in the user's timezone (goal wizard). Print the calendar day the user picked for both.
 */
export function formatGoalDate(date: Date | string, timezone: string = 'UTC'): string {
  const d = new Date(date)
  return d.getTime() % 86_400_000 === 0 ? formatDateUTC(d) : formatUserDate(d, timezone)
}

type PromptGoal = {
  metric?: string | null
  targetValue?: number | null
  currentValue?: number | null
  startValue?: number | null
  targetDate?: Date | string | null
}

/**
 * One-line goal target for AI prompts. Rowing catalogue metrics print split /500m and watts:
 * "2k test: current 7:05.0 (1:46.3 /500m · 292 W) → target 6:55.0 (…) by 2027-03-01 [45% progress]".
 * targetDate is printed in `timezone` (the UI stores local 23:59:59).
 * Other goals keep the legacy "metric = target (Current: x, Start: y)". Empty when there is nothing to print.
 */
export function formatGoalForPrompt(goal: PromptGoal, timezone: string = 'UTC'): string {
  const rowing = getRowingGoalMetric(goal.metric)
  if (rowing) {
    const label = rowing.testType ? `${getRowingTest(rowing.testType)!.label} test` : rowing.label
    let line = `${label}: current ${formatRowingGoalValue(rowing.id, goal.currentValue)}`
    line += ` → target ${formatRowingGoalValue(rowing.id, goal.targetValue)}`
    if (goal.targetDate) line += ` by ${formatGoalDate(goal.targetDate, timezone)}`
    const pct = rowingGoalProgress(rowing.id, goal.startValue, goal.currentValue, goal.targetValue)
    if (pct !== null) line += ` [${Math.round(pct)}% progress]`
    return line
  }

  if (!goal.metric || !goal.targetValue) return ''
  let line = `${goal.metric} = ${goal.targetValue}`
  if (goal.currentValue)
    line += ` (Current: ${goal.currentValue}, Start: ${goal.startValue || 'N/A'})`
  return line
}
