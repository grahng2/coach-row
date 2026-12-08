import { describe, it, expect, vi, beforeEach } from 'vitest'
import { eventTools } from '../../../../../server/utils/ai-tools/events'
import { prisma } from '../../../../../server/utils/db'
import { syncEventToIntervals } from '../../../../../server/utils/intervals-sync'

vi.mock('../../../../../server/utils/db', () => ({
  prisma: {
    event: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      delete: vi.fn()
    },
    goal: { count: vi.fn() },
    integration: { findFirst: vi.fn() }
  }
}))
vi.mock('../../../../../server/utils/intervals-sync', () => ({
  syncEventToIntervals: vi.fn()
}))

const opts = { toolCallId: '1', messages: [] } as any
const ev = {
  id: 'e1',
  userId: 'user-1',
  title: 'Head of the River',
  date: new Date('2027-03-20T00:00:00Z'),
  priority: 'A',
  type: 'Rowing',
  isVirtual: false,
  goals: []
}

describe('event chat tools', () => {
  const tools = eventTools('user-1', 'UTC', { aiRequireToolApproval: true } as any)
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(prisma.integration.findFirst).mockResolvedValue(null)
  })

  it('get_events filters by user and date range', async () => {
    vi.mocked(prisma.event.findMany).mockResolvedValue([ev] as any)
    const res: any = await tools.get_events.execute!(
      { start_date: '2027-01-01', end_date: '2027-12-31' },
      opts
    )
    expect(prisma.event.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          userId: 'user-1',
          date: {
            gte: new Date('2027-01-01T00:00:00Z'),
            lte: new Date('2027-12-31T23:59:59.999Z')
          }
        }
      })
    )
    expect(res.events[0]).toMatchObject({ id: 'e1', date: '2027-03-20', priority: 'A' })
  })

  it('create_event maps fields and rejects goals of other users', async () => {
    vi.mocked(prisma.event.create).mockResolvedValue(ev as any)
    vi.mocked(prisma.event.findFirst).mockResolvedValue(ev as any)
    vi.mocked(prisma.goal.count).mockResolvedValue(1)
    const res: any = await tools.create_event.execute!(
      {
        title: 'Head of the River',
        date: '2027-03-20',
        priority: 'A',
        distance: 6.8,
        goal_ids: ['g1']
      },
      opts
    )
    expect(prisma.event.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        title: 'Head of the River',
        date: new Date('2027-03-20'),
        priority: 'A',
        distance: 6.8,
        isVirtual: false,
        syncStatus: 'LOCAL_ONLY',
        goals: { connect: [{ id: 'g1' }] }
      })
    })
    expect(syncEventToIntervals).not.toHaveBeenCalled()
    expect(res).toMatchObject({ success: true, event: { id: 'e1' } })

    vi.mocked(prisma.goal.count).mockResolvedValue(0)
    const bad: any = await tools.create_event.execute!(
      { title: 'X', date: '2027-03-20', goal_ids: ['someone-elses'] },
      opts
    )
    expect(bad).toEqual({ error: 'Goal not found' })
  })

  it('update_event only changes given fields and checks ownership', async () => {
    vi.mocked(prisma.event.findFirst).mockResolvedValue(ev as any)
    vi.mocked(prisma.event.findUnique).mockResolvedValue({ userId: 'user-1' } as any)
    vi.mocked(prisma.event.update).mockResolvedValue(ev as any)
    await tools.update_event.execute!({ event_id: 'e1', priority: 'B' }, opts)
    expect(prisma.event.update).toHaveBeenCalledWith({
      where: { id: 'e1' },
      data: { priority: 'B', syncStatus: 'LOCAL_ONLY', goals: undefined }
    })

    vi.mocked(prisma.event.findFirst).mockResolvedValue(null)
    const res: any = await tools.update_event.execute!({ event_id: 'other', title: 'Y' }, opts)
    expect(res).toEqual({ error: 'Event not found' })
    expect(prisma.event.findFirst).toHaveBeenLastCalledWith({
      where: { id: 'other', userId: 'user-1' }
    })
  })

  it('delete_event syncs Intervals events and refuses foreign ids', async () => {
    vi.mocked(prisma.event.findFirst).mockResolvedValue({
      ...ev,
      externalId: '123',
      source: 'intervals'
    } as any)
    vi.mocked(prisma.event.findUnique).mockResolvedValue({ userId: 'user-1' } as any)
    expect(await tools.delete_event.execute!({ event_id: 'e1' }, opts)).toEqual({
      success: true,
      deleted_event_id: 'e1'
    })
    expect(syncEventToIntervals).toHaveBeenCalledWith('DELETE', expect.anything(), 'user-1')
    expect(prisma.event.delete).toHaveBeenCalledWith({ where: { id: 'e1' } })

    vi.mocked(prisma.event.findFirst).mockResolvedValue(null)
    expect(await tools.delete_event.execute!({ event_id: 'x' }, opts)).toEqual({
      error: 'Event not found'
    })
  })
})
