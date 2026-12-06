import { z } from 'zod'
import { requireAuth } from '../../utils/auth-guard'
import { applyRowingZoneEstimate } from '../../utils/services/rowingZoneEstimateService'

const schema = z.object({ window: z.enum(['6w', '6m', '12m', 'all']) })

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'Apply estimated rowing zones to the Rowing profile',
    description:
      'Saves the estimated 2k (power zones + rowing2kSec) and/or max HR (HR zones) to the Rowing sport profile, creating it if missing. Parts not estimated are left unchanged.',
    responses: {
      200: { description: 'Fresh estimate reflecting the saved profile' },
      400: { description: 'Invalid window' },
      422: { description: 'No rowing data in this window' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const { window } = await readValidatedBody(event, schema.parse)
  return applyRowingZoneEstimate(user.id, window)
})
