import { describe, it, expect, vi, beforeEach } from 'vitest'
import { profileTools } from '../../../../../server/utils/ai-tools/profile'
import { sportSettingsRepository } from '../../../../../server/utils/repositories/sportSettingsRepository'

vi.mock('../../../../../server/utils/repositories/userRepository', () => ({
  userRepository: { getById: vi.fn(), update: vi.fn() }
}))
vi.mock('../../../../../server/utils/repositories/sportSettingsRepository', () => ({
  sportSettingsRepository: { getByUserId: vi.fn(), upsertSettings: vi.fn() }
}))
vi.mock('../../../../../server/utils/task-dispatcher', () => ({ dispatchTask: vi.fn() }))
vi.mock('../../../../../server/utils/db', () => ({ prisma: {} }))

const ctx = { toolCallId: '1', messages: [] } as any
const tools = profileTools('u1', 'UTC', { aiRequireToolApproval: true } as any)
const run = (args: any) => (tools.update_sport_settings.execute as any)(args, ctx)

describe('update_sport_settings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(sportSettingsRepository.getByUserId).mockResolvedValue([{ id: 'p1' }] as any)
    vi.mocked(sportSettingsRepository.upsertSettings).mockResolvedValue([
      { id: 'p1', name: 'Rowing', ftp: 250, maxHr: 190 }
    ] as any)
  })

  it('rejects an empty payload without writing', async () => {
    for (const args of [{}, { id: 'p1' }]) {
      expect((await run(args)).error).toMatch(/No fields/)
    }
    expect(sportSettingsRepository.upsertSettings).not.toHaveBeenCalled()
  })

  it('requires name and types to create', async () => {
    expect((await run({ ftp: 200 })).error).toMatch(/name and types/)
    expect((await run({ name: 'X', types: [] })).error).toMatch(/name and types/)
    expect(sportSettingsRepository.upsertSettings).not.toHaveBeenCalled()
  })

  it('rejects ids the user does not own', async () => {
    expect((await run({ id: 'other', ftp: 200 })).error).toMatch(/not found/)
    expect(sportSettingsRepository.upsertSettings).not.toHaveBeenCalled()
  })

  it('updates only the changed fields', async () => {
    const res = await run({ id: 'p1', ftp: 250 })
    expect(sportSettingsRepository.upsertSettings).toHaveBeenCalledWith('u1', [
      { id: 'p1', ftp: 250 }
    ])
    expect(res.success).toBe(true)
    expect(res.updated_fields).toEqual(['ftp'])
  })

  it('creates with name and types', async () => {
    await run({ name: 'Rowing', types: ['Rowing'] })
    expect(sportSettingsRepository.upsertSettings).toHaveBeenCalledWith('u1', [
      { name: 'Rowing', types: ['Rowing'], source: 'manual' }
    ])
  })

  it('gates on aiRequireToolApproval', async () => {
    expect(await (tools.update_sport_settings.needsApproval as any)({}, ctx)).toBe(true)
  })
})

describe('get_sport_settings', () => {
  it('adds 2k and split/watt zones for rowing profiles only', async () => {
    vi.mocked(sportSettingsRepository.getByUserId).mockResolvedValue([
      { id: 'r', types: ['Rowing'], maxHr: 197, zoneConfiguration: { rowing2kSec: 388 } },
      { id: 'c', types: ['Ride'], ftp: 250 }
    ] as any)
    const res: any = await (tools.get_sport_settings.execute as any)({}, ctx)
    const [row, ride] = res.profiles
    expect(row.rowing_2k).toBe('6:28.0 (1:37.0 /500m · 383 W)')
    expect(row.rowing_zones).toHaveLength(6)
    expect(row.rowing_zones[1]).toMatch(/^UT2: .+ \/500m · \d+–\d+ W · 18–20 spm · HR/)
    expect(ride.rowing_zones).toBeUndefined()
  })
})
