import { prisma } from '../db'
import { refreshRowingGoalProgress } from './rowingGoalService'
import { autoUpdateRowingThresholds } from './rowingThresholdService'
import {
  ROWING_TESTS,
  isRowingSportProfile,
  rowingPowerZonesFromSplit
} from '../../../shared/rowing'

const TEST_TYPES = ROWING_TESTS.map((t) => t.type)

export const rowingTestService = {
  async list(userId: string) {
    return prisma.metricHistory.findMany({
      where: { userId, type: { in: TEST_TYPES } },
      orderBy: { date: 'desc' },
      select: { id: true, type: true, value: true, date: true, notes: true, workoutId: true }
    })
  },

  /**
   * Records a test. A 2k that is the newest 2k on record also becomes the 2k reference
   * (zoneConfiguration.rowing2kSec + power zones) of every rowing sport profile.
   */
  async create(
    userId: string,
    input: {
      type: string
      value: number
      date: Date
      notes?: string | null
      strokeRate?: number | null
      workoutId?: string | null
    }
  ) {
    const notes = [
      input.strokeRate ? `r${Math.round(input.strokeRate)}` : null,
      input.notes?.trim()
    ]
      .filter(Boolean)
      .join(' · ')
    const test = await prisma.metricHistory.create({
      data: {
        userId,
        type: input.type,
        value: input.value,
        date: input.date,
        source: 'MANUAL',
        sportProfileName: 'Rowing',
        notes: notes || null,
        workoutId: input.workoutId || null
      }
    })

    let updatedProfiles = 0
    if (input.type === 'ROWING_TEST_2K') {
      const newer = await prisma.metricHistory.count({
        where: { userId, type: 'ROWING_TEST_2K', date: { gt: input.date } }
      })
      if (newer === 0) updatedProfiles = await this.apply2kToProfiles(userId, input.value)
    }
    await refreshRowingGoalProgress(userId).catch((err) =>
      console.error('Failed to refresh rowing goal progress:', err)
    )
    await updateThresholds(userId, 'Rowing test logged', true)
    return { test, updatedProfiles }
  },

  /**
   * Sets rowing2kSec (+ rowing2kSetAt = `setAt`) on every rowing profile, or only on those
   * `only` accepts. Power zones are rewritten from the 2k only on profiles without adaptive
   * thresholds; the others get them from autoUpdateRowingThresholds.
   */
  async apply2kToProfiles(
    userId: string,
    twoKSec: number,
    setAt = new Date(),
    only: (config: Record<string, any>) => boolean = () => true
  ) {
    const profiles = await prisma.sportSettings.findMany({ where: { userId } })
    let count = 0
    for (const profile of profiles.filter((p) => isRowingSportProfile(p.types))) {
      const config = (profile.zoneConfiguration as Record<string, any>) || {}
      if (!only(config)) continue
      const zoneConfiguration = {
        ...config,
        rowing2kSec: Math.round(twoKSec * 10) / 10,
        rowing2kSetAt: setAt.toISOString()
      }
      await prisma.sportSettings.update({
        where: { id: profile.id },
        data: config.rowingThresholds?.current
          ? { zoneConfiguration }
          : { zoneConfiguration, powerZones: rowingPowerZonesFromSplit(twoKSec / 4) as any }
      })
      count++
    }
    return count
  },

  /**
   * Deletes a test. If it was the 2k behind a profile's rowing2kSec (±0.5 s), that 2k rolls back
   * to the newest remaining 2k test (dated by the test), or is removed when none is left; the
   * thresholds then re-resolve ungated, so a mis-logged 2k doesn't linger in the zones.
   * Other deletes re-resolve with the normal (capped) gates.
   */
  async remove(userId: string, id: string) {
    const where = { id, userId, type: { in: TEST_TYPES } }
    const test = await prisma.metricHistory.findFirst({
      where,
      select: { type: true, value: true }
    })
    if (!test) return false
    await prisma.metricHistory.deleteMany({ where })

    const isRef = (c: Record<string, any>) =>
      typeof c.rowing2kSec === 'number' && Math.abs(c.rowing2kSec - test.value) <= 0.5
    let rolledBack = 0
    if (test.type === 'ROWING_TEST_2K') {
      const newest = await prisma.metricHistory.findFirst({
        where: { userId, type: 'ROWING_TEST_2K' },
        orderBy: { date: 'desc' },
        select: { value: true, date: true }
      })
      if (newest) {
        rolledBack = await this.apply2kToProfiles(userId, newest.value, newest.date, isRef)
      } else {
        const profiles = await prisma.sportSettings.findMany({ where: { userId } })
        for (const p of profiles.filter((p) => isRowingSportProfile(p.types))) {
          const config = (p.zoneConfiguration as Record<string, any>) || {}
          if (!isRef(config)) continue
          const { rowing2kSec: _sec, rowing2kSetAt: _at, ...rest } = config
          await prisma.sportSettings.update({
            where: { id: p.id },
            data: { zoneConfiguration: rest }
          })
          rolledBack++
        }
      }
    }
    await updateThresholds(userId, 'Rowing test deleted', rolledBack > 0)
    return true
  }
}

// Forced: a test logged right after a sync must not be swallowed by the auto-update throttle.
// Ungated for a new test (an explicit result is authoritative) and for a delete that rolled back the
// stored 2k (thresholds follow the restored 2k); other deletes keep the capped decrease.
async function updateThresholds(userId: string, reason: string, ungated = false) {
  await autoUpdateRowingThresholds(userId, reason, { force: true, ungated }).catch((err) =>
    console.error('Failed to update rowing thresholds:', err)
  )
}
