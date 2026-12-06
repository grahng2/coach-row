<template>
  <div
    class="bg-white dark:bg-gray-900 rounded-none sm:rounded-xl shadow-none sm:shadow p-6 border-x-0 sm:border-x border-y border-gray-100 dark:border-gray-800"
  >
    <div v-if="loading" class="flex justify-center py-12">
      <div class="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-500" />
    </div>

    <p v-else-if="error" class="py-12 text-center text-sm text-red-600 dark:text-red-400">
      {{ error }}
    </p>

    <p v-else-if="!totalTime" class="py-12 text-center text-sm text-gray-500">
      {{ t('zones_no_data', 'No heart rate or power data for this session.') }}
    </p>

    <div v-else class="space-y-4">
      <div v-if="hasHrData && hasPowerData" class="flex gap-2">
        <UButton
          v-for="type in ['hr', 'power'] as const"
          :key="type"
          :color="selectedZoneType === type ? 'primary' : 'neutral'"
          :variant="selectedZoneType === type ? 'solid' : 'ghost'"
          size="xs"
          @click="
            () => {
              selectedZoneType = type
            }
          "
        >
          {{ type === 'hr' ? t('zones_hr', 'Heart rate') : t('zones_power', 'Power') }}
        </UButton>
      </div>

      <div class="flex h-6 w-full rounded-full overflow-hidden bg-gray-100 dark:bg-gray-800">
        <div
          v-for="zone in zoneRows"
          :key="zone.index"
          :style="{ width: zone.pct + '%', backgroundColor: getZoneColor(zone.index) }"
          :title="`${zone.name}: ${zone.minutes} min`"
        />
      </div>

      <ul class="flex flex-wrap gap-x-5 gap-y-1 text-sm">
        <li v-for="zone in zoneRows" :key="zone.index" class="flex items-center gap-1.5">
          <span
            class="w-2.5 h-2.5 rounded-full"
            :style="{ backgroundColor: getZoneColor(zone.index) }"
          />
          <span class="text-gray-600 dark:text-gray-400">{{ zone.name }}</span>
          <span class="font-bold text-gray-900 dark:text-white tabular-nums"
            >{{ zone.minutes }} min</span
          >
        </li>
      </ul>
    </div>
  </div>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import { getZoneColor } from '~/utils/zone-colors'
  import { getPreferredMetric } from '~/utils/sportSettings'

  const { t } = useTranslate('workout')

  const props = defineProps<{
    workoutId: string
    publicToken?: string
    activityType?: string
    streamData?: any
  }>()

  type Zone = { name: string; min: number; max: number }

  const loading = ref(true)
  const error = ref<string | null>(null)
  const streams = ref<any>(null)
  const zones = ref<{ hrZones: Zone[]; powerZones: Zone[]; loadPreference?: string } | null>(null)
  const selectedZoneType = ref<'hr' | 'power'>('hr')

  const hasHrData = computed(
    () => streams.value?.heartrate?.length > 0 || streams.value?.hrZoneTimes?.length > 0
  )
  const hasPowerData = computed(
    () => streams.value?.watts?.length > 0 || streams.value?.powerZoneTimes?.length > 0
  )

  const currentZones = computed<Zone[]>(
    () => (selectedZoneType.value === 'hr' ? zones.value?.hrZones : zones.value?.powerZones) || []
  )

  /** Seconds per zone: the server's cached zone times when present, else computed from the stream. */
  const timeInZones = computed<number[]>(() => {
    const s = streams.value
    const list = currentZones.value
    if (!s || !list.length) return []
    const cached = selectedZoneType.value === 'hr' ? s.hrZoneTimes : s.powerZoneTimes
    if (cached?.length) return cached

    const values: number[] = (selectedZoneType.value === 'hr' ? s.heartrate : s.watts) || []
    const time: number[] = s.time || []
    const out = new Array(list.length).fill(0)
    for (let i = 1; i < values.length; i++) {
      const v = values[i]
      if (v == null || v < list[0]!.min) continue
      const idx = list.findIndex((z) => v <= z.max)
      out[idx === -1 ? list.length - 1 : idx] += (time[i] ?? i) - (time[i - 1] ?? i - 1)
    }
    return out
  })

  const totalTime = computed(() => timeInZones.value.reduce((a, b) => a + b, 0))

  const zoneRows = computed(() =>
    timeInZones.value
      .map((sec, index) => ({
        index,
        name: currentZones.value[index]?.name ?? `Z${index + 1}`,
        minutes: Math.round(sec / 60),
        pct: (sec / totalTime.value) * 100
      }))
      .filter((z) => z.pct > 0)
  )

  const DEFAULT_HR_ZONES: Zone[] = [
    { name: 'Z1 Recovery', min: 0, max: 120 },
    { name: 'Z2 Aerobic', min: 121, max: 145 },
    { name: 'Z3 Tempo', min: 146, max: 160 },
    { name: 'Z4 SubThreshold', min: 161, max: 175 },
    { name: 'Z5 SuperThreshold', min: 176, max: 185 },
    { name: 'Z6 Aerobic Capacity', min: 186, max: 200 },
    { name: 'Z7 Anaerobic', min: 201, max: 220 }
  ]

  const DEFAULT_POWER_ZONES: Zone[] = [
    { name: 'Z1 Active Recovery', min: 0, max: 137 },
    { name: 'Z2 Endurance', min: 138, max: 187 },
    { name: 'Z3 Tempo', min: 188, max: 225 },
    { name: 'SS Sweet Spot', min: 226, max: 240 },
    { name: 'Z4 Threshold', min: 241, max: 262 },
    { name: 'Z5 VO2 Max', min: 263, max: 300 },
    { name: 'Z6 Anaerobic', min: 301, max: 400 },
    { name: 'Z7 Neuromuscular', min: 401, max: 999 }
  ]

  async function fetchData() {
    if (!props.workoutId) return
    try {
      streams.value =
        props.streamData ||
        (await $fetch<any, string & {}>(
          props.publicToken
            ? `/api/share/workouts/${props.publicToken}/streams`
            : `/api/workouts/${props.workoutId}/streams`
        ))

      // Public share viewers have no profile, so no zones (same as before).
      const profile = await $fetch<any, string & {}>('/api/profile').catch(() => null)
      if (!profile?.profile) return
      const sportSettings = profile.profile.sportSettings || []
      const active =
        (props.activityType &&
          sportSettings.find((s: any) => !s.isDefault && s.types?.includes(props.activityType))) ||
        sportSettings.find((s: any) => s.isDefault)

      zones.value = {
        hrZones: active?.hrZones || DEFAULT_HR_ZONES,
        powerZones: active?.powerZones || DEFAULT_POWER_ZONES,
        loadPreference: active?.loadPreference
      }

      if (hasHrData.value || hasPowerData.value) {
        const preferred = getPreferredMetric(zones.value, {
          hasHr: hasHrData.value,
          hasPower: hasPowerData.value
        })
        selectedZoneType.value = preferred === 'power' || !hasHrData.value ? 'power' : 'hr'
      }
    } catch (e: any) {
      console.error('Error fetching zone data:', e)
      error.value = e.data?.message || t.value('zones_load_failed', 'Failed to load zone data')
    } finally {
      loading.value = false
    }
  }

  onMounted(fetchData)
</script>
