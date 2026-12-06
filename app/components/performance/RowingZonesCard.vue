<template>
  <UCard
    :ui="{
      root: 'rounded-none sm:rounded-lg shadow-none sm:shadow',
      body: 'p-4 sm:p-6 space-y-6'
    }"
  >
    <template #header>
      <h2 class="text-base font-black uppercase tracking-widest text-gray-400">
        {{ t('zones_title', 'Training zones') }}
      </h2>
    </template>

    <!-- Current zones -->
    <div v-if="data && hasCurrent" class="space-y-2">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs uppercase tracking-wider text-gray-500">
              <th v-for="col in columns" :key="col.key" class="py-2 pr-4 font-semibold">
                {{ col.label }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-200 dark:divide-gray-800">
            <tr v-for="row in currentRows" :key="row.name">
              <td
                v-for="col in columns"
                :key="col.key"
                class="py-2 pr-4 tabular-nums whitespace-nowrap"
                :class="col.key === 'name' ? 'font-semibold' : 'text-gray-700 dark:text-gray-300'"
              >
                {{ row[col.key] }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-if="currentBasis" class="text-xs text-gray-500">{{ currentBasis }}</p>
    </div>
    <p v-else-if="data" class="text-sm text-gray-500">
      {{
        t('zones_empty', 'No zones yet — pick a period below and use your recent rows to set them.')
      }}
    </p>

    <!-- Update from recent performances -->
    <div class="space-y-3 border-t border-gray-200 pt-4 dark:border-gray-800">
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h3 class="text-sm font-semibold text-gray-900 dark:text-white">
          {{ t('zones_update_header', 'Update from recent performances') }}
        </h3>
        <div class="flex flex-wrap gap-1">
          <UButton
            v-for="w in windows"
            :key="w.id"
            size="xs"
            :color="w.id === windowId ? 'primary' : 'neutral'"
            :variant="w.id === windowId ? 'solid' : 'outline'"
            @click="
              () => {
                windowId = w.id
              }
            "
          >
            {{ w.label }}
          </UButton>
        </div>
      </div>

      <div v-if="pending" class="text-sm text-gray-500">{{ t('zones_loading', 'Loading…') }}</div>
      <p v-else-if="error" class="text-sm text-gray-500">
        {{ t('zones_load_error', "Couldn't load your recent rows. Try again later.") }}
      </p>
      <p v-else-if="data && !data.twoK && !data.maxHr" class="text-sm text-gray-500">
        {{ t('zones_no_data', 'No rows with enough data in this period.') }}
      </p>
      <template v-else-if="data">
        <ul class="space-y-1 text-sm text-gray-700 dark:text-gray-300">
          <li v-if="data.twoK">
            {{
              t('zones_basis_2k', '2k {time} ({split} /500m · {watts} W): {basis}', {
                time: formatDurationClock(data.twoK.sec),
                split: formatSplit(data.twoK.splitSec, false),
                watts: Math.round(data.twoK.watts),
                basis: data.twoK.basis
              })
            }}
          </li>
          <li v-if="data.maxHr">
            {{
              t('zones_basis_max_hr', 'Max HR {bpm}: {basis}', {
                bpm: data.maxHr.bpm,
                basis: data.maxHr.basis
              })
            }}
          </li>
          <li v-if="sessionsLine" class="text-xs text-gray-500">{{ sessionsLine }}</li>
        </ul>

        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left text-xs uppercase tracking-wider text-gray-500">
                <th v-for="col in columns" :key="col.key" class="py-2 pr-4 font-semibold">
                  {{ col.label }}
                </th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-200 dark:divide-gray-800">
              <tr v-for="(row, i) in proposedRows" :key="row.name">
                <td
                  v-for="col in columns"
                  :key="col.key"
                  class="py-2 pr-4 tabular-nums whitespace-nowrap"
                  :class="[
                    col.key === 'name' ? 'font-semibold' : 'text-gray-700 dark:text-gray-300',
                    hasCurrent && col.key !== 'name' && row[col.key] !== currentRows[i]?.[col.key]
                      ? 'bg-primary-500/10 text-primary-600 dark:text-primary-400'
                      : ''
                  ]"
                >
                  {{ row[col.key] }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <UButton :loading="applying" icon="i-lucide-check" @click="apply">
          {{ t('zones_apply', 'Use these zones') }}
        </UButton>
      </template>
    </div>
  </UCard>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import {
    ROWING_ZONE_WINDOWS,
    formatDurationClock,
    formatSplit,
    rowingZoneRows,
    type RowingZone,
    type RowingZoneWindow
  } from '~~/shared/rowing'

  type ZoneRow = ReturnType<typeof rowingZoneRows>[number]

  interface RowingZonesResponse {
    window: RowingZoneWindow
    since: string | null
    sessions: number
    firstSessionDate: string | null
    twoK: {
      sec: number
      splitSec: number
      watts: number
      basis: string
      date: string
      workoutId: string | null
    } | null
    maxHr: { bpm: number; basis: string; date: string; workoutId: string | null } | null
    powerZones: RowingZone[] | null
    hrZones: RowingZone[] | null
    current: {
      profileId: string | null
      twoKSec: number | null
      maxHr: number | null
      powerZones: RowingZone[] | null
      hrZones: RowingZone[] | null
    }
  }

  const { t } = useTranslate('performance')
  const toast = useToast()

  const windows = ROWING_ZONE_WINDOWS
  const windowId = ref<RowingZoneWindow>('6m')
  const applying = ref(false)

  const { data, pending, error, refresh } = useAsyncData<RowingZonesResponse>(
    'performance-rowing-zones',
    () => ($fetch as any)('/api/performance/rowing-zones', { query: { window: windowId.value } }),
    { watch: [windowId], server: false }
  )

  const columns = computed<Array<{ key: keyof ZoneRow; label: string }>>(() => [
    { key: 'name', label: t.value('zones_col_zone', 'Zone') },
    { key: 'split', label: t.value('zones_col_split', 'Split /500m') },
    { key: 'watts', label: t.value('zones_col_watts', 'Watts') },
    { key: 'rate', label: t.value('zones_col_rate', 'Rate (spm)') },
    { key: 'hr', label: t.value('zones_col_hr', 'HR (bpm)') }
  ])

  const current = computed(() => data.value?.current)
  const hasCurrent = computed(
    () => !!(current.value?.powerZones?.length || current.value?.hrZones?.length)
  )
  const currentRows = computed(() =>
    rowingZoneRows(current.value?.powerZones, current.value?.hrZones)
  )
  const proposedRows = computed(() => rowingZoneRows(data.value?.powerZones, data.value?.hrZones))

  const currentBasis = computed(() => {
    const parts: string[] = []
    if (current.value?.twoKSec) {
      parts.push(
        t.value('zones_current_2k', '2k {time}', {
          time: formatDurationClock(current.value.twoKSec)
        })
      )
    }
    if (current.value?.maxHr) {
      parts.push(t.value('zones_current_max_hr', 'max HR {bpm}', { bpm: current.value.maxHr }))
    }
    return parts.length
      ? t.value('zones_based_on', 'Based on {parts}', { parts: parts.join(' · ') })
      : ''
  })

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC' // API sends date-only strings (parsed as UTC midnight)
    })

  const sessionsLine = computed(() => {
    const d = data.value
    if (!d || !d.firstSessionDate) return ''
    const first = formatDate(d.firstSessionDate)
    // Data is "short" when the first row is more than two weeks after the window start.
    const short =
      d.since &&
      new Date(d.firstSessionDate).getTime() - new Date(d.since).getTime() > 14 * 86400000
    if (short) {
      return t.value(
        'zones_sessions_short',
        '{n, plural, one {# row} other {# rows}} since {date}. Your data only goes back to {date}, so this uses less than the full period.',
        { n: d.sessions, date: first }
      )
    }
    return t.value('zones_sessions', '{n, plural, one {# row} other {# rows}} since {date}', {
      n: d.sessions,
      date: first
    })
  })

  async function apply() {
    applying.value = true
    try {
      await ($fetch as any)('/api/performance/rowing-zones', {
        method: 'POST',
        body: { window: windowId.value }
      })
      toast.add({ title: t.value('zones_applied', 'Training zones updated'), color: 'success' })
      await refresh()
    } catch (e: any) {
      toast.add({
        title: t.value('zones_apply_error', "Couldn't update your zones"),
        description: e?.data?.message || e?.statusMessage,
        color: 'error'
      })
    } finally {
      applying.value = false
    }
  }
</script>
