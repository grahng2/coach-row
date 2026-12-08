import { describe, expect, it } from 'vitest'
import { calculateNormalizedHr } from '../../../../server/utils/hr-metrics'

const avg = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length
const range = (n: number) => Array.from({ length: n }, (_, i) => i)

// 10' warm-up at 110, 5×(4' work target 175 / 2' rest target 110), 5' cool-down, HR lag τ=40 s.
function intervalSession() {
  const target: number[] = [...Array(600).fill(110)]
  for (let r = 0; r < 5; r++) target.push(...Array(240).fill(175), ...Array(120).fill(110))
  target.push(...Array(300).fill(100))
  let hr = 90
  return target.map((t) => (hr += (t - hr) / 40))
}

describe('calculateNormalizedHr', () => {
  it('steady HR ≈ average', () => {
    const hr = range(1800).map((i) => 150 + Math.sin(i / 30) * 3)
    const nhr = calculateNormalizedHr(hr, range(1800), { maxHr: 190, restingHr: 50 })!
    expect(Math.abs(nhr - avg(hr))).toBeLessThanOrEqual(1)
  })

  it('intervals: NHR well above average HR', () => {
    const hr = intervalSession()
    const nhr = calculateNormalizedHr(hr, range(hr.length), { maxHr: 190 })!
    console.log('interval avg', avg(hr).toFixed(1), 'NHR', nhr)
    expect(nhr).toBeGreaterThanOrEqual(avg(hr) + 4)
  })

  it('NHR ≥ average for a varied session; female k works', () => {
    const hr = range(1200).map((i) => 120 + ((i * 37) % 60))
    const male = calculateNormalizedHr(hr, null, { maxHr: 185 })!
    const female = calculateNormalizedHr(hr, null, { maxHr: 185, sex: 'Female' })!
    expect(male).toBeGreaterThanOrEqual(Math.round(avg(hr)))
    expect(female).toBeGreaterThanOrEqual(Math.round(avg(hr)))
    expect(female).toBeLessThanOrEqual(185)
    console.log('varied avg', avg(hr).toFixed(1), 'male', male, 'female', female)
  })

  it('noisy HR without maxHr: NHR ≥ average', () => {
    let seed = 42
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
    const hr = range(1800).map(() => 150 + (rnd() * 2 - 1) * 15)
    const nhr = calculateNormalizedHr(hr, range(1800))!
    expect(nhr).toBeGreaterThanOrEqual(Math.round(avg(hr)))
  })

  it('returns null for short or empty data', () => {
    expect(calculateNormalizedHr(Array(200).fill(150), null)).toBeNull()
    expect(calculateNormalizedHr(Array(1000).fill(0), null)).toBeNull()
  })

  it('interval stream with no samples during rests: not null, ≥ average', () => {
    const hr: number[] = []
    const time: number[] = []
    let t = 0
    for (let r = 0; r < 5; r++) {
      for (let i = 0; i < 240; i++) {
        hr.push(150 + i / 8)
        time.push(t++)
      }
      t += 120
    }
    const nhr = calculateNormalizedHr(hr, time, { maxHr: 190 })
    expect(nhr).not.toBeNull()
    expect(nhr!).toBeGreaterThanOrEqual(Math.round(avg(hr)))
  })

  it('single 225 spike without maxHr barely moves NHR', () => {
    const hr = range(1800).map((i) => 140 + Math.sin(i / 60) * 15)
    const spiked = [...hr]
    spiked[900] = 225
    const a = calculateNormalizedHr(hr, range(1800))!
    const b = calculateNormalizedHr(spiked, range(1800))!
    expect(Math.abs(a - b)).toBeLessThan(2)
  })

  it('walking HR below resting HR: not null, ≥ average', () => {
    const hr = range(1800).map((i) => 55 + Math.sin(i / 20) * 3)
    const nhr = calculateNormalizedHr(hr, range(1800), { maxHr: 190, restingHr: 60 })
    expect(nhr).not.toBeNull()
    expect(nhr!).toBeGreaterThanOrEqual(Math.round(avg(hr)))
  })

  it('smart recording (1 sample / 20 s, 60 min steady): not null, ≈ average', () => {
    const hr = range(180).map((i) => 145 + Math.sin(i / 5) * 3)
    const nhr = calculateNormalizedHr(
      hr,
      range(180).map((i) => i * 20),
      { maxHr: 190 }
    )
    expect(nhr).not.toBeNull()
    expect(Math.abs(nhr! - avg(hr))).toBeLessThanOrEqual(1)
  })

  it('NaN in time still gives a number', () => {
    const hr = range(1800).map((i) => 140 + Math.sin(i / 60) * 15)
    const time: number[] = range(1800)
    time[0] = NaN
    time[500] = NaN
    time[1799] = NaN
    expect(typeof calculateNormalizedHr(hr, time, { maxHr: 190 })).toBe('number')
  })
})
