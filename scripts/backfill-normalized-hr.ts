/**
 * Backfill Workout.normalizedHr from stored HR streams.
 *
 * Usage:
 *   DATABASE_URL=... pnpm exec tsx scripts/backfill-normalized-hr.ts [--user email] [--dry-run]
 */
import 'dotenv/config'
import { prisma } from '../server/utils/db'
import { workoutStreamRepository } from '../server/utils/repositories/workoutStreamRepository'
import { resolveHrProfile } from '../server/utils/calculate-workout-stress'
import { calculateNormalizedHr } from '../server/utils/hr-metrics'

const args = process.argv.slice(2)
const dryRun = args.includes('--dry-run')
const email = args.includes('--user') ? args[args.indexOf('--user') + 1] : undefined
const BATCH = 100

async function main() {
  let userId: string | undefined
  if (email) {
    const user = await prisma.user.findUnique({ where: { email }, select: { id: true } })
    if (!user) throw new Error(`No user with email ${email}`)
    userId = user.id
  }

  const profiles = new Map<string, Awaited<ReturnType<typeof resolveHrProfile>>>()
  let cursor: string | undefined
  let seen = 0
  let updated = 0
  let empty = 0

  for (;;) {
    const workouts = await prisma.workout.findMany({
      where: {
        ...(userId ? { userId } : {}),
        OR: [{ streamsV2: { isNot: null } }, { streams: { isNot: null } }]
      },
      select: { id: true, userId: true, type: true, normalizedHr: true },
      orderBy: { id: 'asc' },
      take: BATCH,
      ...(cursor ? { skip: 1, cursor: { id: cursor } } : {})
    })
    if (workouts.length === 0) break
    cursor = workouts[workouts.length - 1]!.id

    const streams = await workoutStreamRepository.findManyByWorkoutIds(workouts.map((w) => w.id))
    for (const w of workouts) {
      seen++
      const stream = streams.get(w.id)
      const hr = stream?.heartrate
      if (!Array.isArray(hr) || hr.length === 0) continue

      const key = `${w.userId}|${w.type ?? ''}`
      let profile = profiles.get(key)
      if (!profile) {
        profile = await resolveHrProfile(w.userId, w.type)
        profiles.set(key, profile)
      }
      const time = Array.isArray(stream?.time) ? (stream.time as number[]) : null
      const nhr = calculateNormalizedHr(hr as number[], time, profile)
      if (nhr === null) empty++
      if (nhr === w.normalizedHr) continue

      updated++
      console.log(`${w.id} ${w.type}: ${w.normalizedHr ?? '-'} -> ${nhr ?? 'null'}`)
      if (!dryRun) {
        await prisma.workout.update({ where: { id: w.id }, data: { normalizedHr: nhr } })
      }
    }
  }

  console.log(
    `${dryRun ? '[dry-run] ' : ''}Checked ${seen} workouts with streams, ${updated} ${dryRun ? 'would change' : 'updated'}, ${empty} with HR but no NHR`
  )
}

main()
  .catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
