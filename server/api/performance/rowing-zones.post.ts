import { z } from 'zod'
import { requireAuth } from '../../utils/auth-guard'
import {
  applyRowingThresholds,
  estimateRowingThresholds,
  setRowingZoneModel
} from '../../utils/services/rowingThresholdService'

const watts = z.number().min(50).max(800)
const hr = z.number().int().min(80).max(230)
const lt = (a?: number, b?: number) => a == null || b == null || a < b

const manualSchema = z
  .object({
    lt1Watts: watts.optional(),
    lt2Watts: watts.optional(),
    lt1Hr: hr.optional(),
    lt2Hr: hr.optional(),
    maxHr: hr.optional(),
    date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    note: z.string().max(500).optional()
  })
  .refine((m) => lt(m.lt1Watts, m.lt2Watts), { message: 'LT1 watts must be below LT2 watts' })
  .refine((m) => lt(m.lt1Hr, m.lt2Hr) && lt(m.lt2Hr, m.maxHr) && lt(m.lt1Hr, m.maxHr), {
    message: 'Heart rates must be LT1 < LT2 < max HR'
  })

const schema = z.object({
  window: z.enum(['6w', '6m', '12m', 'all']).optional(),
  model: z.enum(['six', 'three']).optional(),
  manual: manualSchema.nullable().optional()
})

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'Update rowing thresholds / zone model',
    description:
      'Body `{window?, model?, manual?}`. Only `model` → switches the zone view (six bands / three zones). Otherwise resolves LT1/LT2 from the window (plus manual lab/test values; `manual: null` clears them) and saves them and the zones to the Rowing profile.',
    responses: {
      200: { description: 'Fresh estimate reflecting the saved profile' },
      400: { description: 'Invalid body' },
      422: { description: 'No rowing data in this window' }
    }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const body = await readValidatedBody(event, schema.parse)
  if (body.model && body.window === undefined && body.manual === undefined) {
    await setRowingZoneModel(user.id, body.model)
    return estimateRowingThresholds(user.id)
  }
  const reason = body.manual ? 'Lab values entered' : 'Updated from Performance page'
  return applyRowingThresholds(user.id, body, reason)
})
