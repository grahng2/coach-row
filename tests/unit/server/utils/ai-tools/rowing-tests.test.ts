import { describe, it, expect, vi, beforeEach } from 'vitest'
import { rowingTestTools } from '../../../../../server/utils/ai-tools/rowing-tests'
import { rowingTestService } from '../../../../../server/utils/services/rowingTestService'
import { prisma } from '../../../../../server/utils/db'
import { estimateRowingZones } from '../../../../../server/utils/services/rowingZoneEstimateService'
import { rowingPowerZones, rowingHrZones } from '../../../../../shared/rowing'

vi.mock('../../../../../server/utils/services/rowingTestService', () => ({
  rowingTestService: { create: vi.fn(), list: vi.fn() }
}))
vi.mock('../../../../../server/utils/services/rowingZoneEstimateService', () => ({
  estimateRowingZones: vi.fn()
}))
vi.mock('../../../../../server/utils/db', () => ({
  prisma: { workout: { findFirst: vi.fn() } }
}))

const opts = { toolCallId: '1', messages: [] } as any

describe('rowing test chat tools', () => {
  const tools = rowingTestTools('user-1')
  beforeEach(() => vi.clearAllMocks())

  it('maps log_rowing_test args to the service and links the workout', async () => {
    const row = { id: 't1', type: 'ROWING_TEST_2K', value: 415, date: new Date('2026-12-01') }
    vi.mocked(rowingTestService.create).mockResolvedValue({
      test: { ...row, workoutId: 'w1' },
      updatedProfiles: 1
    } as any)
    vi.mocked(prisma.workout.findFirst).mockResolvedValue({ id: 'w1' } as any)

    const res: any = await tools.log_rowing_test.execute!(
      {
        test_type: 'ROWING_TEST_2K',
        result: 415,
        date: '2026-12-01',
        stroke_rate_spm: 31,
        workout_id: 'w1',
        notes: 'PB'
      },
      opts
    )

    expect(rowingTestService.create).toHaveBeenCalledWith('user-1', {
      type: 'ROWING_TEST_2K',
      value: 415,
      date: new Date('2026-12-01'),
      strokeRate: 31,
      notes: 'PB',
      workoutId: 'w1'
    })
    expect(res.result).toMatch(/^6:55\.0 \(1:43\.8 \/500m · \d+ W\)$/)
    expect(res.workout_id).toBe('w1')
    expect(res.updated_rowing_profiles).toBe(1)
  })

  it('rejects implausible results (minutes passed as seconds)', async () => {
    const res: any = await tools.log_rowing_test.execute!(
      { test_type: 'ROWING_TEST_2K', result: 7, date: '2026-12-01' },
      opts
    )
    expect(res.error).toMatch(/implausible/)
    expect(rowingTestService.create).not.toHaveBeenCalled()
  })

  it('lists tests with split and watts', async () => {
    vi.mocked(rowingTestService.list).mockResolvedValue([
      {
        id: 't2',
        type: 'ROWING_TEST_30MIN',
        value: 8000,
        date: new Date('2026-11-01'),
        notes: null,
        workoutId: null
      }
    ] as any)
    const res: any = await tools.get_rowing_tests.execute!({}, opts)
    expect(res.tests[0].result).toMatch(/^8,000 m \(1:52\.5 \/500m · \d+ W\)$/)
  })

  it('get_rowing_zones returns current zones and the estimate only when a window is given', async () => {
    vi.mocked(estimateRowingZones).mockResolvedValue({
      window: '6m',
      since: '2026-06-06',
      sessions: 12,
      firstSessionDate: '2026-06-10',
      twoK: {
        sec: 420,
        splitSec: 105,
        watts: 302,
        basis: '6k test',
        date: '2026-11-01',
        workoutId: 'w9'
      },
      maxHr: { bpm: 190, basis: 'max in a row', date: '2026-10-01', workoutId: null },
      powerZones: rowingPowerZones(302),
      hrZones: rowingHrZones(190),
      current: {
        profileId: 'p1',
        twoKSec: 415,
        maxHr: 188,
        powerZones: rowingPowerZones(313),
        hrZones: null
      }
    } as any)

    const noWindow: any = await tools.get_rowing_zones.execute!({}, opts)
    expect(noWindow.estimate).toBeUndefined()
    expect(noWindow.current.two_k).toBe('6:55.0 (1:43.8 /500m)')
    expect(noWindow.current.max_hr).toBe(188)
    expect(noWindow.current.zones).toHaveLength(6)
    expect(noWindow.current.zones[1].hr).toBe('—')

    const res: any = await tools.get_rowing_zones.execute!({ window: '6m' }, opts)
    expect(estimateRowingZones).toHaveBeenLastCalledWith('user-1', '6m')
    expect(res.estimate).toMatchObject({
      window: '6m',
      sessions: 12,
      data_since: '2026-06-10',
      basis_2k: { time: '7:00.0', split: '1:45.0 /500m', watts: 302, workout_id: 'w9' },
      basis_max_hr: { bpm: 190 }
    })
    expect(res.estimate.zones[1].hr).not.toBe('—')
  })
})
