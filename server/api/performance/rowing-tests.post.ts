import { z } from 'zod'
import { requireAuth } from '../../utils/auth-guard'
import { rowingTestService } from '../../utils/services/rowingTestService'
import { ROWING_TESTS, getRowingTest } from '../../../shared/rowing'

const schema = z.object({
  type: z.enum(ROWING_TESTS.map((t) => t.type) as [string, ...string[]]),
  // seconds for distance tests, metres for timed tests
  value: z.number().positive().max(100_000),
  date: z.coerce
    .date()
    .refine((d) => d.getTime() <= Date.now() + 86_400_000, 'Date is in the future'),
  strokeRate: z.number().min(10).max(60).nullish(),
  notes: z.string().max(500).nullish()
})

defineRouteMeta({
  openAPI: {
    tags: ['Performance'],
    summary: 'Record a rowing test result',
    description:
      'Distance tests (500m–10k) take the time in seconds; timed tests (30/60 min) take metres. The newest 2k also updates rowing sport profiles.',
    responses: { 200: { description: 'Created' }, 400: { description: 'Invalid input' } }
  }
})

export default defineEventHandler(async (event) => {
  const user = await requireAuth(event)
  const input = await readValidatedBody(event, schema.parse)

  // Plausibility: split between 1:00 and 4:00 /500m catches seconds-vs-minutes slips.
  const test = getRowingTest(input.type)!
  const split =
    test.kind === 'distance'
      ? (input.value / test.meters) * 500
      : (test.seconds / input.value) * 500
  if (split < 60 || split > 240) {
    throw createError({ statusCode: 400, message: 'Result looks implausible for this test' })
  }

  return rowingTestService.create(user.id, input)
})
