<template>
  <div class="px-4 sm:px-0">
    <USkeleton v-if="loading" class="h-16 w-full max-w-md" />
    <ul v-else-if="lines.length" class="space-y-1 text-sm text-gray-700 dark:text-gray-300">
      <li v-for="line in lines" :key="line.key">
        <span class="font-semibold text-gray-900 dark:text-white">{{ line.value }}</span>
        <span class="text-gray-500 dark:text-gray-400"> — {{ line.trend }}</span>
      </li>
    </ul>
    <p v-else class="text-sm text-gray-500 dark:text-gray-400">
      {{ t('summary_no_data', 'No HRV, resting HR or sleep data in this period yet.') }}
    </p>
  </div>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'

  const props = defineProps<{
    wellness: any[]
    loading: boolean
  }>()

  const { t } = useTranslate('fitness')

  // Latest value vs the average of the earlier days in the period ("usual").
  function compare(field: string) {
    const rows = props.wellness
      .filter((w) => typeof w[field] === 'number' && w[field] > 0)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    if (!rows.length) return null
    const latest = rows[rows.length - 1][field] as number
    const earlier = rows.slice(0, -1)
    if (earlier.length < 3) return { latest, diff: null }
    const usual = earlier.reduce((sum, w) => sum + w[field], 0) / earlier.length
    return { latest, diff: latest - usual }
  }

  const lines = computed(() => {
    const out: { key: string; value: string; trend: string }[] = []

    const rhr = compare('restingHr')
    if (rhr) {
      const d = rhr.diff === null ? null : Math.round(rhr.diff)
      out.push({
        key: 'rhr',
        value: `${t.value('summary_rhr', 'Resting HR')} ${Math.round(rhr.latest)} bpm`,
        trend:
          d === null
            ? t.value('summary_not_enough', 'not enough days to compare yet')
            : d === 0
              ? t.value('summary_rhr_steady', 'about usual')
              : d < 0
                ? t.value('summary_rhr_lower', '{n} bpm lower than usual', { n: -d })
                : t.value('summary_rhr_higher', '{n} bpm higher than usual', { n: d })
      })
    }

    const hrv = compare('hrv')
    if (hrv) {
      const pct = hrv.diff === null ? null : Math.round((hrv.diff / (hrv.latest - hrv.diff)) * 100)
      out.push({
        key: 'hrv',
        value: `HRV ${Math.round(hrv.latest)} ms`,
        trend:
          pct === null
            ? t.value('summary_not_enough', 'not enough days to compare yet')
            : Math.abs(pct) < 5
              ? t.value('summary_hrv_steady', 'steady')
              : pct > 0
                ? t.value('summary_hrv_higher', '{n}% higher than usual', { n: pct })
                : t.value('summary_hrv_lower', '{n}% lower than usual', { n: -pct })
      })
    }

    const sleep = compare('sleepHours')
    if (sleep) {
      const mins = sleep.diff === null ? null : Math.round(sleep.diff * 60)
      const total = Math.round(sleep.latest * 60)
      const h = Math.floor(total / 60)
      const m = total % 60
      out.push({
        key: 'sleep',
        value: `${t.value('summary_sleep', 'Sleep')} ${h}h ${String(m).padStart(2, '0')}m`,
        trend:
          mins === null
            ? t.value('summary_not_enough', 'not enough days to compare yet')
            : Math.abs(mins) < 20
              ? t.value('summary_sleep_steady', 'about usual')
              : mins > 0
                ? t.value('summary_sleep_more', '{n} min more than usual', { n: mins })
                : t.value('summary_sleep_less', '{n} min less than usual', { n: -mins })
      })
    }

    return out
  })
</script>
