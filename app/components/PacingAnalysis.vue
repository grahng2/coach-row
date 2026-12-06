<template>
  <div
    class="bg-white dark:bg-gray-900 rounded-none sm:rounded-xl shadow-none sm:shadow p-6 border-x-0 sm:border-x border-y border-gray-100 dark:border-gray-800"
  >
    <div v-if="loading" class="flex justify-center py-12">
      <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-500" />
    </div>

    <p v-else-if="fetchError" class="py-12 text-center text-sm text-gray-500">
      {{ t('pacing_unavailable', 'Pacing data unavailable for this session.') }}
    </p>

    <div v-else-if="streams" class="space-y-6">
      <p v-if="halvesSentence" class="text-base font-medium text-gray-900 dark:text-white">
        {{ halvesSentence }}
      </p>

      <table
        v-if="streams.lapSplits?.length"
        class="min-w-full divide-y divide-gray-100 dark:divide-gray-800"
      >
        <thead class="bg-gray-50/50 dark:bg-gray-950/50">
          <tr>
            <th v-for="h in headers" :key="h" class="px-4 py-2 text-left text-xs text-gray-500">
              {{ h }}
            </th>
          </tr>
        </thead>
        <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
          <tr v-for="split in streams.lapSplits" :key="split.lap">
            <td class="px-4 py-2 text-sm font-bold text-gray-900 dark:text-white">
              {{ split.lap }}
            </td>
            <td class="px-4 py-2 text-sm text-gray-600 dark:text-gray-400">
              {{ formatDistance(split.distance) }}
            </td>
            <td class="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 tabular-nums">
              {{ formatTime(split.time) }}
            </td>
            <td class="px-4 py-2 text-sm font-bold text-gray-900 dark:text-white tabular-nums">
              {{ formatSplitMetric(split) }}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import { formatRowingPace, isRowingWorkoutType } from '#shared/rowing'
  import {
    convertVelocity,
    formatPace,
    getVelocityUnitLabel,
    isRideWorkoutType,
    usesImperialDistance
  } from '~/utils/metrics'

  const { t } = useTranslate('workout')
  const userStore = useUserStore()

  const props = defineProps<{
    workoutId: string
    publicToken?: string
    activityType?: string | null
  }>()

  // Kept so the parent's @open-metric listener doesn't fall through as an attribute.
  defineEmits(['open-metric'])

  interface LapSplit {
    lap: number
    distance: number
    time: number
    pace: string
    paceSeconds: number // seconds per km
    averageSpeed?: number
  }

  interface PacingStreams {
    pacingStrategy?: {
      strategy: string
      firstHalfPace?: number // seconds per km
      secondHalfPace?: number
      verdictApplicable?: boolean
    }
    lapSplits: LapSplit[]
  }

  const endpoint = computed(() =>
    props.publicToken
      ? `/api/share/workouts/${props.publicToken}/streams`
      : `/api/workouts/${props.workoutId}/streams`
  )

  const {
    data: streams,
    pending: loading,
    error: fetchError
  } = await useFetch<PacingStreams, Error, string & {}>(endpoint, { lazy: true })

  const distanceUnits = computed(() => userStore.profile?.distanceUnits || 'Kilometers')
  const isRowing = computed(() => isRowingWorkoutType(props.activityType))
  const isRide = computed(() => !isRowing.value && isRideWorkoutType(props.activityType))
  const speedUnit = computed(() => getVelocityUnitLabel(distanceUnits.value))

  const headers = computed(() => [
    t.value('pacing_col_split', 'Split'),
    t.value('pacing_col_distance', 'Distance'),
    t.value('pacing_col_time', 'Time'),
    isRowing.value
      ? t.value('pacing_col_rowing', 'Split /500m · Watts')
      : isRide.value
        ? t.value('pacing_col_speed', 'Speed')
        : t.value('pacing_col_pace', 'Pace')
  ])

  const mps = (secPerKm: number) => 1000 / secPerKm

  function formatSplitMetric(split: LapSplit): string {
    const rawSecPerKm =
      split.distance > 0 && split.time > 0 ? (split.time / split.distance) * 1000 : 0
    // paceSeconds is rounded to whole s/km, i.e. 0.5 s steps per 500m: rowing uses the raw value.
    if (isRowing.value) {
      const sec500 = rawSecPerKm ? rawSecPerKm / 2 : (split.paceSeconds || 0) / 2
      return sec500 ? formatRowingPace(sec500) : '—'
    }
    const secPerKm = split.paceSeconds || rawSecPerKm
    if (!secPerKm) return '—'
    if (isRide.value) {
      const speed =
        split.averageSpeed && split.averageSpeed > 0 ? split.averageSpeed : mps(secPerKm)
      return `${convertVelocity(speed, distanceUnits.value).toFixed(1)} ${speedUnit.value}`
    }
    return split.pace || formatPace(secPerKm, distanceUnits.value)
  }

  /** One plain sentence comparing the two halves; null when the server withheld the verdict. */
  const halvesSentence = computed(() => {
    const ps = streams.value?.pacingStrategy
    if (!ps || ps.verdictApplicable === false) return null
    const first = ps.firstHalfPace
    const second = ps.secondHalfPace
    if (!first || !second) return null
    if (first === second)
      return t.value('pacing_same', 'Both halves at the same pace — nicely even.')

    const faster = second < first
    const verdict =
      ps.strategy === 'negative_split'
        ? t.value('pacing_negative', 'nice negative split')
        : ps.strategy === 'positive_split'
          ? t.value('pacing_positive', 'you faded a little')
          : t.value('pacing_even', 'nicely even')

    let delta: string
    if (isRowing.value) {
      delta = `${(Math.abs(second - first) / 2).toFixed(1)} s/500m`
    } else if (isRide.value) {
      delta = `${Math.abs(convertVelocity(mps(second) - mps(first), distanceUnits.value)).toFixed(1)} ${speedUnit.value}`
    } else {
      const imperial = usesImperialDistance(distanceUnits.value)
      delta = `${Math.round(Math.abs(second - first) * (imperial ? 1.609344 : 1))} s/${imperial ? 'mi' : 'km'}`
    }

    return faster
      ? t.value('pacing_second_faster', 'Second half {delta} faster — {verdict}.', {
          delta,
          verdict
        })
      : t.value('pacing_second_slower', 'Second half {delta} slower — {verdict}.', {
          delta,
          verdict
        })
  })

  function formatTime(seconds: number): string {
    const h = Math.floor(seconds / 3600)
    const m = Math.floor((seconds % 3600) / 60)
    const s = Math.round(seconds % 60)
      .toString()
      .padStart(2, '0')
    return h > 0 ? `${h}:${m.toString().padStart(2, '0')}:${s}` : `${m}:${s}`
  }

  function formatDistance(meters: number): string {
    if (usesImperialDistance(distanceUnits.value)) return `${(meters / 1609.344).toFixed(2)} mi`
    if (meters < 1000) return `${Math.round(meters)} m`
    return `${(meters / 1000).toFixed(2)} km`
  }
</script>
