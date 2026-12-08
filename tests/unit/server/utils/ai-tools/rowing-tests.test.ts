import { describe, it, expect, vi, beforeEach } from 'vitest'
import { rowingTestTools } from '../../../../../server/utils/ai-tools/rowing-tests'
import { rowingTestService } from '../../../../../server/utils/services/rowingTestService'
import { prisma } from '../../../../../server/utils/db'
import { estimateRowingThresholds } from '../../../../../server/utils/services/rowingThresholdService'

vi.mock('../../../../../server/utils/services/rowingTestService', () => ({
  rowingTestService: { create: vi.fn(), list: vi.fn() }
}))
vi.mock('../../../../../server/utils/services/rowingZoneEstimateService', () => ({}))
vi.mock('../../../../../server/utils/services/rowingThresholdService', () => ({
  estimateRowingThresholds: vi.fn()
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

  it('get_rowing_zones returns thresholds, both zone views, distribution and diff', async () => {
    const th = (lt1: number, lt2: number, extra: any = {}) => ({
      lt1Watts: lt1,
      lt2Watts: lt2,
      lt1Hr: 150,
      lt2Hr: 160,
      maxHr: 190,
      confidence: 0.734,
      hrEstimated: true,
      sources: [
        {
          kind: 'test',
          target: 'lt2',
          value: lt2,
          sigmaPct: 2,
          date: '2026-11-01T00:00:00Z',
          label: '2k test',
          weight: 0.8
        },
        {
          kind: 'default_2k',
          target: 'lt1',
          value: lt1,
          sigmaPct: 9,
          date: '2026-11-01',
          label: 'tiny',
          weight: 0.01
        }
      ],
      computedAt: '2026-12-01T10:00:00Z',
      stale: false,
      ...extra
    })
    vi.mocked(estimateRowingThresholds).mockResolvedValue({
      window: '6m',
      since: '2026-06-07',
      sessionsAnalyzed: 12,
      thresholds: th(180, 220),
      six: {},
      three: {},
      distribution: { days: 28, basis: 'power', seconds: [5400, 1800, 1800], sessions: [3, 1, 2] },
      current: {
        profileId: 'p1',
        model: 'three',
        thresholds: th(175, 215, { stale: true, staleReason: 'No test in 60 days' }),
        manual: null,
        history: []
      }
    } as any)

    const res: any = await tools.get_rowing_zones.execute!({}, opts)
    expect(estimateRowingThresholds).toHaveBeenCalledWith('user-1', '6m')
    expect(res.model).toBe('three')
    expect(res.current.lt2).toMatchObject({ watts: 215, hr: 160 })
    expect(res.current.lt2.split).toMatch(/\/500m$/)
    expect(res.current.confidence).toBe('73%')
    expect(res.current.stale_reason).toBe('No test in 60 days')
    expect(res.current.sources).toEqual([
      { for: 'lt2', label: '2k test', date: '2026-11-01', weight: '80%' }
    ])
    expect(res.zones.from).toBe('saved')
    expect(res.zones.six).toHaveLength(6)
    expect(res.zones.three).toHaveLength(3)
    expect(res.zones.three[1].watts).toMatch(/^\d+–\d+ W$/)
    expect(res.last_28_days.zones.map((z: any) => z.time)).toEqual(['60%', '20%', '20%'])
    expect(res.last_28_days.zones[2].sessions).toBe(2)
    expect(res.estimate.diff_vs_saved.lt2_watts_pct).toBe(2.3)
    expect(res.note).toMatch(/apply_rowing_zones/)
    expect(res.note).toMatch(/stale/)
  })
})
