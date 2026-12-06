<template>
  <UCard :ui="{ root: 'rounded-none sm:rounded-lg shadow-none sm:shadow', body: 'p-4 sm:p-6' }">
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <h3 class="text-base font-black uppercase tracking-widest text-gray-400">
          Heart Rate (day)
        </h3>
        <div class="flex items-center gap-1">
          <UButton
            icon="i-heroicons-chevron-left"
            color="neutral"
            variant="ghost"
            size="xs"
            :disabled="index >= days.length - 1"
            @click="
              () => {
                index += 1
              }
            "
          />
          <span class="text-xs font-semibold tabular-nums w-24 text-center">{{ dayLabel }}</span>
          <UButton
            icon="i-heroicons-chevron-right"
            color="neutral"
            variant="ghost"
            size="xs"
            :disabled="index <= 0"
            @click="
              () => {
                index -= 1
              }
            "
          />
        </div>
      </div>
    </template>

    <div
      v-if="!points.length"
      class="h-[300px] flex items-center justify-center text-sm text-gray-400"
    >
      No all-day heart rate for this day
    </div>
    <div v-else>
      <div class="flex gap-4 text-xs text-gray-500 mb-2">
        <span>Min {{ hr?.min ?? '–' }} bpm</span>
        <span>Max {{ hr?.max ?? '–' }} bpm</span>
        <span v-if="sleepWindow" class="text-indigo-500">Sleep {{ sleepLabel }}</span>
      </div>
      <div class="h-[280px]">
        <ClientOnly>
          <Line :data="chartData" :options="chartOptions" :height="280" />
        </ClientOnly>
      </div>
    </div>
  </UCard>
</template>

<script setup lang="ts">
  import { Line } from 'vue-chartjs'

  // Wellness rows with rawJson.garminPersonal.heartRate (Garmin personal all-day HR), newest first.
  const props = defineProps<{ days: any[] }>()

  const index = ref(0)
  watch(
    () => props.days.length,
    () => (index.value = 0)
  )
  const day = computed(() => props.days[index.value])
  const date = computed(() => day.value && String(day.value.date).slice(0, 10))
  const dayLabel = computed(() =>
    date.value
      ? new Date(`${date.value}T00:00:00`).toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric'
        })
      : '–'
  )

  const hr = computed(() => day.value?.rawJson?.garminPersonal?.heartRate)
  const points = computed<{ x: number; y: number }[]>(() =>
    (hr.value?.values ?? []).map(([x, y]: [number, number]) => ({ x, y }))
  )

  const toMs = (v: unknown) => (v == null ? NaN : new Date(v as any).getTime())
  const sleepWindow = computed(() => {
    const s = day.value?.rawJson?.garminPersonal?.sleep
    const start = toMs(s?.sleepStartTimestampGMT)
    const end = toMs(s?.sleepEndTimestampGMT)
    return Number.isFinite(start) && Number.isFinite(end) ? { start, end } : null
  })
  const clock = (ms: number) =>
    new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  const sleepLabel = computed(() =>
    sleepWindow.value ? `${clock(sleepWindow.value.start)}–${clock(sleepWindow.value.end)}` : ''
  )

  const DAY = 'rgb(239, 68, 68)'
  const NIGHT = 'rgb(99, 102, 241)'
  const asleep = (x: number) =>
    !!sleepWindow.value && x >= sleepWindow.value.start && x <= sleepWindow.value.end

  const chartData = computed(() => ({
    datasets: [
      {
        label: 'Heart rate',
        data: points.value,
        borderColor: DAY,
        borderWidth: 1.5,
        pointRadius: 0,
        tension: 0.2,
        spanGaps: 15 * 60 * 1000, // bridge short gaps only; long gaps = watch off
        segment: { borderColor: (ctx: any) => (asleep(ctx.p0.parsed.x) ? NIGHT : DAY) }
      }
    ]
  }))

  const chartOptions = {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    parsing: false,
    plugins: {
      legend: { display: false },
      datalabels: { display: false },
      tooltip: {
        intersect: false,
        mode: 'index',
        callbacks: {
          title: (items: any[]) => clock(items[0].parsed.x),
          label: (item: any) => `${item.parsed.y} bpm${asleep(item.parsed.x) ? ' (asleep)' : ''}`
        }
      }
    },
    scales: {
      x: {
        type: 'linear',
        ticks: { maxTicksLimit: 8, callback: (v: number) => clock(v) },
        grid: { display: false }
      },
      y: { title: { display: true, text: 'bpm' } }
    }
  } as any
</script>
