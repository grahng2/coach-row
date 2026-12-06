import { z } from 'zod'
import { requireAuth } from '../../utils/auth-guard'
import { estimateRowingZones } from '../../utils/services/rowingZoneEstimateService'

const schema = z.object({ window: z.enum(['6w', '6m', '12m', 'all']).default('6m') })

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'Estimate rowing training zones',
    description:
      'Estimates a 2k (Paul’s law from tests and fastest 2k/5k/6k pieces) and max HR from rowing in the window (6w, 6m, 12m, all), with power and HR zones and the current Rowing profile values.',
    responses: {
      200: { description: 'Zone estimate' },
      400: { description: 'Invalid window' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const { window } = await getValidatedQuery(event, schema.parse)
  return estimateRowingZones(user.id, window)
})
