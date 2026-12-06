import './init'
import { logger, task } from '@trigger.dev/sdk/v3'
import { userIngestionQueue } from './queues'
import type { IngestionResult } from './types'
import { runIngestStrava } from '../server/utils/services/stravaService'
import { refreshRowingGoalProgress } from '../server/utils/services/rowingGoalService'

export const ingestStravaTask = task({
  id: 'ingest-strava',
  queue: userIngestionQueue,
  maxDuration: 1800, // 30 minutes
  run: async (payload: {
    userId: string
    startDate: string
    endDate: string
  }): Promise<IngestionResult> => {
    logger.log('Starting Strava ingestion via Trigger.dev', {
      userId: payload.userId,
      startDate: payload.startDate,
      endDate: payload.endDate
    })
    const result = await runIngestStrava(payload)
    if (result.success) {
      await refreshRowingGoalProgress(payload.userId).catch((error) =>
        logger.warn('Failed to refresh rowing goal progress', { userId: payload.userId, error })
      )
    }
    return result
  }
})
