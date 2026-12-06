import { describe, it, expect, vi } from 'vitest'
import { downsampleStreams } from '../../../../../server/utils/ai-tools/workout-data'
import { alignHeartRate } from '../../../../../server/utils/workout-merge'

vi.mock('../../../../../server/utils/db', () => ({ prisma: {} }))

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
