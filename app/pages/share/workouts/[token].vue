<template>
  <div class="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
    <div v-if="loading" class="flex items-center justify-center py-12">
      <div class="text-center">
        <div class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary-500" />
        <p class="mt-4 text-sm text-gray-600 dark:text-gray-400">Loading shared workout...</p>
      </div>
    </div>

    <div v-else-if="error" class="text-center py-12">
      <div class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-8 max-w-md mx-auto">
        <UIcon
          name="i-heroicons-exclamation-triangle"
          class="w-12 h-12 text-red-500 mx-auto mb-4"
        />
        <h3 class="text-lg font-semibold text-gray-900 dark:text-white mb-2">Unavailable</h3>
        <p class="text-gray-600 dark:text-gray-400 mb-6">{{ error }}</p>
        <UButton to="/" color="primary" variant="solid">Go Home</UButton>
      </div>
    </div>

    <div v-else-if="workout" class="space-y-6">
      <div
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 h-full border border-gray-200 dark:border-gray-700"
      >
        <div class="flex items-start justify-between mb-4">
          <div class="flex-1">
            <div class="flex items-center gap-3 mb-2">
              <UAvatar
                :src="workout.user?.image || undefined"
                :alt="workout.user?.name || 'User'"
                size="xs"
              />
              <span class="text-sm text-gray-500 dark:text-gray-400">
                {{ workout.user?.name || 'Coach Row User' }} shared a workout
              </span>
            </div>
            <h1 class="text-2xl font-bold text-gray-900 dark:text-white mb-2">
              {{ workout.title }}
            </h1>
            <div class="flex flex-wrap gap-3 text-sm text-gray-600 dark:text-gray-400">
              <div class="flex items-center gap-1">
                <span class="i-heroicons-calendar w-4 h-4" />
                {{ formatDate(workout.date) }}
              </div>
              <div v-if="workout.type" class="flex items-center gap-1">
                <span class="i-heroicons-tag w-4 h-4" />
                {{ workout.type }}
              </div>
              <div class="flex items-center gap-1">
                <span class="i-heroicons-clock w-4 h-4" />
                {{ formatDuration(workout.durationSec) }}
              </div>
            </div>
          </div>
          <div class="flex gap-2">
            <span
              v-if="workout.deviceName"
              class="px-3 py-1 rounded-full text-xs font-semibold bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-200"
            >
              {{ workout.deviceName }}
            </span>
            <span :class="getSourceBadgeClass(workout.source)">
              {{ getWorkoutSourceLabel(workout) }}
            </span>
          </div>
        </div>

        <!-- Key Stats Grid (rowing: split first) -->
        <div v-if="keyStats.length" class="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div
            v-for="stat in keyStats"
            :key="stat.key"
            class="rounded-lg p-3 bg-gray-50 dark:bg-gray-900/40 border border-gray-200 dark:border-gray-700"
          >
            <div class="text-xs text-gray-500 dark:text-gray-400 mb-1">{{ stat.label }}</div>
            <div class="text-xl font-bold text-gray-900 dark:text-white">
              {{ stat.value }}<span v-if="stat.unit" class="text-sm"> {{ stat.unit }}</span>
            </div>
          </div>
        </div>

        <div v-if="workout.description" class="mt-4 p-4 bg-gray-50 dark:bg-gray-800/50 rounded-lg">
          <p class="text-sm text-gray-700 dark:text-gray-300 whitespace-pre-wrap">
            {{ workout.description }}
          </p>
        </div>
      </div>
      <!-- Plan Adherence (if linked) -->
      <div v-if="workout.plannedWorkout" class="mb-6">
        <PlanAdherence
          :adherence="workout.planAdherence"
          :regenerating="false"
          :planned-workout="workout.plannedWorkout"
          :read-only="true"
        />
      </div>

      <!-- AI Analysis Section -->
      <div
        v-if="workout.aiAnalysisJson"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <div class="flex items-center gap-2 mb-4">
          <span class="i-heroicons-sparkles w-5 h-5 text-primary-500" />
          <h2 class="text-lg font-bold text-gray-900 dark:text-white">Coach summary</h2>
        </div>

        <p class="text-base text-gray-800 dark:text-gray-200 leading-relaxed whitespace-pre-wrap">
          {{ workout.aiAnalysisJson.executive_summary }}
        </p>

        <div v-if="workout.aiAnalysisJson.recommendations?.length" class="mt-6 space-y-4">
          <h3 class="text-base font-semibold text-gray-900 dark:text-white">Try next time</h3>
          <div
            v-for="(rec, index) in workout.aiAnalysisJson.recommendations.slice(0, 2)"
            :key="index"
            class="border-l-4 pl-4 py-1"
            :class="getPriorityBorderClass(rec.priority)"
          >
            <h4 class="text-sm font-semibold text-gray-900 dark:text-white mb-1">
              {{ rec.title }}
            </h4>
            <p class="text-sm text-gray-600 dark:text-gray-400 whitespace-pre-wrap">
              {{ rec.description }}
            </p>
          </div>
        </div>
      </div>

      <!-- Power Curve Section (for activities with power data) -->
      <div
        v-if="shouldShowPowerCurve(workout)"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <h2 class="text-xl font-bold text-gray-900 dark:text-white mb-4">Power Duration Curve</h2>
        <PowerCurveChart :workout-id="workout.id" :public-token="token" />
      </div>

      <!-- Interval Analysis Section -->
      <div
        v-if="shouldShowPacing(workout)"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <h2 class="text-xl font-bold text-gray-900 dark:text-white mb-4">
          Intervals & Peak Efforts
        </h2>
        <IntervalsAnalysis
          :workout-id="workout.id"
          :public-token="token"
          :rowing="isRowingWorkoutType(workout.type)"
        />
      </div>

      <!-- Pacing Analysis Section -->
      <div
        v-if="shouldShowPacing(workout)"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <h2 class="text-xl font-bold text-gray-900 dark:text-white mb-4">Pacing Analysis</h2>
        <PacingAnalysis
          :workout-id="workout.id"
          :public-token="token"
          :activity-type="workout.type"
        />
      </div>

      <!-- Timeline Visualization -->
      <div
        v-if="shouldShowPacing(workout)"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <h2 class="text-xl font-bold text-gray-900 dark:text-white mb-4">Workout Timeline</h2>
        <WorkoutTimeline :workout-id="workout.id" :public-token="token" />
      </div>

      <!-- Zone Distribution Visualization -->
      <div
        v-if="shouldShowPacing(workout)"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <h2 class="text-xl font-bold text-gray-900 dark:text-white mb-4">Training Zones</h2>
        <ZoneChart
          :workout-id="workout.id"
          :public-token="token"
          :activity-type="workout.type"
          :stream-data="workout.streams"
        />
      </div>

      <!-- Detailed Metrics Section -->
      <div
        v-if="availableMetrics.length > 0"
        class="bg-white dark:bg-gray-800 rounded-lg shadow-sm p-6 border border-gray-200 dark:border-gray-700"
      >
        <h3 class="text-lg font-semibold text-gray-900 dark:text-white mb-4">Detailed Metrics</h3>
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-x-6 gap-y-3">
          <div
            v-for="metric in availableMetrics"
            :key="metric.key"
            class="flex justify-between py-2 border-b border-gray-100 dark:border-gray-700"
          >
            <UTooltip
              :popper="{ placement: 'top' }"
              :ui="{ content: 'w-[300px] h-auto whitespace-normal' }"
              arrow
            >
              <span
                class="text-sm text-gray-600 dark:text-gray-400 border-b border-dashed border-gray-300 dark:border-gray-600 cursor-help"
                >{{ metric.label }}</span
              >
              <template #content>
                <div class="text-left text-sm">{{ metricTooltips[metric.label] }}</div>
              </template>
            </UTooltip>
            <span class="text-sm font-medium text-gray-900 dark:text-white">{{
              metric.value
            }}</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { averageSplit, formatSplit, isRowingWorkoutType } from '#shared/rowing'
  import { getWorkoutSourceLabel } from '~/utils/workout-source'

  import PlanAdherence from '~/components/workouts/PlanAdherence.vue'

  const { formatDate: baseFormatDate, formatDateTime } = useFormat()

  // Public share page - accessible to everyone (authenticated or not)
  definePageMeta({
    layout: 'share'
  })

  const route = useRoute()
  const token = route.params.token as string

  const {
    data: workout,
    pending: loading,
    error: fetchError
  } = (await useAsyncData<any>(`share-workout-${token}`, () =>
    ($fetch as any)(`/api/share/workouts/${token}`)
  )) as any

  const error = computed(() => {
    if (fetchError.value) {
      return (
        fetchError.value.data?.message ||
        'Failed to load workout. The link may be invalid or expired.'
      )
    }
    return null
  })

  // Formatters
  function formatDate(date: string | Date) {
    if (!date) return ''
    return formatDateTime(date, 'EEEE, MMMM d, yyyy h:mm a')
  }

  const pageTitle = computed(() =>
    workout.value
      ? `${workout.value.title} - Shared Workout | Coach Row`
      : 'Shared Workout | Coach Row'
  )
  const pageDescription = computed(() => {
    if (workout.value) {
      const dateStr = formatDate(workout.value.date)
      const summary = workout.value.aiAnalysisJson?.executive_summary || ''
      return `Check out this ${workout.value.type || ''} workout on Coach Row: ${workout.value.title} (${dateStr}). ${summary}`.substring(
        0,
        160
      )
    }
    return 'View shared workout analysis and performance metrics on Coach Row.'
  })

  const config = useRuntimeConfig()
  const siteUrl = config.public.siteUrl || 'http://localhost:3000'
  const imageUrl = `${siteUrl}/api/share/workouts/${token}/image`

  useHead({
    title: pageTitle,
    meta: [
      { name: 'description', content: pageDescription },
      { property: 'og:title', content: pageTitle },
      { property: 'og:description', content: pageDescription },
      { property: 'og:type', content: 'article' },
      { property: 'og:image', content: imageUrl },
      { property: 'og:image:width', content: '1080' },
      { property: 'og:image:height', content: '1920' },
      { property: 'article:published_time', content: computed(() => workout.value?.date) },
      { name: 'twitter:title', content: pageTitle },
      { name: 'twitter:description', content: pageDescription },
      { name: 'twitter:card', content: 'summary_large_image' },
      { name: 'twitter:image', content: imageUrl }
    ],
    script: [
      {
        type: 'application/ld+json',
        innerHTML: computed(() =>
          JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'Report',
            name: workout.value?.title,
            description: pageDescription.value,
            datePublished: workout.value?.date,
            author: {
              '@type': 'Person',
              name: workout.value?.user?.name || 'Coach Row User'
            }
          })
        )
      }
    ]
  })

  function formatDuration(seconds: number) {
    const hours = Math.floor(seconds / 3600)
    const minutes = Math.floor((seconds % 3600) / 60)
    const secs = seconds % 60
    if (hours > 0) return `${hours}h ${minutes}m ${secs}s`
    if (minutes > 0) return `${minutes}m ${secs}s`
    return `${secs}s`
  }

  function getSourceBadgeClass(source: string) {
    const baseClass = 'px-3 py-1 rounded-full text-xs font-semibold'
    if (source === 'intervals')
      return `${baseClass} bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200`
    if (source === 'whoop')
      return `${baseClass} bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200`
    if (source === 'strava')
      return `${baseClass} bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200`
    return `${baseClass} bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-200`
  }

  function getPriorityBorderClass(priority?: string) {
    if (priority === 'high') return 'border-red-500'
    if (priority === 'medium') return 'border-yellow-500'
    if (priority === 'low') return 'border-blue-500'
    return 'border-gray-300'
  }

  function shouldShowPowerCurve(w: any) {
    if (!w) return false
    // Show power curve if workout has stream data and power metrics
    return w.streams && (w.averageWatts || w.maxWatts)
  }

  function shouldShowPacing(w: any) {
    if (!w) return false
    // Show timeline and pacing if workout has stream data
    return w.streams
  }

  const isRowing = computed(() => isRowingWorkoutType(workout.value?.type))

  // Same few numbers as the workout page hero. Rowing: split /500m first.
  const keyStats = computed(() => {
    const w = workout.value
    if (!w) return []
    const stats: Array<{ key: string; label: string; value: string; unit?: string }> = []
    if (isRowing.value) {
      const split = averageSplit(w.durationSec, w.distanceMeters)
      if (split)
        stats.push({
          key: 'split',
          label: 'Split',
          value: formatSplit(split, false),
          unit: '/500m'
        })
      if (w.distanceMeters)
        stats.push({
          key: 'distance',
          label: 'Distance',
          value: Math.round(w.distanceMeters).toLocaleString(),
          unit: 'm'
        })
    }
    if (w.averageWatts)
      stats.push({ key: 'watts', label: 'Avg Power', value: String(w.averageWatts), unit: 'W' })
    if (w.averageHr)
      stats.push({ key: 'hr', label: 'Avg HR', value: String(w.averageHr), unit: 'bpm' })
    if (isRowing.value && w.averageCadence)
      stats.push({
        key: 'spm',
        label: 'Stroke rate',
        value: String(Math.round(w.averageCadence)),
        unit: 'spm'
      })
    return stats
  })

  // Available metrics computed property - only shows non-null values
  const availableMetrics = computed(() => {
    if (!workout.value) return []

    const metrics: Array<{ key: string; label: string; value: string }> = []
    const w = workout.value

    // Power metrics
    if (w.averageWatts)
      metrics.push({ key: 'avgPower', label: 'Average Power', value: `${w.averageWatts}W` })
    if (w.maxWatts) metrics.push({ key: 'maxPower', label: 'Max Power', value: `${w.maxWatts}W` })

    // Heart rate metrics
    if (w.maxHr) metrics.push({ key: 'maxHr', label: 'Max HR', value: `${w.maxHr} bpm` })

    // Cadence metrics
    if (w.averageCadence)
      metrics.push({
        key: 'avgCad',
        label: 'Average Cadence',
        value: `${w.averageCadence} ${isRowing.value ? 'spm' : 'rpm'}`
      })
    if (w.maxCadence)
      metrics.push({
        key: 'maxCad',
        label: 'Max Cadence',
        value: `${w.maxCadence} ${isRowing.value ? 'spm' : 'rpm'}`
      })

    // Subjective metrics
    if (w.rpe) metrics.push({ key: 'rpe', label: 'RPE', value: `${w.rpe}/10` })
    if (w.sessionRpe) metrics.push({ key: 'srpe', label: 'Session RPE', value: `${w.sessionRpe}` })
    if (w.feel) metrics.push({ key: 'feel', label: 'Feel', value: `${w.feel}/5` })

    // Environment
    if (w.avgTemp !== null && w.avgTemp !== undefined)
      metrics.push({ key: 'temp', label: 'Avg Temperature', value: `${w.avgTemp.toFixed(1)}°C` })
    if (w.trainer !== null && w.trainer !== undefined)
      metrics.push({ key: 'trainer', label: 'Indoor Trainer', value: w.trainer ? 'Yes' : 'No' })

    return metrics
  })
</script>
