<template>
  <div
    class="bg-white dark:bg-gray-900 rounded-none sm:rounded-xl shadow-none sm:shadow p-6 border-x-0 sm:border-x border-y border-gray-100 dark:border-gray-800 space-y-4"
  >
    <div class="flex flex-wrap items-center justify-between gap-3">
      <div class="min-w-0">
        <h2 class="text-lg font-bold text-gray-900 dark:text-white">
          {{ t('adherence_title', 'Plan vs. what you did') }}
        </h2>
        <p v-if="plannedWorkout?.title" class="text-sm text-gray-500 truncate">
          {{ plannedWorkout.title }}
        </p>
      </div>
      <div v-if="!readOnly" class="flex flex-wrap gap-2">
        <UButton
          v-if="plannedWorkout?.id"
          icon="i-heroicons-calendar"
          color="neutral"
          variant="ghost"
          size="sm"
          :to="`/workouts/planned/${plannedWorkout.id}`"
        >
          {{ t('adherence_view_plan', 'View plan') }}
        </UButton>
        <UButton
          icon="i-heroicons-arrow-path"
          color="neutral"
          variant="subtle"
          size="sm"
          :loading="regenerating"
          @click="$emit('regenerate')"
        >
          {{
            adherence ? t('adherence_regenerate', 'Regenerate') : t('adherence_analyze', 'Analyze')
          }}
        </UButton>
        <UButton
          v-if="plannedWorkout?.id"
          icon="i-heroicons-link-slash"
          color="error"
          variant="subtle"
          size="sm"
          :loading="unlinking"
          @click="$emit('unlink')"
        >
          {{ t('adherence_unlink', 'Unlink') }}
        </UButton>
      </div>
    </div>

    <template v-if="adherence">
      <p class="text-base text-gray-700 dark:text-gray-200 leading-relaxed">
        {{ adherence.summary }}
      </p>
      <ul
        v-if="deviations.length"
        class="list-disc pl-5 space-y-1 text-sm text-gray-600 dark:text-gray-400"
      >
        <li v-for="(line, idx) in deviations" :key="idx">{{ line }}</li>
      </ul>
    </template>

    <p v-else-if="regenerating" class="text-sm text-gray-500">
      {{ t('adherence_analyzing', 'Comparing this session with the plan…') }}
    </p>

    <p v-else class="text-sm text-gray-500">
      {{ t('adherence_empty', 'Not compared with the plan yet.') }}
    </p>
  </div>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'

  const { t } = useTranslate('workout')

  const props = defineProps<{
    adherence: any | null
    regenerating: boolean
    unlinking?: boolean
    plannedWorkout?: {
      id: string
      title: string
      type?: string
      durationSec?: number
    }
    readOnly?: boolean
  }>()

  defineEmits(['regenerate', 'unlink'])

  /** At most 3 deviations as plain lines: "Duration: planned 60 min, did 52 min (-13%)". */
  const deviations = computed<string[]>(() =>
    (props.adherence?.deviations || [])
      .filter((d: any) => d?.metric && (d.planned || d.actual))
      .slice(0, 3)
      .map((d: any) =>
        t.value('adherence_deviation', '{metric}: planned {planned}, did {actual}{change}', {
          metric: d.metric,
          planned: d.planned ?? '—',
          actual: d.actual ?? '—',
          change: d.deviation ? ` (${d.deviation})` : ''
        })
      )
  )
</script>
