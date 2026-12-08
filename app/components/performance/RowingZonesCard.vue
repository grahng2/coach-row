<template>
  <UCard
    :ui="{
      root: 'rounded-none sm:rounded-lg shadow-none sm:shadow',
      body: 'p-4 sm:p-6 space-y-6'
    }"
  >
    <template #header>
      <div class="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <h2 class="text-base font-black uppercase tracking-widest text-gray-400">
          {{ t('zones_title', 'Training zones') }}
        </h2>
        <div class="flex gap-1">
          <UButton
            v-for="m in models"
            :key="m.id"
            size="xs"
            :color="m.id === model ? 'primary' : 'neutral'"
            :variant="m.id === model ? 'solid' : 'outline'"
            :loading="savingModel === m.id"
            @click="setModel(m.id)"
          >
            {{ m.label }}
          </UButton>
        </div>
      </div>
    </template>

    <div v-if="!data && pending" class="text-sm text-gray-500">
      {{ t('zones_loading', 'Loading…') }}
    </div>
    <p v-else-if="!data && error" class="text-sm text-gray-500">
      {{ t('zones_load_error', "Couldn't load your recent rows. Try again later.") }}
    </p>

    <template v-else-if="data">
      <!-- Thresholds -->
      <div v-if="shown" class="space-y-2">
        <div class="flex flex-wrap items-center gap-2">
          <UBadge :color="confidence.color" variant="subtle" size="sm">
            {{ confidence.label }}
          </UBadge>
          <span v-if="!saved" class="text-xs text-gray-500">
            {{ t('zones_estimate_only', 'Estimate from your rows, not saved yet') }}
          </span>
          <span v-if="shown.hrEstimated" class="text-xs text-gray-500">
            {{ t('zones_hr_estimated', 'Heart rates estimated from max HR') }}
          </span>
        </div>
        <div class="grid gap-3 sm:grid-cols-3">
          <div
            v-for="l in thresholdTiles"
            :key="l.key"
            class="rounded-md border border-gray-200 p-3 dark:border-gray-800"
          >
            <div class="text-xs font-semibold uppercase tracking-wider text-gray-500">
              {{ l.name }}
            </div>
            <div class="font-semibold tabular-nums text-gray-900 dark:text-white">
              {{ l.value }}
            </div>
            <div v-if="l.hint" class="text-xs text-gray-500">{{ l.hint }}</div>
          </div>
        </div>
        <UAlert
          v-if="shown.stale && shown.staleReason"
          color="warning"
          variant="subtle"
          icon="i-lucide-clock"
          :title="shown.staleReason"
          :description="
            t('zones_stale_hint', 'A 2k or 30-minute test would bring your zones up to date.')
          "
        />
      </div>

      <!-- Zone table -->
      <div v-if="hasZones" class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="text-left text-xs uppercase tracking-wider text-gray-500">
              <th v-for="col in columns" :key="col.key" class="py-2 pr-4 font-semibold">
                {{ col.label }}
              </th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-200 dark:divide-gray-800">
            <tr v-for="row in zoneRows" :key="row.name">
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
      <p v-else class="text-sm text-gray-500">
        {{
          t(
            'zones_empty',
            'No zones yet — open "What the data says" below and use your recent rows to set them.'
          )
        }}
      </p>

      <!-- Last 28 days -->
      <div v-if="dist" class="space-y-2">
        <h3 class="text-sm font-semibold text-gray-900 dark:text-white">
          {{ t('zones_dist_title', 'Last 28 days') }}
          <span class="text-xs font-normal text-gray-500">· {{ dist.basisLabel }}</span>
        </h3>
        <div class="flex h-3 overflow-hidden rounded-full bg-gray-100 dark:bg-gray-800">
          <div
            v-for="(p, i) in dist.pct"
            :key="i"
            :style="{ width: `${p}%`, backgroundColor: DIST_COLORS[i] }"
          />
        </div>
        <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-600 dark:text-gray-400">
          <span v-for="(p, i) in dist.pct" :key="i" class="flex items-center gap-1">
            <span class="h-2 w-2 rounded-full" :style="{ backgroundColor: DIST_COLORS[i] }" />
            {{ THREE_ZONE_NAMES[i] }}: {{ p }}% ·
            {{ rowsText(dist.sessions[i] ?? 0) }}
          </span>
        </div>
        <p class="text-xs text-gray-500">
          {{ t('zones_dist_hint', 'Most rowing time should sit in Z1 (≈80–90%).') }}
        </p>
      </div>

      <!-- What the data says -->
      <UCollapsible class="border-t border-gray-200 pt-4 dark:border-gray-800">
        <UButton
          color="neutral"
          variant="link"
          class="p-0 font-semibold"
          trailing-icon="i-lucide-chevron-down"
        >
          {{ t('zones_data_title', 'What the data says') }}
        </UButton>
        <template #content>
          <div class="space-y-3 pt-3">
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
            <div v-if="pending" class="text-sm text-gray-500">
              {{ t('zones_loading', 'Loading…') }}
            </div>
            <p v-else-if="!hasEstimate" class="text-sm text-gray-500">
              {{ t('zones_no_data', 'No rows with enough data in this period.') }}
            </p>
            <template v-else>
              <p class="text-sm text-gray-700 dark:text-gray-300">
                {{ estimateLine }}
                <span v-if="diffLine" class="font-semibold text-primary-600 dark:text-primary-400">
                  ({{ diffLine }})
                </span>
              </p>
              <p class="text-xs text-gray-500">
                {{ analysedText }}
              </p>
              <ul v-if="evidence.length" class="space-y-1 text-xs text-gray-600 dark:text-gray-400">
                <li v-for="(e, i) in evidence" :key="i" class="flex justify-between gap-2">
                  <span>{{ e.target }} · {{ e.label }} · {{ formatDate(e.date) }}</span>
                  <span class="tabular-nums">{{ e.weight }}%</span>
                </li>
              </ul>
              <UButton :loading="applying" icon="i-lucide-check" @click="void apply()">
                {{ t('zones_apply', 'Update zones') }}
              </UButton>
            </template>
          </div>
        </template>
      </UCollapsible>

      <!-- Lab / test values -->
      <UCollapsible class="border-t border-gray-200 pt-4 dark:border-gray-800">
        <UButton
          color="neutral"
          variant="link"
          class="p-0 font-semibold"
          trailing-icon="i-lucide-chevron-down"
        >
          {{ t('zones_manual_title', 'Enter lab / test values') }}
        </UButton>
        <template #content>
          <div class="space-y-3 pt-3">
            <div
              v-if="data.current.manual"
              class="flex flex-wrap items-center justify-between gap-2 rounded-md bg-gray-50 p-2 text-xs dark:bg-gray-900"
            >
              <span>
                {{
                  t('zones_manual_pinned', 'Pinned values from {date}: {values}', {
                    date: formatDate(data.current.manual.date),
                    values: manualSummary
                  })
                }}
              </span>
              <UButton
                size="xs"
                color="neutral"
                variant="outline"
                :loading="applying"
                @click="void apply(null)"
              >
                {{ t('zones_manual_clear', 'Clear') }}
              </UButton>
            </div>
            <p class="text-xs text-gray-500">
              {{
                t(
                  'zones_manual_hint',
                  'Values you enter here outweigh estimates from your rows. Leave a field empty to keep estimating it.'
                )
              }}
            </p>
            <div class="grid grid-cols-2 gap-2 sm:grid-cols-5">
              <UInput
                v-for="f in manualFields"
                :key="f.key"
                v-model.number="manualForm[f.key]"
                type="number"
                :placeholder="f.label"
                :aria-label="f.label"
              />
            </div>
            <UInput
              v-model="manualNote"
              :placeholder="t('zones_manual_note', 'Note (e.g. lab test, step test)')"
              class="w-full"
            />
            <p v-if="manualError" class="text-sm text-red-600 dark:text-red-400">
              {{ manualError }}
            </p>
            <UButton :loading="applying" icon="i-lucide-save" @click="saveManual">
              {{ t('zones_manual_save', 'Save values') }}
            </UButton>
          </div>
        </template>
      </UCollapsible>

      <!-- History -->
      <UCollapsible
        v-if="history.length"
        class="border-t border-gray-200 pt-4 dark:border-gray-800"
      >
        <UButton
          color="neutral"
          variant="link"
          class="p-0 font-semibold"
          trailing-icon="i-lucide-chevron-down"
        >
          {{ t('zones_history_title', 'History') }}
        </UButton>
        <template #content>
          <ul class="space-y-1 pt-3 text-xs text-gray-600 dark:text-gray-400">
            <li v-for="(h, i) in history" :key="i" class="flex flex-wrap justify-between gap-2">
              <span class="tabular-nums">
                {{ formatDate(h.at) }} · LT1 {{ fmtW(h.lt1Watts) }} · LT2 {{ fmtW(h.lt2Watts) }}
              </span>
              <span>{{ h.reason }}</span>
            </li>
          </ul>
        </template>
      </UCollapsible>
    </template>
  </UCard>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import {
    ROWING_ZONE_WINDOWS,
    formatSplit,
    rowingZoneRows,
    wattsToSplit,
    type RowingZone,
    type RowingZoneWindow
  } from '~~/shared/rowing'
  import {
    THREE_ZONE_NAMES,
    rowingSixZonesFromThresholds,
    rowingThreeZonesFromThresholds,
    type RowingThresholds,
    type RowingZoneModel,
    type StoredRowingThresholdConfig
  } from '~~/shared/rowing-thresholds'
  import { getZoneColor } from '~/utils/zone-colors'

  type ZoneRow = ReturnType<typeof rowingZoneRows>[number]
  type ManualKey = 'lt1Watts' | 'lt2Watts' | 'lt1Hr' | 'lt2Hr' | 'maxHr'
  type ZoneSet = { powerZones: RowingZone[] | null; hrZones: RowingZone[] | null }

  /** Mirrors RowingThresholdEstimate (server/utils/services/rowingThresholdService.ts). */
  interface RowingThresholdEstimate {
    window: RowingZoneWindow
    since: string | null
    sessionsAnalyzed: number
    thresholds: RowingThresholds
    six: ZoneSet
    three: ZoneSet
    distribution: {
      days: 28
      basis: 'power' | 'hr' | null
      seconds: [number, number, number]
      sessions: [number, number, number]
    }
    current: {
      profileId: string | null
      model: RowingZoneModel
      thresholds: RowingThresholds | null
      manual: StoredRowingThresholdConfig['manual'] | null
      history: NonNullable<StoredRowingThresholdConfig['history']>
    }
  }

  const { t } = useTranslate('performance')
  const toast = useToast()

  const windows = ROWING_ZONE_WINDOWS
  const windowId = ref<RowingZoneWindow>('6m')
  const applying = ref(false)
  const savingModel = ref<RowingZoneModel | null>(null)
  // Easy / moderate / hard: green, amber, red from the app's zone palette.
  const DIST_COLORS = [getZoneColor(0), getZoneColor(2), getZoneColor(4)]
  const THREE_ZONE_RATES = ['≤20', '20–24', '24+']

  const { data, pending, error, refresh } = useAsyncData<RowingThresholdEstimate>(
    'performance-rowing-zones',
    () => ($fetch as any)('/api/performance/rowing-zones', { query: { window: windowId.value } }),
    { watch: [windowId], server: false }
  )

  const models = computed<Array<{ id: RowingZoneModel; label: string }>>(() => [
    { id: 'three', label: t.value('zones_model_three', '3 zones (LT1/LT2)') },
    { id: 'six', label: t.value('zones_model_six', '6 rowing bands') }
  ])
  const model = computed<RowingZoneModel>(() => data.value?.current.model ?? 'six')

  const hasData = (th: RowingThresholds | null | undefined) =>
    !!th && (th.lt1Watts != null || th.lt2Watts != null || th.maxHr != null)
  const saved = computed(() =>
    hasData(data.value?.current.thresholds) ? data.value!.current.thresholds : null
  )
  const hasEstimate = computed(() => hasData(data.value?.thresholds))
  /** Saved thresholds, else this window's estimate. */
  const shown = computed(() => saved.value ?? (hasEstimate.value ? data.value!.thresholds : null))

  const fmtW = (w: number | null | undefined) => (w == null ? '—' : `${Math.round(w)} W`)
  const fmtPower = (w: number | null | undefined) =>
    w == null ? '—' : `${formatSplit(wattsToSplit(w), false)} /500m · ${Math.round(w)} W`

  const thresholdTiles = computed(() => {
    const th = shown.value!
    const hr = (b: number | null) => (b == null ? '' : ` · ${Math.round(b)} bpm`)
    return [
      {
        key: 'lt1',
        name: 'LT1',
        value: fmtPower(th.lt1Watts) + hr(th.lt1Hr),
        hint: t.value('zones_lt1_hint', 'Aerobic threshold: easy, conversational ceiling')
      },
      {
        key: 'lt2',
        name: 'LT2',
        value: fmtPower(th.lt2Watts) + hr(th.lt2Hr),
        hint: t.value('zones_lt2_hint', 'The hardest pace you can hold ~40–60 min')
      },
      {
        key: 'max',
        name: t.value('zones_max_hr', 'Max HR'),
        value: th.maxHr == null ? '—' : `${Math.round(th.maxHr)} bpm`,
        hint: ''
      }
    ]
  })

  const confidence = computed(() => {
    const c = shown.value?.confidence ?? 0
    if (c >= 0.7)
      return { color: 'success' as const, label: t.value('zones_conf_high', 'High confidence') }
    if (c >= 0.4)
      return { color: 'warning' as const, label: t.value('zones_conf_medium', 'Medium confidence') }
    return { color: 'neutral' as const, label: t.value('zones_conf_low', 'Low confidence') }
  })

  /** Zones for the selected model: from the saved thresholds, else the estimate. */
  const zones = computed(() => {
    const d = data.value
    if (!d) return null
    if (saved.value) {
      return model.value === 'three'
        ? rowingThreeZonesFromThresholds(saved.value)
        : rowingSixZonesFromThresholds(saved.value)
    }
    return model.value === 'three' ? d.three : d.six
  })
  const hasZones = computed(() => !!(zones.value?.powerZones || zones.value?.hrZones))

  function threeZoneRows(power: RowingZone[] | null, hr: RowingZone[] | null): ZoneRow[] {
    const s = (w: number) => formatSplit(wattsToSplit(w), false)
    return THREE_ZONE_NAMES.map((name, i) => {
      const p = power?.[i]
      const h = hr?.[i]
      let split = '—'
      let watts = '—'
      if (p) {
        if (i === 0) {
          split = `slower than ${s(p.max + 1)}`
          watts = `under ${p.max + 1} W`
        } else if (i === 2) {
          split = `faster than ${s(p.min - 1)}`
          watts = `over ${p.min - 1} W`
        } else {
          split = `${s(p.max)}–${s(p.min)}`
          watts = `${p.min}–${p.max} W`
        }
      }
      const hrText = !h
        ? '—'
        : i === 0
          ? `under ${h.max + 1}`
          : i === 2
            ? `${h.min}+`
            : `${h.min}–${h.max}`
      return { name, split, watts, rate: THREE_ZONE_RATES[i]!, hr: hrText }
    })
  }

  const zoneRows = computed(() => {
    const z = zones.value
    if (!z) return []
    return model.value === 'three'
      ? threeZoneRows(z.powerZones, z.hrZones)
      : rowingZoneRows(z.powerZones, z.hrZones)
  })

  const columns = computed<Array<{ key: keyof ZoneRow; label: string }>>(() => [
    { key: 'name', label: t.value('zones_col_zone', 'Zone') },
    { key: 'split', label: t.value('zones_col_split', 'Split /500m') },
    { key: 'watts', label: t.value('zones_col_watts', 'Watts') },
    { key: 'rate', label: t.value('zones_col_rate', 'Rate (spm)') },
    { key: 'hr', label: t.value('zones_col_hr', 'HR (bpm)') }
  ])

  const dist = computed(() => {
    const d = data.value?.distribution
    if (!d?.basis) return null
    const total = d.seconds.reduce((a, b) => a + b, 0)
    if (!total) return null
    return {
      pct: d.seconds.map((s) => Math.round((s / total) * 100)),
      sessions: d.sessions,
      basisLabel:
        d.basis === 'power'
          ? t.value('zones_dist_basis_power', 'by power')
          : t.value('zones_dist_basis_hr', 'by heart rate')
    }
  })

  // ICU plurals contain "}}", so they can't live in template interpolations.
  const rowsText = (n: number) =>
    t.value('zones_dist_sessions', '{n, plural, one {# row} other {# rows}}', { n })
  const analysedText = computed(() =>
    t.value('zones_sessions_analyzed', '{n, plural, one {# row} other {# rows}} analysed', {
      n: data.value?.sessionsAnalyzed ?? 0
    })
  )

  const estimateLine = computed(() => {
    const th = data.value!.thresholds
    return t.value('zones_estimate_line', 'Estimate: LT1 {lt1} · LT2 {lt2}', {
      lt1: fmtPower(th.lt1Watts),
      lt2: fmtPower(th.lt2Watts)
    })
  })

  const diffLine = computed(() => {
    const est = data.value?.thresholds
    const cur = saved.value
    if (!est || !cur) return ''
    const parts: string[] = []
    for (const [name, a, b] of [
      ['LT1', est.lt1Watts, cur.lt1Watts],
      ['LT2', est.lt2Watts, cur.lt2Watts]
    ] as const) {
      if (a == null || b == null) continue
      const diff = Math.round(a) - Math.round(b)
      parts.push(`${name} ${diff > 0 ? '+' : diff < 0 ? '−' : '±'}${Math.abs(diff)} W`)
    }
    return parts.length
      ? t.value('zones_vs_saved', '{diff} vs saved', { diff: parts.join(' · ') })
      : ''
  })

  const TARGET_LABELS: Record<string, string> = {
    lt1: 'LT1',
    lt2: 'LT2',
    lt1Hr: 'LT1 HR',
    lt2Hr: 'LT2 HR',
    maxHr: 'Max HR'
  }
  const evidence = computed(() =>
    (data.value?.thresholds.sources ?? [])
      .filter((s) => (s.weight ?? 0) >= 0.05)
      .sort((a, b) => (b.weight ?? 0) - (a.weight ?? 0))
      .slice(0, 12)
      .map((s) => ({
        target: TARGET_LABELS[s.target] ?? s.target,
        label: s.label,
        date: s.date,
        weight: Math.round((s.weight ?? 0) * 100)
      }))
  )

  const history = computed(() => [...(data.value?.current.history ?? [])].reverse().slice(0, 10))

  const manualFields = computed<Array<{ key: ManualKey; label: string }>>(() => [
    { key: 'lt1Watts', label: t.value('zones_manual_lt1w', 'LT1 W') },
    { key: 'lt2Watts', label: t.value('zones_manual_lt2w', 'LT2 W') },
    { key: 'lt1Hr', label: t.value('zones_manual_lt1hr', 'LT1 HR') },
    { key: 'lt2Hr', label: t.value('zones_manual_lt2hr', 'LT2 HR') },
    { key: 'maxHr', label: t.value('zones_manual_maxhr', 'Max HR') }
  ])
  const manualForm = reactive<Partial<Record<ManualKey, number | ''>>>({})
  const manualNote = ref('')

  const manualSummary = computed(() => {
    const m = data.value?.current.manual
    if (!m) return ''
    return manualFields.value
      .filter((f) => m[f.key] != null)
      .map((f) => `${f.label} ${m[f.key]}`)
      .join(' · ')
  })

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC'
    })

  const errorText = (e: any) =>
    e?.data?.data?.issues?.[0]?.message || e?.data?.message || e?.statusMessage

  async function post(body: Record<string, unknown>) {
    data.value = await ($fetch as any)('/api/performance/rowing-zones', { method: 'POST', body })
    // Model-only responses use the default window; re-read with the selected one.
    if (!('window' in body)) await refresh()
  }

  async function setModel(m: RowingZoneModel) {
    if (m === model.value) return
    savingModel.value = m
    try {
      await post({ model: m })
    } catch (e: any) {
      toast.add({
        title: t.value('zones_apply_error', "Couldn't update your zones"),
        description: errorText(e),
        color: 'error'
      })
    } finally {
      savingModel.value = null
    }
  }

  async function apply(manual?: Record<string, unknown> | null) {
    applying.value = true
    try {
      await post({ window: windowId.value, ...(manual !== undefined ? { manual } : {}) })
      toast.add({ title: t.value('zones_applied', 'Training zones updated'), color: 'success' })
      return true
    } catch (e: any) {
      toast.add({
        title: t.value('zones_apply_error', "Couldn't update your zones"),
        description: errorText(e),
        color: 'error'
      })
      return false
    } finally {
      applying.value = false
    }
  }

  const manualError = ref('')

  // Prefill from the pinned set: POST replaces it, so the form must hold the whole set.
  watch(
    () => JSON.stringify(data.value?.current.manual ?? null),
    () => {
      const m = data.value?.current.manual
      for (const f of manualFields.value) manualForm[f.key] = m?.[f.key] ?? ''
      manualNote.value = m?.note ?? ''
      manualError.value = ''
    },
    { immediate: true }
  )

  /** Mirrors the server's manualSchema (rowing-zones.post.ts). */
  function validateManual(m: Partial<Record<ManualKey, number>>): string {
    for (const k of ['lt1Watts', 'lt2Watts'] as const) {
      const v = m[k]
      if (v != null && (v < 50 || v > 800))
        return t.value('zones_manual_err_watts', 'Watts must be between 50 and 800')
    }
    for (const k of ['lt1Hr', 'lt2Hr', 'maxHr'] as const) {
      const v = m[k]
      if (v != null && (!Number.isInteger(v) || v < 80 || v > 230))
        return t.value(
          'zones_manual_err_hr',
          'Heart rates must be whole numbers between 80 and 230'
        )
    }
    const lt = (a?: number, b?: number) => a == null || b == null || a < b
    if (!lt(m.lt1Watts, m.lt2Watts))
      return t.value('zones_manual_err_lt_watts', 'LT1 watts must be below LT2 watts')
    if (!lt(m.lt1Hr, m.lt2Hr) || !lt(m.lt2Hr, m.maxHr) || !lt(m.lt1Hr, m.maxHr))
      return t.value('zones_manual_err_lt_hr', 'Heart rates must be LT1 < LT2 < max HR')
    return ''
  }

  async function saveManual() {
    const manual: Partial<Record<ManualKey, number>> & { note?: string } = {}
    for (const f of manualFields.value) {
      const v = manualForm[f.key]
      if (typeof v === 'number' && Number.isFinite(v)) manual[f.key] = v
    }
    manualError.value = validateManual(manual)
    if (manualError.value) return
    const hasValues = Object.keys(manual).length > 0
    // All fields emptied: unpin everything (same as Clear).
    if (!hasValues) {
      if (data.value?.current.manual) await apply(null)
      return
    }
    if (manualNote.value.trim()) manual.note = manualNote.value.trim()
    await apply(manual)
  }
</script>
