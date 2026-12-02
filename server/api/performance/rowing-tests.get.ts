import { requireAuth } from '../../utils/auth-guard'
import { rowingTestService } from '../../utils/services/rowingTestService'

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'List rowing test results',
    responses: {
      200: { description: 'Test results, newest first' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  return { tests: await rowingTestService.list(user.id) }
})
