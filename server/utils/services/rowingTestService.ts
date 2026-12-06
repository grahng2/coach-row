import { prisma } from '../db'
import { refreshRowingGoalProgress } from './rowingGoalService'
import {
  ROWING_TESTS,
  isRowingSportProfile,
  rowingPowerZones,
  splitToWatts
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
    return { test, updatedProfiles }
  },

  async apply2kToProfiles(userId: string, twoKSec: number) {
    const profiles = await prisma.sportSettings.findMany({ where: { userId } })
    const watts = Math.round(splitToWatts(twoKSec / 4) || 0)
    let count = 0
    for (const profile of profiles.filter((p) => isRowingSportProfile(p.types))) {
      const zoneConfiguration = {
        ...((profile.zoneConfiguration as Record<string, unknown>) || {}),
        rowing2kSec: Math.round(twoKSec * 10) / 10
      }
      await prisma.sportSettings.update({
        where: { id: profile.id },
        data: { zoneConfiguration, powerZones: rowingPowerZones(watts) as any }
      })
      count++
    }
    return count
  },

  // ponytail: deleting the newest 2k does not roll the profile reference back to the previous 2k.
  async remove(userId: string, id: string) {
    const { count } = await prisma.metricHistory.deleteMany({
      where: { id, userId, type: { in: TEST_TYPES } }
    })
    return count > 0
  }
}
