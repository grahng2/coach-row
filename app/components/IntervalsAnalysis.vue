<template>
  <div
    class="bg-white dark:bg-gray-900 rounded-none sm:rounded-xl shadow-none sm:shadow p-6 border-x-0 sm:border-x border-y border-gray-100 dark:border-gray-800"
  >
    <!-- Loading State -->
    <div v-if="loading" class="flex flex-col items-center justify-center py-12">
      <div
        class="inline-block animate-spin rounded-full h-8 w-8 border-b-2 border-primary-500 mb-4"
      />
      <p class="text-xs font-black uppercase tracking-widest text-gray-500">
        Auditing Interval Telemetry...
      </p>
    </div>

    <!-- Error State -->
    <div v-else-if="error" class="text-center py-12">
      <UIcon name="i-heroicons-exclamation-triangle" class="w-12 h-12 text-red-500 mx-auto mb-4" />
      <p class="text-sm font-black text-red-600 dark:text-red-400 uppercase tracking-tight">
        {{ error }}
      </p>
    </div>

    <!-- Data Display -->
    <div v-else-if="data" class="space-y-12">
      <!-- Metrics Overview Cards -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-6">
        <!-- Intervals Count -->
        <div
          class="bg-white/[0.02] dark:bg-black rounded-2xl p-6 border border-white/5 shadow-inner group transition-all hover:bg-white/[0.04]"
        >
          <div
            class="font-mono text-[9px] font-black uppercase tracking-[0.3em] mb-4"
            :class="isSteadySession ? 'text-cyan-700 dark:text-cyan-400' : 'text-primary-500'"
          >
            {{ effortCardLabel }}
          </div>
          <!-- A steady session always has exactly one block, so "1" would be a useless
               headline. Lead with the duration instead - that is the number the athlete
               actually cares about on a continuous ride. -->
          <div
            class="text-4xl font-black text-gray-900 dark:text-white tabular-nums tracking-tighter"
          >
            {{ isSteadySession ? formatBlockDuration(effortCardDuration) : effortCardCount }}
          </div>
          <div
            v-if="!isSteadySession"
            class="font-mono text-[9px] font-bold text-zinc-500 uppercase tracking-widest mt-2"
          >
            Duration: {{ formatDuration(effortCardDuration) }}
          </div>
          <div
            v-else
            class="font-mono text-[9px] font-bold text-cyan-700 dark:text-cyan-400 uppercase tracking-widest mt-2"
          >
            {{ steadySubLabel }}
          </div>
        </div>

        <!-- Best Effort (Context Aware) -->
        <div
          v-if="bestEffort"
          class="bg-white/[0.02] dark:bg-black rounded-2xl p-6 border border-white/5 shadow-inner group transition-all hover:bg-white/[0.04]"
        >
          <div
            class="font-mono text-[9px] font-black uppercase tracking-[0.3em] text-amber-500 mb-4"
          >
            Peak 5min Effort
          </div>
          <div
            class="text-4xl font-black text-gray-900 dark:text-white tabular-nums tracking-tighter"
          >
            {{ String(formatValue(bestEffort.value, bestEffort.metric)).split(' ')[0]
            }}<span class="text-xs ml-1 text-zinc-500">{{
              String(formatValue(bestEffort.value, bestEffort.metric)).split(' ')[1]
            }}</span>
          </div>
          <div
            class="font-mono text-[9px] font-bold text-zinc-500 uppercase tracking-widest mt-2 tabular-nums"
          >
            {{ formatTime(bestEffort.start_time) }} - {{ formatTime(bestEffort.end_time) }}
          </div>
        </div>

        <!-- HR Recovery -->
        <div
          v-if="data.recovery"
          class="bg-white/[0.02] dark:bg-black rounded-2xl p-6 border border-white/5 shadow-inner group transition-all hover:bg-white/[0.04]"
        >
          <div
            class="font-mono text-[9px] font-black uppercase tracking-[0.3em] text-emerald-500 mb-4"
          >
            Cardiologic Recovery
          </div>
          <div class="flex items-baseline gap-2">
            <div
              class="text-4xl font-black text-gray-900 dark:text-white tabular-nums tracking-tighter"
            >
              -{{ data.recovery.drops }}
            </div>
            <span class="font-mono text-[9px] font-black text-zinc-500 uppercase tracking-widest"
              >bpm / min</span
            >
          </div>
          <div
            class="font-mono text-[9px] font-bold text-zinc-500 uppercase tracking-widest mt-2 tabular-nums"
          >
            {{ data.recovery.peakHr }} bpm → {{ data.recovery.recoveryHr }} bpm
          </div>
        </div>
      </div>

      <!-- Interval list: click a row for that interval's chart -->
      <div class="space-y-4">
        <div class="flex justify-between items-center">
          <h3 class="font-mono text-[9px] font-black text-zinc-500 uppercase tracking-[0.3em]">
            Intervals
          </h3>
          <div
            class="px-2 py-0.5 rounded border border-white/10 bg-white/5 font-black uppercase tracking-widest text-[8px] text-zinc-400"
          >
            Source: {{ data.detectionMetric }}
          </div>
        </div>

        <div
          class="overflow-hidden rounded-2xl border border-gray-200 dark:border-white/5 divide-y divide-gray-200 dark:divide-white/5"
        >
          <div
            class="hidden md:grid grid-cols-[1.5rem_7rem_repeat(6,minmax(0,1fr))] gap-3 px-4 py-3 font-mono text-[9px] font-black text-zinc-500 uppercase tracking-[0.2em] bg-gray-50 dark:bg-black"
          >
            <span />
            <span>Interval</span>
            <span>Time</span>
            <span>Distance</span>
            <span>{{ rowing ? 'Split' : 'Pace' }}</span>
            <span>Power</span>
            <span>HR</span>
            <span>{{ rowing ? 'SPM' : 'Cadence' }}</span>
          </div>

          <div v-for="(interval, index) in data.intervals as any[]" :key="index">
            <button
              type="button"
              class="w-full grid grid-cols-[1.5rem_1fr_1fr] md:grid-cols-[1.5rem_7rem_repeat(6,minmax(0,1fr))] gap-x-3 gap-y-1 px-4 py-3 text-left items-center hover:bg-gray-50 dark:hover:bg-white/[0.03] transition-colors"
              :class="isRestLike(interval.type) ? 'opacity-60' : ''"
              :aria-expanded="expanded === index"
              @click="expanded = expanded === index ? null : index"
            >
              <UIcon
                :name="
                  expanded === index ? 'i-heroicons-chevron-down' : 'i-heroicons-chevron-right'
                "
                class="w-4 h-4 text-zinc-500"
              />
              <span class="flex flex-col gap-1">
                <span class="text-sm font-black text-gray-900 dark:text-white">
                  {{ interval.label || `#${index + 1}` }}
                </span>
                <span
                  class="w-fit px-1.5 py-0.5 rounded border font-black uppercase tracking-widest text-[8px]"
                  :class="typeBadgeClass(interval.type)"
                >
                  {{ interval.type }}
                </span>
              </span>
              <IntervalStat
                label="Time"
                :value="formatDuration(interval.duration)"
                :sub="`@ ${formatTime(interval.start_time)}`"
              />
              <IntervalStat label="Distance" :value="formatDistance(interval.distance)" />
              <IntervalStat :label="rowing ? 'Split' : 'Pace'" :value="formatSpeed(interval)" />
              <IntervalStat
                label="Power"
                :value="interval.avg_power ? `${Math.round(interval.avg_power)} W` : '-'"
                :sub="interval.max_power ? `max ${Math.round(interval.max_power)}` : ''"
              />
              <IntervalStat
                label="HR"
                :value="interval.avg_heartrate ? `${Math.round(interval.avg_heartrate)} bpm` : '-'"
                :sub="interval.max_heartrate ? `max ${Math.round(interval.max_heartrate)}` : ''"
              />
              <IntervalStat
                :label="rowing ? 'SPM' : 'Cadence'"
                :value="interval.avg_cadence ? String(Math.round(interval.avg_cadence)) : '-'"
              />
            </button>

            <div v-if="expanded === index" class="px-4 pb-4">
              <div
                v-if="intervalChart(interval)"
                class="h-56 bg-gray-50 dark:bg-black rounded-xl border border-gray-200 dark:border-white/5 p-3"
              >
                <Line
                  :data="intervalChart(interval)!.data"
                  :options="intervalChart(interval)!.options"
                  :destroy-delay="0"
                />
              </div>
              <p v-else class="text-xs text-zinc-500 py-4">No stream data for this interval.</p>
            </div>
          </div>
        </div>
      </div>

      <!-- Peak Efforts Grid -->
      <div v-if="peakEfforts.length > 0" class="pt-10 border-t border-white/5">
        <h3 class="font-mono text-[9px] font-black text-zinc-500 uppercase tracking-[0.3em] mb-8">
          Peak Physiological Tensions
        </h3>
        <div class="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-4">
          <div
            v-for="peak in peakEfforts"
            :key="peak.duration"
            class="p-5 bg-white/[0.01] dark:bg-black border border-white/5 rounded-2xl shadow-inner transition-all hover:bg-white/[0.03] group"
          >
            <div
              class="font-mono text-[8px] font-black text-zinc-500 uppercase tracking-[0.2em] mb-3 group-hover:text-primary-500 transition-colors"
            >
              {{ peak.duration_label }}
            </div>
            <div
              class="text-xl font-black text-gray-900 dark:text-white tracking-tighter tabular-nums"
            >
              {{ formatValue(peak.value, peak.metric).split(' ')[0]
              }}<span class="text-[10px] ml-1 text-zinc-500">{{
                formatValue(peak.value, peak.metric).split(' ')[1]
              }}</span>
            </div>
            <div
              class="font-mono text-[8px] font-bold text-zinc-600 mt-2 uppercase tracking-widest tabular-nums"
            >
              {{ formatTime(peak.start_time) }}
            </div>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { Line } from 'vue-chartjs'
  import {
    Chart as ChartJS,
    CategoryScale,
    LinearScale,
    PointElement,
    LineElement,
    Title,
    Tooltip,
    Legend,
    Filler
  } from 'chart.js'
  import { formatSplit, speedToSplit } from '#shared/rowing'
  import { formatPace as formatPaceShared } from '~/utils/metrics'

  /** One cell of an interval row; the label shows only on mobile, where there's no header. */
  const IntervalStat = (p: { label: string; value: string; sub?: string }) =>
    h('span', { class: 'flex flex-col' }, [
      h(
        'span',
        {
          class: 'md:hidden font-mono text-[8px] font-black text-zinc-500 uppercase tracking-widest'
        },
        p.label
      ),
      h(
        'span',
        { class: 'text-sm font-black text-gray-900 dark:text-white tabular-nums' },
        p.value
      ),
      p.sub ? h('span', { class: 'font-mono text-[10px] text-zinc-500 tabular-nums' }, p.sub) : null
    ])

  ChartJS.register(
    CategoryScale,
    LinearScale,
    PointElement,
    LineElement,
    Title,
    Tooltip,
    Legend,
    Filler
  )

  const props = defineProps<{
    workoutId: string
    publicToken?: string
    /** Rowing: show split /500m and SPM. */
    rowing?: boolean
  }>()

  const userStore = useUserStore()
  const distanceUnits = computed(() => userStore.profile?.distanceUnits || 'Kilometers')

  const loading = ref(true)
  const error = ref<string | null>(null)
  const data = ref<any>(null)
  const expanded = ref<number | null>(null)

  // Fetch interval data
  async function fetchIntervals() {
    loading.value = true
    error.value = null
    try {
      const endpoint = props.publicToken
        ? `/api/share/workouts/${props.publicToken}/intervals`
        : `/api/workouts/${props.workoutId}/intervals`

      data.value = await $fetch<any, string & {}>(endpoint)
      chartCache.clear()
    } catch (e: any) {
      console.error('Error fetching intervals:', e)
      error.value = e.data?.message || 'Failed to load interval analysis'
    } finally {
      loading.value = false
    }
  }

  /** Chart for one interval: power (left axis), HR and stroke rate (right), sliced from chartData. */
  const chartCache = new Map<number, any>()
  function intervalChart(interval: any) {
    const key = interval.start_time
    if (chartCache.has(key)) return chartCache.get(key)

    const cd = data.value?.chartData
    const times: number[] = cd?.time || []
    const idx = times
      .map((t, i) => (t >= interval.start_time && t <= interval.end_time ? i : -1))
      .filter((i) => i >= 0)
    if (idx.length < 2) return null

    const isDark = import.meta.client && document.documentElement.classList.contains('dark')
    const pick = (series?: number[]) => (series?.length ? idx.map((i) => series[i]) : null)
    const series = [
      { label: 'Power', unit: 'W', data: pick(cd.power), color: 'rgb(168, 85, 247)', axis: 'y' },
      {
        label: 'Heart Rate',
        unit: 'bpm',
        data: pick(cd.heartrate),
        color: 'rgb(239, 68, 68)',
        axis: 'y1'
      },
      {
        label: props.rowing ? 'Stroke Rate' : 'Cadence',
        unit: props.rowing ? 'spm' : 'rpm',
        data: pick(cd.cadence),
        color: 'rgb(34, 211, 238)',
        axis: 'y2'
      }
    ].filter((s) => s.data)
    const tick = isDark ? '#9CA3AF' : '#6B7280'

    const chart = {
      data: {
        labels: idx.map((i) => formatTime((times[i] as number) - interval.start_time)),
        datasets: series.map((s) => ({
          label: s.label,
          data: s.data,
          yAxisID: s.axis,
          borderColor: s.color,
          backgroundColor: s.color,
          borderWidth: 1.5,
          pointRadius: 0,
          pointHoverRadius: 3,
          tension: 0.2
        }))
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false as const,
        interaction: { mode: 'index' as const, intersect: false },
        plugins: {
          legend: { display: true, labels: { color: tick, boxWidth: 10 } },
          tooltip: {
            callbacks: {
              label: (ctx: any) =>
                `${ctx.dataset.label}: ${Math.round(ctx.parsed.y)} ${series[ctx.datasetIndex]?.unit}`
            }
          }
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: tick, maxTicksLimit: 8 } },
          y: {
            display: series.some((s) => s.axis === 'y'),
            position: 'left' as const,
            grid: { color: isDark ? 'rgba(75, 85, 99, 0.2)' : 'rgba(209, 213, 219, 0.4)' },
            ticks: { color: tick }
          },
          y1: {
            display: series.some((s) => s.axis === 'y1'),
            position: 'right' as const,
            grid: { display: false },
            ticks: { color: tick }
          },
          y2: { display: false }
        }
      }
    }
    chartCache.set(key, chart)
    return chart
  }

  function isRestLike(type: string) {
    return type === 'RECOVERY' || type === 'REST'
  }

  function typeBadgeClass(type: string) {
    if (type === 'WORK') return 'border-primary-500/30 text-primary-500 bg-primary-500/5'
    if (type === 'STEADY')
      return 'border-cyan-500/30 text-cyan-700 dark:text-cyan-400 bg-cyan-500/5'
    if (isRestLike(type)) return 'border-blue-500/30 text-blue-400 bg-blue-500/5'
    return 'border-zinc-500/30 text-zinc-400 bg-zinc-500/5'
  }

  function formatDistance(meters?: number) {
    if (!meters) return '-'
    return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${Math.round(meters)} m`
  }

  function formatSpeed(interval: any) {
    const mps =
      interval.avg_pace ||
      (interval.distance && interval.duration ? interval.distance / interval.duration : null)
    if (!mps) return '-'
    return props.rowing ? formatSplit(speedToSplit(mps)) : formatPace(mps)
  }

  // Computed properties for display logic
  const workIntervals = computed(() => {
    return data.value?.intervals.filter((i: any) => i.type === 'WORK') || []
  })

  const totalWorkDuration = computed(() => {
    return workIntervals.value.reduce((sum: number, i: any) => sum + i.duration, 0)
  })

  // STEADY is the single whole-session block the engine emits for a continuous
  // endurance ride/run. It is deliberately counted separately from WORK (folding it
  // in would undo CW-383) but it must not leave the summary reading "0 intervals".
  const steadyIntervals = computed(() => {
    return data.value?.intervals?.filter((i: any) => i.type === 'STEADY') || []
  })

  const totalSteadyDuration = computed(() => {
    return steadyIntervals.value.reduce((sum: number, i: any) => sum + i.duration, 0)
  })

  const isSteadySession = computed(
    () => workIntervals.value.length === 0 && steadyIntervals.value.length > 0
  )

  const effortCardLabel = computed(() =>
    isSteadySession.value
      ? steadyIntervals.value.length === 1
        ? 'Steady Block'
        : 'Steady Blocks'
      : 'Work Intervals'
  )

  const effortCardCount = computed(() =>
    isSteadySession.value ? steadyIntervals.value.length : workIntervals.value.length
  )

  const effortCardDuration = computed(() =>
    isSteadySession.value ? totalSteadyDuration.value : totalWorkDuration.value
  )

  const steadySubLabel = computed(() =>
    steadyIntervals.value.length > 1
      ? `${steadyIntervals.value.length} Continuous Blocks`
      : 'Continuous Effort — No Reps'
  )

  const bestEffort = computed(() => {
    if (!data.value?.peaks) return null

    // Prefer Power > Pace > HR
    const peaks =
      data.value.peaks.power.length > 0
        ? data.value.peaks.power
        : data.value.peaks.pace.length > 0
          ? data.value.peaks.pace
          : data.value.peaks.heartrate

    // Return 5min effort (index 3 usually: 5s, 30s, 1m, 5m...) or best available
    return peaks.find((p: any) => p.duration === 300) || peaks[0]
  })

  const peakEfforts = computed(() => {
    if (!data.value?.peaks) return []
    return data.value.peaks.power.length > 0
      ? data.value.peaks.power
      : data.value.peaks.pace.length > 0
        ? data.value.peaks.pace
        : data.value.peaks.heartrate
  })

  const hasPace = computed(() => {
    return data.value?.intervals.some((i: any) => i.avg_pace)
  })

  // Helper functions
  function getIntervalColor(type: string) {
    switch (type) {
      case 'WORK':
        return 'primary'
      case 'STEADY':
        return 'cyan'
      case 'RECOVERY':
        return 'neutral'
      case 'WARMUP':
        return 'warning'
      case 'COOLDOWN':
        return 'info'
      default:
        return 'neutral'
    }
  }

  function formatDuration(seconds: number) {
    const mins = Math.floor(seconds / 60)
    const secs = Math.round(seconds % 60)
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  /**
   * Headline duration for the steady card. `formatTime` floors the minutes, which makes a
   * 1:14:59 block read "1h 14m" next to the workout header's "1:15:00"; round instead.
   */
  function formatBlockDuration(seconds: number) {
    const totalMins = Math.round(seconds / 60)
    const hours = Math.floor(totalMins / 60)
    const mins = totalMins % 60
    return hours > 0 ? `${hours}h ${mins}m` : `${mins}m`
  }

  function formatTime(seconds: number) {
    const mins = Math.floor(seconds / 60)
    const secs = Math.round(seconds % 60)
    if (mins > 60) {
      const hours = Math.floor(mins / 60)
      const remainingMins = mins % 60
      return `${hours}h ${remainingMins}m`
    }
    return `${mins}:${secs.toString().padStart(2, '0')}`
  }

  function formatValue(val: number, metric: string): string {
    if (metric === 'power') return `${Math.round(val)} W`
    if (metric === 'heartrate') return `${Math.round(val)} bpm`
    if (metric === 'pace') return formatPace(val)
    return String(val)
  }

  function formatPace(mps: number): string {
    if (!mps) return '-'
    return formatPaceShared(1000 / mps, distanceUnits.value)
  }

  onMounted(() => {
    fetchIntervals()
  })
</script>
