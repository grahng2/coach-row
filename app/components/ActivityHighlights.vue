<template>
  <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
    <!-- Total Distance -->
    <UCard
      class="bg-gradient-to-br from-white to-gray-50 dark:from-gray-800 dark:to-gray-900 border-l-4 border-l-blue-500"
    >
      <div class="flex flex-col">
        <span class="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1"
          >Total Distance</span
        >
        <div class="flex items-end gap-2">
          <span class="text-2xl font-bold text-gray-900 dark:text-white">
            {{ formatDistance(data?.period.totalDistance) }}
          </span>
          <span class="text-sm text-gray-500 mb-1">km</span>
        </div>
      </div>
    </UCard>

    <!-- Total Duration -->
    <UCard
      class="bg-gradient-to-br from-white to-gray-50 dark:from-gray-800 dark:to-gray-900 border-l-4 border-l-green-500"
    >
      <div class="flex flex-col">
        <span class="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1"
          >Total Duration</span
        >
        <div class="flex items-end gap-2">
          <span class="text-2xl font-bold text-gray-900 dark:text-white">
            {{ formatDuration(data?.period.totalDuration) }}
          </span>
          <span class="text-sm text-gray-500 mb-1">hrs</span>
        </div>
      </div>
    </UCard>

    <!-- Sessions + plain-language load trend -->
    <UCard
      class="bg-gradient-to-br from-white to-gray-50 dark:from-gray-800 dark:to-gray-900 border-l-4 border-l-orange-500"
    >
      <div class="flex flex-col">
        <span class="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">{{
          t('highlights_sessions', 'Sessions')
        }}</span>
        <div class="flex items-end gap-2">
          <span class="text-2xl font-bold text-gray-900 dark:text-white">
            {{ data?.period.workoutCount ?? 0 }}
          </span>
          <UBadge v-if="loadStatus" color="neutral" size="xs" variant="subtle" class="mb-1">
            {{ loadStatus }}
          </UBadge>
        </div>
      </div>
    </UCard>
  </div>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'

  const { t } = useTranslate('performance')

  interface ActivityHighlightsResponse {
    period: {
      days: number
      totalDuration: number
      totalDistance: number
      workoutCount: number
    }
    load: {
      acuteLoad: number
      chronicLoad: number
      workloadRatio: number
    }
  }

  const props = defineProps<{
    period: number | string
    sport?: string
    tags?: string[]
  }>()

  const { data } = await useFetch<ActivityHighlightsResponse, Error, string & {}>(
    '/api/activity/highlights',
    {
      query: computed(() => ({
        days: props.period,
        sport: props.sport,
        tags: props.tags?.join(',')
      }))
    }
  )

  const formatDistance = (meters: number | undefined) => {
    if (!meters) return '0'
    return (meters / 1000).toFixed(1)
  }

  const formatDuration = (seconds: number | undefined) => {
    if (!seconds) return '0'
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    return `${hours}:${minutes.toString().padStart(2, '0')}`
  }

  // Acute:chronic load ratio shown as plain words; no number, no jargon.
  const loadStatus = computed(() => {
    const ratio = data.value?.load.workloadRatio
    if (!ratio) return null
    if (ratio > 1.3) return t.value('highlights_status_ramping', 'Ramping up fast')
    if (ratio < 0.8) return t.value('highlights_status_easier', 'Easier period')
    return t.value('highlights_status_building', 'Building steadily')
  })
</script>
