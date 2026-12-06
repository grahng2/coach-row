import { describe, it, expect, vi, beforeEach } from 'vitest'
import { analysisTools } from '../../../../../server/utils/ai-tools/analysis'
import { prisma } from '../../../../../server/utils/db'
import {
  getInitialPMCValues,
  calculateProjectedPMC,
  calculatePMCForDateRange
} from '../../../../../server/utils/training-stress'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    report: {
      create: vi.fn()
    },
    plannedWorkout: {
      findMany: vi.fn()
    },
    user: {
      findUnique: vi.fn()
    },
    workout: {
      findFirst: vi.fn(),
      findMany: vi.fn()
    }
  }
}))

vi.mock('../../../../../server/utils/training-stress', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../../server/utils/training-stress')>()),
  getInitialPMCValues: vi.fn(),
  calculateProjectedPMC: vi.fn(),
  calculatePMCForDateRange: vi.fn()
}))

describe('analysisTools', () => {
  const userId = 'user-123'
  const timezone = 'UTC'
  const mockSettings = {
    aiPersona: 'Supportive',
    aiModelPreference: 'flash',
    aiAutoAnalyzeWorkouts: false,
    aiAutoAnalyzeNutrition: false,
    nutritionTrackingEnabled: true
  }
  const tools = analysisTools(userId, timezone, mockSettings)

  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('analyze_training_load', () => {
    // 35 days ending 2026-12-06, 50 TSS every other day, CTL rising 0.1/day.
    const days = Array.from({ length: 35 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 10, 2 + i)),
      ctl: 10 + i * 0.1,
      atl: 20,
      tsb: 10 + i * 0.1 - 20,
      tss: i % 2 === 0 ? 50 : 0
    }))

    beforeEach(() => {
      vi.mocked(getInitialPMCValues).mockResolvedValue({ ctl: 10, atl: 20 })
      vi.mocked(calculatePMCForDateRange).mockResolvedValue(days)
    })

    it('returns PMC-based load, weekly totals and flags a short baseline', async () => {
      vi.mocked(prisma.workout.findFirst).mockResolvedValue({
        date: new Date('2026-11-02T10:00:00Z')
      } as any)

      const result: any = await tools.analyze_training_load.execute(
        { start_date: '2026-11-02', end_date: '2026-12-06' },
        { toolCallId: '1', messages: [] }
      )

      expect(calculatePMCForDateRange).toHaveBeenCalledWith(
        new Date('2026-10-26T00:00:00Z'),
        new Date('2026-12-06T00:00:00Z'),
        userId,
        10,
        20
      )
      expect(result.current).toEqual({
        fitness_ctl: 13.4,
        fatigue_atl: 20,
        form_tsb: -6.6,
        form_status: 'Maintenance'
      })
      expect(result.ramp_rate_7d).toBe(0.7)
      expect(result.load_7d).toBe(200) // days 28..34: 28,30,32,34
      expect(result.load_28d).toBe(700)
      expect(result.range_total_tss).toBe(900)
      expect(result.weekly_totals[0]).toEqual({
        week_start: '2026-11-02',
        tss: 200,
        days_trained: 4
      })
      expect(result.history_weeks).toBe(0)
      expect(result.baseline_reliable).toBe(false)
      expect(result.active_weeks_last_6).toBe(5) // only 35 days of metrics
      expect(result.baseline_note).toContain('0 week(s)')
    })

    it('marks the baseline reliable with 6+ weeks of history and extends short ranges to 6 weeks', async () => {
      vi.mocked(calculatePMCForDateRange).mockResolvedValue(
        Array.from({ length: 42 }, (_, i) => ({ ...days[0]!, tss: i % 2 === 0 ? 50 : 0 }))
      )
      vi.mocked(prisma.workout.findFirst).mockResolvedValue({
        date: new Date('2026-09-01T10:00:00Z')
      } as any)

      const result: any = await tools.analyze_training_load.execute(
        { start_date: '2026-12-01', end_date: '2026-12-06' },
        { toolCallId: '1', messages: [] }
      )

      expect(vi.mocked(calculatePMCForDateRange).mock.calls[0]![0]).toEqual(
        new Date('2026-10-26T00:00:00Z')
      )
      expect(result.history_weeks).toBe(12)
      expect(result.baseline_reliable).toBe(true)
      expect(result.active_weeks_last_6).toBe(6)
      expect(result.baseline_note).toBeUndefined()
    })

    it('flags long but sparse history as unreliable', async () => {
      vi.mocked(prisma.workout.findFirst).mockResolvedValue({
        date: new Date('2026-09-01T10:00:00Z')
      } as any)
      vi.mocked(calculatePMCForDateRange).mockResolvedValue(
        Array.from({ length: 42 }, (_, i) => ({ ...days[0]!, tss: i >= 35 ? 50 : 0 }))
      )

      const result: any = await tools.analyze_training_load.execute(
        { start_date: '2026-12-01', end_date: '2026-12-06' },
        { toolCallId: '1', messages: [] }
      )

      expect(result.active_weeks_last_6).toBe(1)
      expect(result.baseline_reliable).toBe(false)
    })

    it('rejects a reversed range', async () => {
      const result: any = await tools.analyze_training_load.execute(
        { start_date: '2026-12-06', end_date: '2026-12-01' },
        { toolCallId: '1', messages: [] }
      )
      expect(result.error).toBeDefined()
    })
  })

  describe('generate_report', () => {
    it('should only include nutrition reports when enabled', () => {
      const settingsWithNutrition = { ...mockSettings, nutritionTrackingEnabled: true }
      const toolsWithNutrition = analysisTools(userId, timezone, settingsWithNutrition)
      const schemaWithNutrition = (toolsWithNutrition.generate_report.inputSchema as any).shape.type
      expect(() => schemaWithNutrition.parse('WEEKLY_NUTRITION')).not.toThrow()
      expect(() => schemaWithNutrition.parse('LAST_3_NUTRITION')).not.toThrow()

      const settingsWithoutNutrition = { ...mockSettings, nutritionTrackingEnabled: false }
      const toolsWithoutNutrition = analysisTools(userId, timezone, settingsWithoutNutrition)
      const schemaWithoutNutrition = (toolsWithoutNutrition.generate_report.inputSchema as any)
        .shape.type
      expect(() => schemaWithoutNutrition.parse('WEEKLY_NUTRITION')).toThrow()
      expect(() => schemaWithoutNutrition.parse('LAST_3_NUTRITION')).toThrow()
    })
  })

  describe('forecast_training_load', () => {
    it('should forecast from provided planned workouts and include metric forecasts', async () => {
      vi.mocked(getInitialPMCValues).mockResolvedValue({ ctl: 35, atl: 40 })
      vi.mocked(calculateProjectedPMC).mockReturnValue([
        { date: new Date('2026-03-20T00:00:00Z'), ctl: 35.8, atl: 41.3, tsb: -5.5, tss: 70 },
        { date: new Date('2026-03-21T00:00:00Z'), ctl: 36.2, atl: 42.5, tsb: -6.3, tss: 80 }
      ] as any)
      vi.mocked(prisma.workout.findMany).mockResolvedValue([] as any)
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ ftp: 230 } as any)
      vi.mocked(prisma.workout.findFirst).mockResolvedValue({ maxWatts: 820 } as any)

      const result = await tools.forecast_training_load.execute(
        {
          start_date: '2026-03-20',
          end_date: '2026-03-21',
          focus_metric: 'CTL',
          planned_workouts: [{ date: '2026-03-20', tss: 75, duration_minutes: 75, type: 'Tempo' }]
        },
        { toolCallId: '1', messages: [] }
      )

      expect(getInitialPMCValues).toHaveBeenCalledWith(userId, new Date('2026-03-20T00:00:00Z'))
      expect(calculateProjectedPMC).toHaveBeenCalled()
      expect(result).toMatchObject({
        predictions: [
          { date: '2026-03-20', ctl: 35.8, atl: 41.3, tsb: -5.5 },
          { date: '2026-03-21', ctl: 36.2, atl: 42.5, tsb: -6.3 }
        ],
        summary: expect.any(String),
        ftp_forecast: {
          date: '2026-03-21',
          confidence: expect.any(Number)
        },
        peak_power_forecast: {
          date: '2026-03-21',
          confidence: expect.any(Number)
        },
        focus_metric: 'CTL'
      })
    })

    it('should include completed workouts before future planned projection windows', async () => {
      vi.mocked(getInitialPMCValues).mockResolvedValue({ ctl: 0, atl: 0 })
      vi.mocked(prisma.workout.findMany).mockResolvedValue([
        { date: new Date('2026-03-01T00:00:00Z'), tss: 80, durationSec: 3600, type: 'Run' }
      ] as any)
      vi.mocked(prisma.plannedWorkout.findMany).mockResolvedValue([
        { date: new Date('2026-03-03T00:00:00Z'), tss: 50, durationSec: 3600, type: 'Run' }
      ] as any)
      vi.mocked(calculateProjectedPMC).mockReturnValue([
        { date: new Date('2026-03-01T00:00:00Z'), ctl: 1, atl: 2, tsb: -1, tss: 80 },
        { date: new Date('2026-03-02T00:00:00Z'), ctl: 1, atl: 1.5, tsb: -0.5, tss: 0 },
        { date: new Date('2026-03-03T00:00:00Z'), ctl: 2, atl: 3, tsb: -1, tss: 50 }
      ] as any)
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ ftp: 230 } as any)
      vi.mocked(prisma.workout.findFirst).mockResolvedValue({ maxWatts: 820 } as any)

      await tools.forecast_training_load.execute(
        {
          start_date: '2026-03-01',
          end_date: '2026-03-03'
        },
        { toolCallId: '1', messages: [] }
      )

      expect(prisma.workout.findMany).toHaveBeenCalledWith({
        where: {
          userId,
          isDuplicate: false,
          date: {
            gte: new Date('2026-03-01T00:00:00Z'),
            lte: new Date('2026-03-03T23:59:59.999Z')
          }
        },
        select: {
          date: true,
          tss: true,
          durationSec: true,
          type: true
        },
        orderBy: { date: 'asc' }
      })
      expect(calculateProjectedPMC).toHaveBeenCalledWith(
        new Date('2026-03-01T00:00:00Z'),
        new Date('2026-03-03T00:00:00Z'),
        0,
        0,
        [
          { date: new Date('2026-03-01T00:00:00Z'), tss: 80 },
          { date: new Date('2026-03-03T00:00:00Z'), tss: 50 }
        ]
      )
    })

    it('should use athlete local-day boundaries (not raw UTC) for the historical workout query', async () => {
      // America/Los_Angeles is UTC-8 (PST) in early March 2026. Fixing this
      // bug means the historical Workout query boundaries must reflect the
      // LA calendar day rather than raw UTC midnight of the date strings.
      vi.mocked(getInitialPMCValues).mockResolvedValue({ ctl: 10, atl: 12 })
      vi.mocked(prisma.workout.findMany).mockResolvedValue([] as any)
      vi.mocked(prisma.plannedWorkout.findMany).mockResolvedValue([] as any)
      vi.mocked(calculateProjectedPMC).mockReturnValue([
        { date: new Date('2026-03-01T00:00:00Z'), ctl: 10, atl: 12, tsb: -2, tss: 0 },
        { date: new Date('2026-03-03T00:00:00Z'), ctl: 10, atl: 12, tsb: -2, tss: 0 }
      ] as any)
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ ftp: null } as any)
      vi.mocked(prisma.workout.findFirst).mockResolvedValue(null as any)

      const laTools = analysisTools(userId, 'America/Los_Angeles', mockSettings)

      await laTools.forecast_training_load.execute(
        {
          start_date: '2026-03-01',
          end_date: '2026-03-03'
        },
        { toolCallId: '1', messages: [] }
      )

      expect(prisma.workout.findMany).toHaveBeenCalledWith({
        where: {
          userId,
          isDuplicate: false,
          date: {
            gte: new Date('2026-03-01T08:00:00.000Z'),
            lte: new Date('2026-03-04T07:59:59.999Z')
          }
        },
        select: {
          date: true,
          tss: true,
          durationSec: true,
          type: true
        },
        orderBy: { date: 'asc' }
      })
    })

    it('should include a same-day workout logged after local midnight in the historical query window', async () => {
      // Regression test for the day-boundary bug: historicalQueryEnd was
      // computed with getStartOfLocalDateUTC instead of getEndOfLocalDateUTC,
      // so a workout completed later in the local day (after local midnight,
      // i.e. later than the raw UTC start-of-day anchor) was excluded from
      // the `lte` bound and silently dropped from the forecast's historical
      // training-load calculation.
      //
      // America/Los_Angeles is UTC-8 (PST) in early March 2026. An athlete
      // completes a workout at 09:00 local on 2026-03-03 (17:00 UTC) and
      // requests a same-day forecast. The historical query's `lte` bound
      // must extend through end-of-day local time (2026-03-04T07:59:59.999Z)
      // so the workout is included, not truncated at start-of-day
      // (2026-03-03T08:00:00.000Z).
      const workoutAfterLocalMidnight = {
        date: new Date('2026-03-03T17:00:00.000Z'),
        tss: 65,
        durationSec: 3600,
        type: 'Ride'
      }

      vi.mocked(getInitialPMCValues).mockResolvedValue({ ctl: 10, atl: 12 })
      vi.mocked(prisma.workout.findMany).mockResolvedValue([workoutAfterLocalMidnight] as any)
      vi.mocked(prisma.plannedWorkout.findMany).mockResolvedValue([] as any)
      vi.mocked(calculateProjectedPMC).mockReturnValue([
        { date: new Date('2026-03-01T00:00:00Z'), ctl: 10, atl: 12, tsb: -2, tss: 0 },
        { date: new Date('2026-03-03T00:00:00Z'), ctl: 10, atl: 12, tsb: -2, tss: 65 }
      ] as any)
      vi.mocked(prisma.user.findUnique).mockResolvedValue({ ftp: null } as any)
      vi.mocked(prisma.workout.findFirst).mockResolvedValue(null as any)

      const laTools = analysisTools(userId, 'America/Los_Angeles', mockSettings)

      await laTools.forecast_training_load.execute(
        {
          start_date: '2026-03-01',
          end_date: '2026-03-03'
        },
        { toolCallId: '1', messages: [] }
      )

      // The query window must reach end-of-local-day so the 17:00Z workout
      // (09:00 local) falls within the `lte` bound.
      expect(prisma.workout.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({
            date: {
              gte: new Date('2026-03-01T08:00:00.000Z'),
              lte: new Date('2026-03-04T07:59:59.999Z')
            }
          })
        })
      )
      expect(workoutAfterLocalMidnight.date.getTime()).toBeLessThanOrEqual(
        new Date('2026-03-04T07:59:59.999Z').getTime()
      )

      expect(calculateProjectedPMC).toHaveBeenCalledWith(
        expect.any(Date),
        expect.any(Date),
        10,
        12,
        expect.arrayContaining([
          expect.objectContaining({ date: workoutAfterLocalMidnight.date, tss: 65 })
        ])
      )
    })

    it('should reject invalid date ranges', async () => {
      const result = await tools.forecast_training_load.execute(
        {
          start_date: '2026-02-21',
          end_date: '2026-02-20'
        },
        { toolCallId: '1', messages: [] }
      )

      expect(result).toEqual({ error: 'start_date must be on or before end_date' })
    })
  })

  describe('create_chart', () => {
    it('should accept all supported chart types', () => {
      const schema = tools.create_chart.inputSchema as any
      const supported = [
        'line',
        'area',
        'bar',
        'stackedBar',
        'doughnut',
        'radar',
        'scatter',
        'bubble',
        'mixed'
      ]

      for (const type of supported) {
        const payload =
          type === 'scatter' || type === 'bubble'
            ? {
                type,
                title: 'Scatter',
                datasets: [{ label: 'Series', data: [{ x: 100, y: 160, r: 8 }] }]
              }
            : type === 'mixed'
              ? {
                  type,
                  title: 'Mixed',
                  labels: ['A', 'B'],
                  datasets: [
                    { label: 'Volume', type: 'bar', data: [1, 2] },
                    { label: 'Trend', type: 'line', data: [1, 2] }
                  ]
                }
              : {
                  type,
                  title: 'Chart',
                  labels: ['A', 'B'],
                  datasets: [{ label: 'Series', data: [1, 2] }]
                }

        expect(() => schema.parse(payload)).not.toThrow()
      }
    })

    it('should reject label/data length mismatch for non-scatter charts', () => {
      const schema = tools.create_chart.inputSchema as any
      expect(() =>
        schema.parse({
          type: 'line',
          title: 'Invalid',
          labels: ['A', 'B'],
          datasets: [{ label: 'Series', data: [1] }]
        })
      ).toThrow()
    })

    it('should reject numeric scatter data points', () => {
      const schema = tools.create_chart.inputSchema as any
      expect(() =>
        schema.parse({
          type: 'scatter',
          title: 'Invalid Scatter',
          datasets: [{ label: 'Series', data: [1, 2, 3] }]
        })
      ).toThrow()
    })

    it('should reject numeric bubble data points', () => {
      const schema = tools.create_chart.inputSchema as any
      expect(() =>
        schema.parse({
          type: 'bubble',
          title: 'Invalid Bubble',
          datasets: [{ label: 'Series', data: [1, 2, 3] }]
        })
      ).toThrow()
    })

    it('should pass through args with success flag', async () => {
      const args = {
        type: 'line',
        title: 'TSS Chart',
        labels: ['M', 'T'],
        datasets: [{ label: 'TSS', data: [50, 100] }]
      }

      const result = await tools.create_chart.execute(args as any, {
        toolCallId: '1',
        messages: []
      })

      expect(result).toEqual({ success: true, ...args })
    })
  })
})
