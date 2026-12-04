import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createEvent } from 'h3'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { getServerSession as getBaseSession } from '#auth'
import { getServerSession } from '../../../../server/utils/session'
import authMiddleware from '../../../../server/middleware/auth'
import { prisma } from '../../../../server/utils/db'

vi.mock('../../../../server/utils/db', () => ({
  prisma: {
    user: { findUnique: vi.fn() },
    session: { deleteMany: vi.fn() }
  }
}))

vi.mock('../../../../server/utils/repositories/coachingRepository', () => ({
  coachingRepository: { checkRelationship: vi.fn() }
}))

function makeEvent(path: string, cookie = 'next-auth.session-token=tok') {
  const req = new IncomingMessage(new Socket())
  req.url = path
  req.method = 'GET'
  req.headers = { cookie }
  return createEvent(req, new ServerResponse(req))
}

describe('per-request session resolution', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('resolves the base session once per request across middleware and getServerSession', async () => {
    vi.mocked(getBaseSession).mockResolvedValue({
      user: { id: 'u1', isAdmin: false, deactivatedAt: null },
      expires: 'x'
    } as any)
    const event = makeEvent('/api/workouts/tags')

    await authMiddleware(event)
    const first = await getServerSession(event)
    const second = await getServerSession(event)

    expect(first?.user?.id).toBe('u1')
    expect(second).toBe(first)
    expect(getBaseSession).toHaveBeenCalledTimes(1)
    expect(prisma.user.findUnique).not.toHaveBeenCalled()
    expect(prisma.session.deleteMany).not.toHaveBeenCalled()
  })

  it('blocks deactivated users: middleware revokes sessions and getServerSession returns null', async () => {
    vi.mocked(getBaseSession).mockResolvedValue({
      user: { id: 'u1', deactivatedAt: '2026-01-01T00:00:00.000Z' },
      expires: 'x'
    } as any)

    await expect(authMiddleware(makeEvent('/api/workouts/tags'))).rejects.toMatchObject({
      statusCode: 401
    })
    expect(prisma.session.deleteMany).toHaveBeenCalledWith({ where: { userId: 'u1' } })

    expect(await getServerSession(makeEvent('/api/workouts/tags'))).toBeNull()
  })

  it('still applies admin impersonation from the cookie', async () => {
    vi.mocked(getBaseSession).mockResolvedValue({
      user: { id: 'admin', isAdmin: true, email: 'a@x', deactivatedAt: null },
      expires: 'x'
    } as any)
    vi.mocked(prisma.user.findUnique).mockResolvedValue({ id: 'target', email: 't@x' } as any)

    const session = await getServerSession(
      makeEvent('/api/x', 'next-auth.session-token=tok; auth.impersonated_user_id=target')
    )

    expect(session?.user).toMatchObject({
      id: 'target',
      isImpersonating: true,
      originalUserId: 'admin'
    })
  })
})
