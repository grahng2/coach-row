import { describe, it, expect, vi } from 'vitest'
import {
  downsampleStreams,
  workoutDataTools
} from '../../../../../server/utils/ai-tools/workout-data'
import { alignHeartRate } from '../../../../../server/utils/workout-merge'

const db = vi.hoisted(() => ({
  workouts: {} as Record<string, any>,
  streams: {} as Record<string, any>,
  planned: null as any,
  updates: [] as any[]
}))
vi.mock('../../../../../server/utils/db', () => ({
  prisma: { plannedWorkout: { findUnique: async () => db.planned } }
}))
vi.mock('../../../../../server/utils/repositories/workoutRepository', () => ({
  workoutRepository: {
    getById: async (id: string) => db.workouts[id] ?? null,
    update: async (...args: any[]) => db.updates.push(args)
  }
}))
vi.mock('../../../../../server/utils/repositories/workoutStreamRepository', () => ({
  attachStreamToWorkout: async (w: any) => w,
  workoutStreamRepository: {
    findByWorkoutId: async (id: string) => db.streams[id] ?? null,
    upsert: async (...args: any[]) => db.updates.push(args)
  }
}))

describe('downsampleStreams', () => {
  it('buckets to the requested size, shows rowing split and spm, ignores HR gaps', () => {
    const time = [0, 1, 2, 3]
    const out = downsampleStreams(
      time,
      { heartrate: [0, 140, 150, 150], velocity: [5, 5, 4, 4], cadence: [20, 22, 24, 24] },
      2,
      true
    )
    expect(out.columns).toEqual(['time_sec', 'heartrate', 'spm', 'split_sec_per_500m'])
    expect(out.rows).toEqual([
      [0, 140, 21, 100],
      [2, 150, 24, 125]
    ])
  })
})

describe('alignHeartRate', () => {
  it('samples the source HR at the target times shifted by the offset', () => {
    const srcTime = [0, 10, 20, 30, 40]
    const srcHr = [100, 110, 120, 130, 140]
    // target started 20 s into the source recording
    expect(alignHeartRate([0, 10, 20, 40], srcTime, srcHr, 20)).toEqual([120, 130, 140, 0])
  })

  it('returns 0 where the source has no reading nearby', () => {
    expect(alignHeartRate([0, 100], [0, 1], [90, 95], 0, 5)).toEqual([90, 0])
  })
})

describe('merge_workouts append refusals', () => {
  const tools = workoutDataTools('u1', 'Europe/Stockholm', {} as any)
  const run = (args: any) =>
    tools.merge_workouts.execute!({ primary_id: 'p', secondary_id: 's', mode: 'append', ...args }, {
      toolCallId: '1',
      messages: []
    } as any) as Promise<any>
  const workout = (id: string, date: string, extra: any = {}) => ({
    id,
    title: id,
    date: new Date(date),
    durationSec: 300,
    plannedWorkoutId: null,
    ...extra
  })

  it('refuses a date-only workout without a recording', async () => {
    db.workouts = {
      p: workout('p', '2026-12-06T23:00:00Z'),
      s: workout('s', '2026-12-07T15:29:27Z')
    }
    db.streams = {}
    expect((await run({})).error).toMatch(/no start time/)
    expect(db.updates).toEqual([])
  })

  it("refuses when the combined start moves off the planned workout's day", async () => {
    db.workouts = {
      p: workout('p', '2026-12-07T00:10:00Z', { plannedWorkoutId: 'pw' }), // 01:10 local
      s: workout('s', '2026-12-06T22:55:00Z') // 23:55 local, the day before
    }
    db.streams = { p: { time: [0, 1] } }
    db.planned = { date: new Date('2026-12-07T00:00:00Z'), title: 'Ride' }
    expect((await run({})).error).toMatch(/2026-12-06.*planned "Ride" on 2026-12-07/)
    expect(db.updates).toEqual([])
  })
})
