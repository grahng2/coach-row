import { describe, expect, it, vi } from 'vitest'
import { getPowerThresholdForWorkout } from '../../../../server/utils/normalize-tss'
import { sportSettingsRepository } from '../../../../server/utils/repositories/sportSettingsRepository'

vi.mock('../../../../server/utils/db', () => ({
  prisma: { user: { findUnique: vi.fn().mockResolvedValue({ ftp: 230 }) } }
}))
vi.mock('../../../../server/utils/repositories/sportSettingsRepository', () => ({
  sportSettingsRepository: { getForActivityType: vi.fn() }
}))

const defaultProfile = { isDefault: true, types: [], ftp: 250 }

describe('getPowerThresholdForWorkout', () => {
  it('uses the default (cycling) FTP only for rides', async () => {
    vi.mocked(sportSettingsRepository.getForActivityType).mockResolvedValue(defaultProfile)
    expect(await getPowerThresholdForWorkout('u', 'Ride')).toBe(250)
    expect(await getPowerThresholdForWorkout('u', 'Run')).toBeNull()
    expect(await getPowerThresholdForWorkout('u', 'Rowing')).toBeNull()
  })

  it('falls back to the user FTP for rides when the profile has none', async () => {
    vi.mocked(sportSettingsRepository.getForActivityType).mockResolvedValue({
      ...defaultProfile,
      ftp: null
    })
    expect(await getPowerThresholdForWorkout('u', 'VirtualRide')).toBe(230)
    expect(await getPowerThresholdForWorkout('u', 'Run')).toBeNull()
  })

  it('uses a run profile FTP for runs', async () => {
    vi.mocked(sportSettingsRepository.getForActivityType).mockResolvedValue({
      isDefault: false,
      types: ['Run'],
      ftp: 320
    })
    expect(await getPowerThresholdForWorkout('u', 'Run')).toBe(320)
  })

  it('uses the rowing threshold (80% of 2k watts) for rows', async () => {
    vi.mocked(sportSettingsRepository.getForActivityType).mockResolvedValue({
      isDefault: false,
      types: ['Rowing'],
      ftp: null,
      zoneConfiguration: { rowing2kSec: 400 }
    })
    // 2k 6:40 -> 1:40/500m -> 350 W; 80% = 280
    expect(await getPowerThresholdForWorkout('u', 'Rowing')).toBe(280)
  })
})
