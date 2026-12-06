import { describe, it, expect, vi } from 'vitest'
import { resolveRelativeDateReference } from '../../../../server/utils/date'

vi.mock('../../../../server/utils/db', () => ({ prisma: {} }))

// 2026-12-06 is a Sunday.
const resolve = (ref: string, base = '2026-12-06') => {
  const r = resolveRelativeDateReference(ref, 'Europe/Stockholm', base)
  if (!r.success) throw new Error(r.error)
  return r.rangeEndDateString ? [r.resolvedDateString, r.rangeEndDateString] : r.resolvedDateString
}

describe('resolveRelativeDateReference', () => {
  it.each([
    // existing behaviour
    ['yesterday', '2026-12-05'],
    ['Monday', '2026-12-07'],
    ['last monday', '2026-11-30'],
    // ISO
    ['2026-11-28', '2026-11-28'],
    // N ago
    ['30 days ago', '2026-11-06'],
    ['a week ago', '2026-11-29'],
    ['2 weeks ago', '2026-11-22'],
    ['1 month ago', '2026-11-06'],
    ['för 2 veckor sedan', '2026-11-22'],
    ['för 3 dagar sedan', '2026-12-03'],
    ['för en månad sedan', '2026-11-06'],
    // day + month
    ['30th november', '2026-11-30'],
    ['30 november', '2026-11-30'],
    ['den 30 november', '2026-11-30'],
    ['30th of Nov', '2026-11-30'],
    ['November 30', '2026-11-30'],
    ['nov 30th, 2025', '2025-11-30'],
    ['1 maj', '2027-05-01'],
    ['1 maj 2026', '2026-05-01'],
    ['24 december', '2026-12-24'],
    ['last december 24', '2025-12-24'],
    ['förra 24 december', '2025-12-24'],
    ['December 20', '2026-12-20'],
    ['den 20 december', '2026-12-20'],
    ['January 5', '2027-01-05'],
    ['5 januari', '2027-01-05'],
    ['next december 24', '2026-12-24'],
    ['6 december', '2026-12-06'],
    // Swedish words
    ['idag', '2026-12-06'],
    ['igår', '2026-12-05'],
    ['i går', '2026-12-05'],
    ['imorgon', '2026-12-07'],
    ['i förrgår', '2026-12-04'],
    ['i måndags', '2026-11-30'],
    ['på måndag', '2026-12-07'],
    ['fredag', '2026-12-11'],
    ['nästa fredag', '2026-12-11'],
    // weeks → Monday..Sunday
    ['week 49', ['2026-11-30', '2026-12-06']],
    ['vecka 49', ['2026-11-30', '2026-12-06']],
    ['v49', ['2026-11-30', '2026-12-06']],
    ['vecka 1', ['2025-12-29', '2026-01-04']],
    ['förra veckan', ['2026-11-23', '2026-11-29']],
    ['last week', ['2026-11-23', '2026-11-29']],
    ['denna vecka', ['2026-11-30', '2026-12-06']],
    ['nästa vecka', ['2026-12-07', '2026-12-13']]
  ])('%s', (ref, expected) => {
    expect(resolve(ref)).toEqual(expected)
  })

  it('maps a far-future week number to last year', () => {
    expect(resolve('vecka 49', '2026-01-10')).toEqual(['2025-12-01', '2025-12-07'])
  })

  it('clamps month arithmetic to the end of month', () => {
    expect(resolve('1 month ago', '2026-03-31')).toBe('2026-02-28')
  })

  it('treats "i måndags" said on a Monday as a week ago', () => {
    expect(resolve('i måndags', '2026-12-07')).toBe('2026-11-30')
  })

  it('keeps the evening hint for igår kväll', () => {
    const r = resolveRelativeDateReference('i går kväll', 'UTC', '2026-12-06')
    expect(r.success && r.assumedTimeOfDay).toBe('evening')
  })

  it.each(['blah', '31 february', '30 blah', 'week 60'])('rejects %s', (ref) => {
    expect(resolveRelativeDateReference(ref, 'UTC', '2026-12-06').success).toBe(false)
  })
})
