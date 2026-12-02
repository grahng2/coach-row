import { requireAuth } from '../../../utils/auth-guard'
import { rowingTestService } from '../../../utils/services/rowingTestService'

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'Delete a rowing test result',
    responses: { 200: { description: 'Deleted' }, 404: { description: 'Not found' } }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const deleted = await rowingTestService.remove(user.id, getRouterParam(event, 'id')!)
  if (!deleted) throw createError({ statusCode: 404, message: 'Test result not found' })
  return { success: true }
})
