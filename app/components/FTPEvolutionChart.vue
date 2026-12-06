<template>
  <div class="ftp-evolution-chart h-full w-full">
    <div v-if="loading" class="flex justify-center items-center h-full min-h-[400px]">
      <UIcon name="i-heroicons-arrow-path" class="w-8 h-8 animate-spin text-primary" />
    </div>

    <div v-else-if="error" class="flex items-center justify-center h-full min-h-[400px]">
      <p class="text-red-600 dark:text-red-400 font-black uppercase tracking-widest text-[10px]">
        {{ error }}
      </p>
    </div>

    <div v-else-if="ftpData" class="h-full flex flex-col">
      <div
        v-if="!hasData"
        class="flex items-center justify-center h-full min-h-[400px] bg-gray-50/50 dark:bg-gray-950/20 rounded-xl border border-dashed border-gray-200 dark:border-gray-800"
      >
        <div class="text-center">
          <UIcon
            name="i-heroicons-bolt-slash"
            class="w-8 h-8 mx-auto mb-3 text-gray-400 opacity-50"
          />
          <p class="text-gray-500 font-black uppercase tracking-widest text-[10px]">
            No progression data available
          </p>
        </div>
      </div>

      <div v-else-if="rowing && rowingSeries" class="space-y-6">
        <p class="text-lg sm:text-xl font-bold text-gray-900 dark:text-white leading-snug">
          {{ rowingHeadline }}
        </p>
        <div class="flex-1 min-h-[300px] relative">
          <Line :data="splitChartData" :options="splitChartOptions" :height="300" />
        </div>
        <p class="text-[11px] text-gray-500 leading-relaxed font-medium">
          {{
            rowingSeries.fromTests
              ? t(
                  'split_progress_info_tests',
                  'Split = time per 500 m, from your logged tests. Higher on the chart is faster.'
                )
              : t(
                  'split_progress_info_threshold',
                  'No tests in this period, so this shows your threshold split. Log a 2k to track real progress.'
                )
          }}
          <NuxtLink to="/performance/tests" class="text-primary font-bold hover:underline">
            {{ t('split_progress_tests_link', 'Tests') }}
          </NuxtLink>
        </p>
      </div>

      <div v-else class="space-y-8">
        <!-- Summary Stats -->
        <div class="grid grid-cols-2 md:grid-cols-4 gap-3 sm:gap-4">
          <div
            class="bg-gray-50 dark:bg-gray-900/50 rounded-xl p-3 sm:p-4 border border-gray-100 dark:border-gray-800"
          >
            <div class="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1 italic">
              Current
            </div>
            <div
              class="text-xl sm:text-2xl font-black text-gray-900 dark:text-white tracking-tighter"
            >
              {{ ftpData.summary.currentFTP || '-'
              }}<span class="text-xs ml-1 text-gray-400 font-bold uppercase tracking-widest"
                >W</span
              >
            </div>
          </div>

          <div
            class="bg-gray-50 dark:bg-gray-900/50 rounded-xl p-3 sm:p-4 border border-gray-100 dark:border-gray-800"
          >
            <div class="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1 italic">
              Peak
            </div>
            <div
              class="text-xl sm:text-2xl font-black text-gray-900 dark:text-white tracking-tighter"
            >
              {{ ftpData.summary.peakFTP || '-'
              }}<span class="text-xs ml-1 text-gray-400 font-bold uppercase tracking-widest"
                >W</span
              >
            </div>
          </div>

          <div
            class="bg-gray-50 dark:bg-gray-900/50 rounded-xl p-3 sm:p-4 border border-gray-100 dark:border-gray-800"
          >
            <div class="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1 italic">
              Floor
            </div>
            <div
              class="text-xl sm:text-2xl font-black text-gray-900 dark:text-white tracking-tighter"
            >
              {{ ftpData.summary.startingFTP || '-'
              }}<span class="text-xs ml-1 text-gray-400 font-bold uppercase tracking-widest"
                >W</span
              >
            </div>
          </div>

          <div
            class="bg-gray-50 dark:bg-gray-900/50 rounded-xl p-3 sm:p-4 border border-gray-100 dark:border-gray-800"
          >
            <div class="text-[10px] font-black uppercase tracking-widest text-gray-400 mb-1 italic">
              Delta
            </div>
            <div
              class="text-xl sm:text-2xl font-black tracking-tighter"
              :class="ftpData.summary.improvement >= 0 ? 'text-emerald-500' : 'text-red-500'"
            >
              {{
                ftpData.summary.improvement !== null
                  ? (ftpData.summary.improvement > 0 ? '+' : '') + ftpData.summary.improvement + '%'
                  : '-'
              }}
            </div>
          </div>
        </div>

        <!-- Chart -->
        <div class="flex-1 min-h-[300px] relative">
          <Line
            :key="`ftp-evolution-${chartSettings.smooth}-${chartSettings.yScale}`"
            :data="chartData"
            :options="chartOptions"
            :plugins="[ChartDataLabels]"
            :height="300"
          />
        </div>

        <div v-if="ftpData.freshness" class="rounded-xl border px-4 py-3" :class="freshnessClasses">
          <div class="flex items-center gap-2">
            <UIcon name="i-heroicons-shield-exclamation" class="size-4" />
            <p class="text-[10px] font-black uppercase tracking-widest">
              FTP Freshness: {{ ftpData.freshness.state }}
            </p>
          </div>
          <p class="mt-1 text-[11px] leading-relaxed font-medium">
            {{ ftpData.freshness.message }}
            <span v-if="typeof ftpData.freshness.daysSinceValidation === 'number'">
              (Last validating effort: {{ ftpData.freshness.daysSinceValidation }} days ago)
            </span>
          </p>
        </div>

        <div
          v-if="ftpData?.context?.isConfiguredFlat"
          class="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-amber-900 dark:border-amber-900/40 dark:bg-amber-950/20 dark:text-amber-200"
        >
          <div class="flex items-center gap-2">
            <UIcon name="i-heroicons-exclamation-triangle" class="size-4" />
            <p class="text-[10px] font-black uppercase tracking-widest">Configured FTP Plateau</p>
          </div>
          <p class="mt-1 text-[11px] leading-relaxed font-medium">
            Configured FTP has not changed recently
            <span v-if="typeof ftpData?.context?.daysSinceConfiguredChange === 'number'">
              (last change {{ ftpData.context.daysSinceConfiguredChange }} days ago)
            </span>
            . Use the estimated line for trend context between tests/updates.
          </p>
        </div>

        <!-- Info Section -->
        <div
          class="p-4 bg-primary-50 dark:bg-primary-950/10 rounded-xl border border-primary-100 dark:border-primary-900/50"
        >
          <h4
            class="text-[10px] font-black uppercase tracking-widest text-primary-600 dark:text-primary-400 mb-1 flex items-center gap-2"
          >
            <UIcon name="i-heroicons-information-circle" class="size-3.5" />
            Athlete Profile: FTP
          </h4>
          <p
            class="text-[11px] text-primary-800/80 dark:text-primary-200/60 leading-relaxed font-medium"
          >
            Functional Threshold Power represents the maximum intensity you can maintain for
            approximately one hour. It serves as the baseline for your personalized training zones.
          </p>
        </div>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
  // Imports live in this block (shared with <script setup>) so the pure helper below is testable.
  import { useTranslate } from '@tolgee/vue'
  import { Line } from 'vue-chartjs'
  import ChartDataLabels from 'chartjs-plugin-datalabels'
  import {
    ROWING_TESTS,
    formatRowingPace,
    formatSplit,
    getRowingTest,
    isRowingWorkoutType,
    rowingTestSplit,
    splitToWatts,
    wattsToSplit
  } from '#shared/rowing'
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

  export interface RowingTestResult {
    type: string
    value: number
    date: string | Date
  }

  /**
   * Split progress from rowing test results since `since` (null = all time): the 2k when it has
   * at least two results in the period, else the most-tested type (2k wins ties).
   * deltaSec > 0 means faster (lower split).
   */
  export function rowingSplitProgress(tests: RowingTestResult[], since: Date | null) {
    const inPeriod = tests
      .map((r) => ({
        type: r.type,
        date: new Date(r.date),
        split: rowingTestSplit(r.type, r.value)
      }))
      .filter((r): r is { type: string; date: Date; split: number } => !!r.split)
      .filter((r) => !since || r.date >= since)
    if (!inPeriod.length) return null

    const count = (type: string) => inPeriod.filter((r) => r.type === type).length
    const order = ROWING_TESTS.map((t) => t.type as string)
    const type =
      count('ROWING_TEST_2K') >= 2
        ? 'ROWING_TEST_2K'
        : [...new Set(inPeriod.map((r) => r.type))].sort(
            (a, b) =>
              count(b) - count(a) ||
              Number(b === 'ROWING_TEST_2K') - Number(a === 'ROWING_TEST_2K') ||
              order.indexOf(a) - order.indexOf(b)
          )[0]!

    const points = inPeriod
      .filter((r) => r.type === type)
      .sort((a, b) => a.date.getTime() - b.date.getTime())
      .map(({ date, split }) => ({ date, split }))
    return {
      type,
      label: getRowingTest(type)?.label ?? type,
      points,
      deltaSec: points[0]!.split - points[points.length - 1]!.split
    }
  }
</script>

<script setup lang="ts">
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
    months?: number | string
    sport?: string
    tags?: string[]
    settings?: any
    /** Rowing sport value when the athlete has rowing workouts; enables the split view on "all". */
    rowingSport?: string
  }>()

  const emit = defineEmits<{ rowing: [value: boolean] }>()

  const { t } = useTranslate('performance')
  const theme = useTheme()
  const loading = ref(true)
  const error = ref<string | null>(null)
  const ftpData = ref<any>(null)
  const rowingTests = ref<RowingTestResult[] | null>(null)

  // Rowing view: a rowing scope, or the all-sports scope for an athlete who has logged rowing tests.
  const rowing = computed(
    () =>
      isRowingWorkoutType(props.sport) ||
      ((!props.sport || props.sport === 'all') &&
        (!!props.rowingSport || !!rowingTests.value?.length))
  )
  watch(rowing, (value) => emit('rowing', value), { immediate: true })

  // Mirrors the period handling of /api/performance/ftp-evolution.
  const periodStart = computed(() => {
    const now = new Date()
    if (props.months === 'YTD') return new Date(now.getFullYear(), 0, 1)
    const months = Number(props.months) || 12
    if (months >= 730) return null
    return new Date(now.getFullYear(), now.getMonth() - months, now.getDate())
  })

  const monthYear = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' })

  // Test results when there are any in the period, else the configured threshold power as split.
  const rowingSeries = computed(() => {
    const progress = rowingSplitProgress(rowingTests.value || [], periodStart.value)
    if (progress) {
      return {
        fromTests: true,
        name: progress.label,
        points: progress.points.map((p) => ({
          label: p.date.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
          }),
          since: monthYear(p.date),
          split: p.split
        }))
      }
    }
    const points = (ftpData.value?.data || [])
      .map((d: any) => ({ label: d.month, since: d.month, split: wattsToSplit(d.ftp) }))
      .filter((p: any) => p.split)
    return points.length
      ? { fromTests: false, name: t.value('split_progress_threshold', 'Threshold'), points }
      : null
  })

  const hasData = computed(() =>
    rowing.value ? !!rowingSeries.value : ftpData.value?.data?.length > 0
  )

  const rowingHeadline = computed(() => {
    const series = rowingSeries.value
    if (!series) return ''
    // Round to tenths first so the delta matches the displayed splits.
    const tenths = (x: number) => Math.round(x * 10) / 10
    const first = { ...series.points[0], split: tenths(series.points[0].split) }
    const last = {
      ...series.points[series.points.length - 1],
      split: tenths(series.points[series.points.length - 1].split)
    }
    const params = {
      name: series.name,
      since: first.since,
      from: formatSplit(first.split, false),
      to: formatSplit(last.split, false),
      fromW: Math.round(splitToWatts(first.split) || 0),
      toW: Math.round(splitToWatts(last.split) || 0),
      delta: Math.abs(tenths(first.split - last.split)).toFixed(1)
    }
    if (series.points.length === 1) {
      return t.value(
        'split_progress_single',
        '{name} split {to} /500m ({toW} W) in {since}. Log another to see your progress.',
        params
      )
    }
    const delta = tenths(first.split - last.split)
    if (delta === 0) {
      return t.value(
        'split_progress_same',
        '{name} split unchanged since {since} ({to} /500m, {toW} W)',
        params
      )
    }
    return delta > 0
      ? t.value(
          'split_progress_faster',
          '{name} split {delta} s/500m faster since {since} ({from} → {to}, {fromW} → {toW} W)',
          params
        )
      : t.value(
          'split_progress_slower',
          '{name} split {delta} s/500m slower since {since} ({from} → {to}, {fromW} → {toW} W)',
          params
        )
  })

  const splitChartData = computed(() => {
    const points = rowingSeries.value?.points || []
    const color = '#f97316' // brand orange; useTheme has no orange
    return {
      labels: points.map((p: any) => p.label),
      datasets: [
        {
          label: t.value('split_progress_dataset', '{name} split', {
            name: rowingSeries.value?.name
          }),
          data: points.map((p: any) => p.split),
          borderColor: color,
          backgroundColor: 'transparent',
          borderWidth: 3,
          pointRadius: 4,
          pointHoverRadius: 6,
          pointBackgroundColor: color,
          pointBorderColor: theme.isDark.value ? '#111827' : '#fff',
          pointBorderWidth: 2,
          tension: 0
        }
      ]
    }
  })

  const splitChartOptions = computed(() => ({
    responsive: true,
    maintainAspectRatio: false,
    plugins: {
      legend: { display: false },
      datalabels: { display: false },
      tooltip: {
        backgroundColor: theme.isDark.value ? '#111827' : '#ffffff',
        titleColor: theme.isDark.value ? '#f3f4f6' : '#111827',
        bodyColor: theme.isDark.value ? '#d1d5db' : '#374151',
        borderColor: theme.isDark.value ? '#374151' : '#e5e7eb',
        borderWidth: 1,
        padding: 12,
        callbacks: { label: (context: any) => formatRowingPace(context.parsed.y) }
      }
    },
    scales: {
      x: {
        grid: { display: false },
        ticks: { color: '#94a3b8', font: { size: 10, weight: 'bold' as const }, maxTicksLimit: 8 },
        border: { display: false }
      },
      y: {
        // Lower split = faster, so faster plots higher.
        reverse: true,
        position: 'right' as const,
        grace: '10%',
        grid: {
          color: theme.isDark.value ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.05)',
          drawTicks: false
        },
        ticks: {
          color: '#94a3b8',
          font: { size: 10, weight: 'bold' as const },
          callback: (value: any) => formatSplit(Number(value), false),
          maxTicksLimit: 6
        },
        border: { display: false }
      }
    },
    interaction: { mode: 'index' as const, intersect: false }
  }))

  const chartSettings = computed(() => ({
    smooth: false,
    showPoints: true,
    showLabels: false,
    showEstimatedFtp: true,
    yScale: 'dynamic',
    yMin: 0,
    ...props.settings
  }))

  // Fetch FTP evolution data
  async function fetchFTPData() {
    loading.value = true
    error.value = null

    try {
      // Tests aren't period-filtered server-side; fetch them once.
      if (!rowingTests.value) {
        rowingTests.value = await $fetch<any, string & {}>('/api/performance/rowing-tests')
          .then((r: any) => r.tests || [])
          .catch(() => [])
      }
      const data = await $fetch<any, string & {}>('/api/performance/ftp-evolution', {
        query: {
          months: props.months || 12,
          // Rowing view on "all": the threshold fallback must come from rowing, not cycling, FTP.
          sport:
            rowing.value && (!props.sport || props.sport === 'all') && props.rowingSport
              ? props.rowingSport
              : props.sport,
          tags: props.tags?.join(',')
        }
      })
      ftpData.value = data
    } catch (e: any) {
      console.error('Error fetching FTP data:', e)
      error.value = e.data?.message || e.message || 'Failed to load progression data'
    } finally {
      loading.value = false
    }
  }

  // Chart data computed property
  const chartData = computed(() => {
    if (!ftpData.value?.data || ftpData.value.data.length === 0) {
      return { labels: [], datasets: [] }
    }

    const data = ftpData.value.data
    const estimated = ftpData.value.estimatedData || []
    const labels = [
      ...new Set([...data.map((d: any) => d.month), ...estimated.map((d: any) => d.month)])
    ]

    const configuredMap = new Map(data.map((d: any) => [d.month, d.ftp]))
    const estimatedMap = new Map(estimated.map((d: any) => [d.month, d.estimatedFtp]))

    const datasets: any[] = [
      {
        label: 'Configured FTP (W)',
        data: labels.map((label: string) => configuredMap.get(label) ?? null),
        borderColor: freshnessColor.value,
        backgroundColor: 'transparent',
        borderWidth: 3,
        pointRadius: (ctx: any) =>
          chartSettings.value.showPoints && configuredMap.get(labels[ctx.dataIndex]) !== undefined
            ? 4
            : 0,
        pointHoverRadius: 6,
        pointBackgroundColor: freshnessColor.value,
        pointBorderColor: theme.isDark.value ? '#111827' : '#fff',
        pointBorderWidth: 2,
        tension: chartSettings.value.smooth ? 0.35 : 0,
        fill: false,
        spanGaps: true
      }
    ]

    if (chartSettings.value.showEstimatedFtp) {
      datasets.push({
        label: 'Estimated FTP (W)',
        data: labels.map((label: string) => estimatedMap.get(label) ?? null),
        borderColor: theme.isDark.value ? 'rgba(16, 185, 129, 0.95)' : '#10b981',
        backgroundColor: 'transparent',
        borderWidth: 2,
        borderDash: [6, 4],
        pointRadius: 2,
        pointHoverRadius: 5,
        pointBackgroundColor: theme.isDark.value ? 'rgba(16, 185, 129, 0.95)' : '#10b981',
        pointBorderColor: theme.isDark.value ? '#111827' : '#fff',
        pointBorderWidth: 1.5,
        tension: chartSettings.value.smooth ? 0.35 : 0,
        fill: false,
        spanGaps: true
      })
    }

    return {
      labels,
      datasets
    }
  })

  const freshnessColor = computed(() => {
    const state = ftpData.value?.freshness?.state
    if (state === 'fresh') return theme.colors.value.get('blue', 500)
    if (state === 'aging') return theme.colors.value.get('amber', 500)
    if (state === 'stale') return theme.colors.value.get('red', 500)
    return theme.colors.value.get('blue', 500)
  })

  const freshnessClasses = computed(() => {
    const state = ftpData.value?.freshness?.state
    if (state === 'fresh') {
      return 'bg-blue-50 text-blue-900 border-blue-200 dark:bg-blue-950/20 dark:text-blue-200 dark:border-blue-900/40'
    }
    if (state === 'aging') {
      return 'bg-amber-50 text-amber-900 border-amber-200 dark:bg-amber-950/20 dark:text-amber-200 dark:border-amber-900/40'
    }
    if (state === 'stale') {
      return 'bg-red-50 text-red-900 border-red-200 dark:bg-red-950/20 dark:text-red-200 dark:border-red-900/40'
    }
    return 'bg-gray-50 text-gray-900 border-gray-200 dark:bg-gray-900/40 dark:text-gray-200 dark:border-gray-800'
  })

  // Chart options
  const chartOptions = computed(() => ({
    responsive: true,
    maintainAspectRatio: false,
    layout: {
      padding: { top: 10 }
    },
    plugins: {
      legend: {
        display: true,
        position: 'bottom' as const,
        labels: {
          color: '#94a3b8',
          font: { size: 10, weight: 'bold' as const },
          usePointStyle: true,
          boxWidth: 6,
          padding: 20
        }
      },
      datalabels: {
        display: (context: any) => {
          if (!chartSettings.value.showLabels) return false
          if (context.datasetIndex !== 0) return false

          // If too many points for the current width, hide labels to avoid overlap
          const numPoints = context.chart.data.labels.length
          const chartWidth = context.chart.width
          if (chartWidth > 0 && chartWidth < numPoints * 40) return false

          return true
        },
        color: '#94a3b8',
        align: 'top' as const,
        anchor: 'end' as const,
        offset: 8,
        font: { size: 10, weight: 'bold' as const },
        formatter: (value: any) => `${value}W`
      },
      tooltip: {
        backgroundColor: theme.isDark.value ? '#111827' : '#ffffff',
        titleColor: theme.isDark.value ? '#f3f4f6' : '#111827',
        bodyColor: theme.isDark.value ? '#d1d5db' : '#374151',
        borderColor: theme.isDark.value ? '#374151' : '#e5e7eb',
        borderWidth: 1,
        padding: 12,
        titleFont: { size: 12, weight: 'bold' as const },
        bodyFont: { size: 11 },
        displayColors: true,
        callbacks: {
          label: function (context: any) {
            const label = context.dataset?.label || 'FTP'
            return `${label}: ${context.parsed.y}W`
          }
        }
      }
    },
    scales: {
      x: {
        grid: {
          display: false
        },
        ticks: {
          color: '#94a3b8',
          font: { size: 10, weight: 'bold' as const },
          autoSkip: true,
          maxTicksLimit: 8
        },
        border: { display: false }
      },
      y: {
        beginAtZero: false,
        position: 'right' as const,
        min: chartSettings.value.yScale === 'fixed' ? chartSettings.value.yMin || 0 : undefined,
        grid: {
          color: theme.isDark.value ? 'rgba(255, 255, 255, 0.05)' : 'rgba(0, 0, 0, 0.05)',
          drawTicks: false
        },
        ticks: {
          color: '#94a3b8',
          font: { size: 10, weight: 'bold' as const },
          callback: (value: any) => `${value}W`,
          maxTicksLimit: 6
        },
        border: { display: false }
      }
    },
    interaction: {
      mode: 'index' as const,
      intersect: false
    }
  }))

  // Watch for prop changes
  watch(
    () => [props.months, props.sport, props.tags?.join(','), props.rowingSport],
    () => {
      fetchFTPData()
    }
  )

  // Load data on mount
  onMounted(() => {
    fetchFTPData()
  })
</script>

<style scoped>
  .ftp-evolution-chart {
    width: 100%;
  }
</style>
