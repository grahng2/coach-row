import { deflateRawSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  extractFitFromZip,
  mergeGarminPersonalWellness
} from '../../../../server/utils/garmin-personal'

/** Builds a ZIP like Garmin's: local headers with zero sizes (data descriptor flag), real sizes in the central directory. */
function buildZip(files: { name: string; data: Buffer; method: 0 | 8 }[]) {
  const locals: Buffer[] = []
  const centrals: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const body = f.method === 8 ? deflateRawSync(f.data) : f.data
    const name = Buffer.from(f.name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(0x08, 6)
    local.writeUInt16LE(f.method, 8)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(f.method, 10)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(f.data.length, 24)
    central.writeUInt16LE(name.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, name, body)
    centrals.push(central, name)
    offset += 30 + name.length + body.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(files.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

describe('extractFitFromZip', () => {
  const fit = Buffer.from('.FIT fake activity payload '.repeat(50))

  it('inflates a deflated .fit entry, skipping non-FIT entries', () => {
    const zip = buildZip([
      { name: 'readme.txt', data: Buffer.from('nope'), method: 8 },
      { name: '123_ACTIVITY.fit', data: fit, method: 8 }
    ])
    expect(extractFitFromZip(zip).equals(fit)).toBe(true)
  })

  it('returns a stored .fit entry as-is', () => {
    expect(extractFitFromZip(buildZip([{ name: 'a.FIT', data: fit, method: 0 }])).equals(fit)).toBe(
      true
    )
  })

  it('rejects ZIPs without a .fit file and non-ZIP input', () => {
    expect(() => extractFitFromZip(buildZip([{ name: 'a.gpx', data: fit, method: 0 }]))).toThrow(
      'No .fit file'
    )
    expect(() => extractFitFromZip(Buffer.from('not a zip'))).toThrow('Not a ZIP file')
  })
})

describe('mergeGarminPersonalWellness', () => {
  it('merges endpoints per calendar date and prefers dedicated HRV/RHR over sleep fallbacks', () => {
    const days = mergeGarminPersonalWellness({
      hrv: { hrvSummaries: [{ calendarDate: '2026-12-01', lastNightAvg: 62 }] },
      steps: [{ calendarDate: '2026-12-01', totalSteps: 9000, totalDistance: 7000 }],
      stress: [{ calendarDate: '2026-12-02', values: { overallStressLevel: 31 } }],
      sleeps: {
        '2026-12-01': {
          dailySleepDTO: {
            sleepTimeSeconds: 27000,
            deepSleepSeconds: 5000,
            sleepScores: { overall: { value: 84 } }
          },
          avgOvernightHrv: 55,
          restingHeartRate: 49
        },
        '2026-12-02': { dailySleepDTO: { sleepTimeSeconds: null } }
      },
      heartRates: { '2026-12-01': { restingHeartRate: 47 }, '2026-12-02': {} }
    })

    const d1 = days.get('2026-12-01')!
    expect(d1).toMatchObject({
      hrv: 62,
      restingHr: 47,
      steps: 9000,
      distanceMeters: 7000,
      sleepSecs: 27000,
      sleepDeepSecs: 5000,
      sleepScore: 84
    })
    expect(days.get('2026-12-02')).toMatchObject({ stressLevel: 31 })
    expect(days.get('2026-12-02')!.sleepSecs).toBeUndefined()
  })

  it('treats stress -1 as missing and drops days with no real values', () => {
    const days = mergeGarminPersonalWellness({
      steps: [{ calendarDate: '2026-10-06', totalSteps: null, totalDistance: null }],
      stress: [{ calendarDate: '2026-10-06', values: { overallStressLevel: -1 } }],
      heartRates: { '2026-10-06': { restingHeartRate: null } }
    })
    expect(days.has('2026-10-06')).toBe(false)
  })

  it('maps body battery peak, VO2 max (generic, else cycling) and the all-day HR stream', () => {
    const days = mergeGarminPersonalWellness({
      bodyBattery: [
        {
          date: '2026-10-11',
          bodyBatteryValuesArray: [
            [1, 18],
            [2, 42],
            [3, 5]
          ]
        },
        { date: '2026-10-12', bodyBatteryValuesArray: [[1, null]] }
      ],
      vo2max: [
        { generic: { calendarDate: '2026-10-11', vo2MaxPreciseValue: 56.1, vo2MaxValue: 56 } },
        { generic: null, cycling: { calendarDate: '2026-10-13', vo2MaxValue: 61 } }
      ],
      heartRates: {
        '2026-10-11': {
          restingHeartRate: 58,
          minHeartRate: 55,
          maxHeartRate: 112,
          heartRateValues: [
            [100, 60],
            [200, null],
            [300, 70]
          ]
        }
      }
    })
    expect(days.get('2026-10-11')).toMatchObject({ bodyBattery: 42, vo2max: 56.1, restingHr: 58 })
    expect(days.get('2026-10-11')!.raw.heartRate).toEqual({
      min: 55,
      max: 112,
      values: [
        [100, 60],
        [300, 70]
      ]
    })
    expect(days.has('2026-10-12')).toBe(false)
    expect(days.get('2026-10-13')!.vo2max).toBe(61)
  })
})
