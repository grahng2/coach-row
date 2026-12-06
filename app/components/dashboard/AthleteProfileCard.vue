<template>
  <UCard
    v-if="isOnboarded"
    :ui="{
      root: 'rounded-none sm:rounded-lg shadow-none sm:shadow',
      header: 'px-4 sm:px-6',
      body: 'p-0 sm:p-6'
    }"
    class="flex flex-col overflow-hidden"
  >
    <template #header>
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <UIcon name="i-heroicons-user-circle" class="w-5 h-5 text-primary-500" />
          <h3 class="font-bold text-sm tracking-tight uppercase">
            {{ t('athlete_profile_you', 'You') }}
          </h3>
        </div>
        <UButton
          to="/profile/settings"
          icon="i-heroicons-pencil"
          color="neutral"
          variant="ghost"
          size="xs"
        >
          {{ t('athlete_profile_edit', 'Edit profile') }}
        </UButton>
      </div>
    </template>

    <div
      v-if="userStore?.loading && !userStore?.profile"
      class="space-y-3 animate-pulse flex-grow px-4 py-4 sm:p-0"
    >
      <div class="h-4 bg-gray-200 dark:bg-gray-700 rounded w-32" />
      <div class="h-4 bg-gray-200 dark:bg-gray-700 rounded w-48" />
      <div class="text-xs text-gray-400">{{ t('athlete_profile_loading') }}</div>
    </div>

    <div v-else-if="userStore?.profile" class="space-y-0 sm:space-y-4 flex-grow">
      <!-- Rowing: 2k reference from the rowing sport profile -->
      <NuxtLink v-if="rowingProfile" to="/performance/tests" :class="moduleClass">
        <p :class="labelClass">{{ t('athlete_profile_rowing', 'Rowing') }}</p>
        <div v-if="rowing2k" class="grid grid-cols-3 gap-3">
          <div>
            <div class="text-[10px] font-bold text-gray-500 uppercase">
              {{ t('athlete_profile_2k_time', '2k time') }}
            </div>
            <div class="text-sm font-bold text-gray-900 dark:text-white">{{ rowing2k.time }}</div>
          </div>
          <div>
            <div class="text-[10px] font-bold text-gray-500 uppercase">
              {{ t('athlete_profile_split', 'Split') }}
            </div>
            <div class="text-sm font-bold text-gray-900 dark:text-white">
              {{ rowing2k.split }}<span class="text-[9px] opacity-70"> /500m</span>
            </div>
          </div>
          <div>
            <div class="text-[10px] font-bold text-gray-500 uppercase">
              {{ t('athlete_profile_power', 'Power') }}
            </div>
            <div class="text-sm font-bold text-gray-900 dark:text-white">
              {{ rowing2k.watts }}<span class="text-[9px] opacity-70"> W</span>
            </div>
          </div>
        </div>
        <p v-else class="text-xs text-gray-500">
          {{ t('athlete_profile_no_2k', 'No 2k test yet. Log one under Tests.') }}
        </p>
      </NuxtLink>

      <!-- Readiness in plain words -->
      <button v-if="readinessParts.length" :class="moduleClass" @click="$emit('open-wellness')">
        <p :class="labelClass">{{ t('athlete_profile_readiness', 'Readiness') }}</p>
        <p class="text-sm font-bold text-gray-900 dark:text-white">
          {{ readinessParts.join(' · ') }}
        </p>
      </button>

      <!-- Weight -->
      <div v-if="userStore.displayWeight" :class="staticModuleClass">
        <p :class="labelClass">{{ t('athlete_profile_weight', 'Weight') }}</p>
        <p class="text-sm font-bold text-gray-900 dark:text-white">
          {{ userStore.displayWeight.toFixed(1) }}
          <span class="text-[9px] opacity-70">{{ userStore.weightUnitLabel }}</span>
        </p>
      </div>

      <!-- Upcoming events -->
      <div v-if="upcomingEvents.length" :class="staticModuleClass">
        <div class="flex items-center justify-between">
          <p :class="labelClass">{{ t('athlete_profile_upcoming_events', 'Upcoming events') }}</p>
          <UButton
            to="/events"
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-heroicons-arrow-right"
          />
        </div>
        <NuxtLink
          v-for="event in upcomingEvents"
          :key="event.id"
          :to="`/events/${event.id}`"
          class="flex items-center justify-between gap-3 rounded-lg p-1 text-sm hover:bg-white/70 dark:hover:bg-gray-700/40"
        >
          <span class="font-bold text-gray-900 dark:text-white truncate">{{ event.title }}</span>
          <span class="text-xs text-gray-500 shrink-0">
            {{ formatDate(event.date, 'MMM d') }} · {{ formatDaysUntil(event.date) }}
          </span>
        </NuxtLink>
      </div>
    </div>
  </UCard>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import { formatSplit, isRowingSportProfile, splitToWatts } from '#shared/rowing'

  defineEmits(['open-wellness'])

  const { t } = useTranslate('dashboard')
  const userStore = useUserStore()
  const integrationStore = useIntegrationStore()
  const { formatDate, getUserLocalDate } = useFormat()

  const moduleClass =
    'block w-full text-left px-4 py-4 sm:p-4 border-b border-gray-200 dark:border-gray-800 sm:border-b-0 last:border-b-0 sm:rounded-xl sm:bg-gray-50 sm:dark:bg-gray-800/50 sm:ring-1 sm:ring-inset sm:ring-gray-200 sm:dark:ring-gray-700 sm:hover:ring-primary-500/50 transition-all duration-200'
  const staticModuleClass =
    'w-full px-4 py-4 sm:p-4 border-b border-gray-200 dark:border-gray-800 sm:border-b-0 last:border-b-0 sm:rounded-xl sm:bg-gray-50 sm:dark:bg-gray-800/50 sm:ring-1 sm:ring-inset sm:ring-gray-200 sm:dark:ring-gray-700'
  const labelClass = 'text-[10px] font-bold text-gray-500 uppercase tracking-widest mb-2'

  const isOnboarded = computed(
    () =>
      integrationStore.intervalsConnected ||
      (integrationStore.integrationStatus?.integrations?.length || 0) > 0 ||
      !!(
        userStore.dataSyncStatus?.workouts ||
        userStore.dataSyncStatus?.nutrition ||
        userStore.dataSyncStatus?.wellness
      )
  )

  const rowingProfile = computed(() =>
    (userStore.profile?.sportSettings || []).find((s: any) => isRowingSportProfile(s.types))
  )
  const rowing2k = computed(() => {
    const sec = Number(rowingProfile.value?.zoneConfiguration?.rowing2kSec)
    if (!sec || sec <= 0) return null
    const split = sec / 4
    return {
      time: formatSplit(sec, false),
      split: formatSplit(split, false),
      watts: Math.round(splitToWatts(split) || 0)
    }
  })

  // Last 28 days of wellness, ascending; the "normal" baseline for HRV / resting HR.
  const wellnessHistory = ref<any[]>([])
  const upcomingEvents = ref<any[]>([])

  function baseline(key: 'hrv' | 'restingHr'): number | null {
    // Leave out the newest reading: that's the value being compared.
    const values = wellnessHistory.value
      .map((d) => d[key])
      .filter((v): v is number => typeof v === 'number')
      .slice(0, -1)
    return values.length >= 3 ? values.reduce((a, b) => a + b, 0) / values.length : null
  }

  // ponytail: fixed ±10% HRV / ±3 bpm bands; use per-user variability if it proves too noisy.
  function vsNormal(value: number, normal: number | null, tolerance: number) {
    if (normal == null) return null
    if (value > normal + tolerance) return t.value('athlete_profile_above_normal', 'above normal')
    if (value < normal - tolerance) return t.value('athlete_profile_below_normal', 'below normal')
    return t.value('athlete_profile_normal', 'normal')
  }

  const readinessParts = computed(() => {
    const p = userStore.profile
    if (!p) return []
    const parts: string[] = []
    if (p.recentSleep) {
      const mins = Math.round(p.recentSleep * 60)
      parts.push(
        `${t.value('athlete_profile_slept', 'Slept')} ${Math.floor(mins / 60)}h ${String(mins % 60).padStart(2, '0')}m`
      )
    }
    if (p.recentHRV) {
      const normal = baseline('hrv')
      const status = vsNormal(p.recentHRV, normal, (normal ?? 0) * 0.1)
      parts.push(`HRV ${status ?? `${Math.round(p.recentHRV)} ms`}`)
    } else if (p.restingHr) {
      const status = vsNormal(p.restingHr, baseline('restingHr'), 3)
      parts.push(
        `${t.value('athlete_profile_resting_hr', 'Resting HR')} ${status ?? `${p.restingHr} bpm`}`
      )
    }
    return parts
  })

  async function fetchData() {
    const today = getUserLocalDate()
    const start = new Date(today)
    start.setDate(today.getDate() - 28)
    const day = (d: Date) => d.toISOString().split('T')[0]

    const [wellness, events] = await Promise.all([
      ($fetch as any)(`/api/wellness/trend?startDate=${day(start)}&endDate=${day(today)}`).catch(
        () => []
      ),
      ($fetch as any)('/api/events').catch(() => [])
    ])

    wellnessHistory.value = Array.isArray(wellness) ? wellness : []
    today.setHours(0, 0, 0, 0)
    upcomingEvents.value = (Array.isArray(events) ? events : [])
      .filter((e: any) => new Date(e?.date).getTime() >= today.getTime())
      .slice(0, 3)
  }

  function formatDaysUntil(dateStr: string): string {
    const eventDate = new Date(dateStr)
    const today = getUserLocalDate()
    today.setHours(0, 0, 0, 0)
    eventDate.setHours(0, 0, 0, 0)
    const days = Math.ceil((eventDate.getTime() - today.getTime()) / 86_400_000)
    if (days <= 0) return t.value('athlete_profile_today', 'today')
    return days === 1
      ? t.value('athlete_profile_in_one_day', 'in 1 day')
      : t.value('athlete_profile_in_days', 'in {days} days', { days })
  }

  onMounted(fetchData)
</script>
