import { wellnessRepository } from './repositories/wellnessRepository'
import { bodyMeasurementService } from './services/bodyMeasurementService'

/**
 * Merge wellness fields into the user's record for `date` (UTC midnight). Null/undefined
 * fields leave stored values untouched. Weight/body fat are mirrored into body measurements.
 * Shared by POST /api/wellness and the chat `log_wellness` tool.
 */
export async function logWellnessEntry(
  userId: string,
  date: Date,
  data: Record<string, any>,
  source: string,
  rawJson: any = null
) {
  const { record } = await wellnessRepository.upsert(
    userId,
    date,
    { ...data, userId, date, rawJson },
    { ...data, rawJson },
    source
  )

  await bodyMeasurementService.recordWellnessMetrics(
    userId,
    {
      id: record.id,
      date: record.date,
      weight: record.weight,
      bodyFat: record.bodyFat,
      rawJson: record.rawJson
    },
    source
  )

  return record
}
