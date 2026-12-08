import { z } from 'zod'
import { requireAuth } from '../../utils/auth-guard'
import { estimateRowingThresholds } from '../../utils/services/rowingThresholdService'

const schema = z.object({ window: z.enum(['6w', '6m', '12m', 'all']).default('6m') })

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'Estimate rowing LT1/LT2 thresholds and zones',
    description:
      'Estimates LT1/LT2 (power + HR) and max HR from rowing in the window (6w, 6m, 12m, all), with the 6-band and 3-zone views, the last 28 days of intensity distribution and the saved Rowing profile thresholds (model, manual values, history).',
    responses: {
      200: { description: 'Threshold estimate (RowingThresholdEstimate)' },
      400: { description: 'Invalid window' },
      401: { description: 'Unauthorized' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const { window } = await getValidatedQuery(event, schema.parse)
  return estimateRowingThresholds(user.id, window)
})
