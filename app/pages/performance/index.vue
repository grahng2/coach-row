<template>
  <UDashboardPanel id="performance">
    <template #header>
      <UDashboardNavbar :title="t('page_title')">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <div class="flex items-center gap-2">
            <ClientOnly>
              <DashboardTriggerMonitorButton />
            </ClientOnly>
            <UButton
              icon="i-lucide-timer"
              color="neutral"
              variant="outline"
              size="sm"
              to="/performance/tests"
            >
              Tests
            </UButton>
            <UButton
              icon="i-heroicons-adjustments-horizontal"
              color="neutral"
              variant="outline"
              size="sm"
              @click="
                () => {
                  isPerformanceSettingsModalOpen = true
                }
              "
            >
              {{ t('nav_customize') }}
            </UButton>
          </div>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="relative p-0 sm:p-6 space-y-4 sm:space-y-6 pb-24">
        <PerformanceSettingsModal v-model:open="isPerformanceSettingsModalOpen" />
        <div
          v-if="isGarminConnected"
          class="px-4 pt-1 sm:px-0 sm:pt-0 sm:absolute sm:right-6 sm:top-6 sm:z-10"
        >
          <div class="flex items-center gap-1.5">
            <span
              class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest"
            >
              {{ tc('attribution_garmin') }}
            </span>
            <img
              src="/images/logos/Garmin-Tag-black-high-res.png"
              class="h-5 w-auto dark:hidden"
              alt="Garmin"
            />
            <img
              src="/images/logos/Garmin-Tag-white-high-res.png"
              class="hidden h-5 w-auto dark:block"
              alt="Garmin"
            />
          </div>
        </div>

        <!-- Dashboard Branding -->
        <div class="px-4 sm:px-0">
          <h1 class="text-4xl font-black text-gray-900 dark:text-white uppercase tracking-tight">
            {{ t('branding_title') }}
          </h1>
          <p
            class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-[0.2em] mt-1 italic"
          >
            {{ t('branding_subtitle') }}
          </p>
        </div>

        <!-- Personal Bests (Hall of Fame) -->
        <div
          v-if="sectionSettings.records?.visible !== false && hasPersonalBests"
          class="space-y-4"
        >
          <div class="flex items-center justify-between px-4 sm:px-0">
            <h2 class="text-base font-black uppercase tracking-widest text-gray-400">
              {{ t('bests_header') }}
            </h2>
            <UButton
              to="/performance/tests"
              icon="i-lucide-timer"
              color="neutral"
              variant="link"
              size="xs"
              trailing-icon="i-lucide-arrow-right"
            >
              {{ t('bests_latest_tests_link', 'Latest tests') }}
            </UButton>
          </div>
          <PerformanceBestsSummary :personal-bests="profileData?.personalBests || []" />
        </div>

        <!-- Rowing training zones (always shown, not a customizable section) -->
        <RowingZonesCard />

        <!-- FTP / split trend -->
        <div v-if="sectionSettings.ftp?.visible !== false" class="space-y-4">
          <PerformanceFtpEvolutionCard
            v-model:period="ftpPeriod"
            v-model:scope="ftpScope"
            :period-options="ftpPeriodOptions"
            :scope-options="workoutScopeOptions"
            :sport="scopeToSport(ftpScope)"
            :tags="scopeToTags(ftpScope)"
            :settings="chartSettings.ftp"
            @settings="
              openChartSettings('ftp', t('ftp_evolution_title'), {
                unit: 'W',
                max: 500,
                step: 10,
                showOverlays: false,
                showEstimatedFtpOption: true
              })
            "
          />
        </div>

        <!-- Activity Highlights -->
        <div v-if="sectionSettings.highlights?.visible !== false" class="space-y-4">
          <div
            class="flex flex-col gap-3 px-4 sm:flex-row sm:items-center sm:justify-between sm:px-0"
          >
            <h2 class="text-base font-black uppercase tracking-widest text-gray-400">
              {{ t('highlights_header') }}
            </h2>
            <div class="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
              <USelectMenu
                v-model="highlightsScope"
                :items="workoutScopeOptions"
                value-key="value"
                label-key="label"
                class="w-full sm:w-52"
                size="xs"
                color="neutral"
                variant="outline"
              />
              <USelect
                v-model="highlightsPeriod"
                :items="periodOptions"
                size="xs"
                class="w-full sm:w-36"
                color="neutral"
                variant="outline"
              />
            </div>
          </div>
          <ActivityHighlights
            :period="highlightsPeriod"
            :sport="scopeToSport(highlightsScope)"
            :tags="scopeToTags(highlightsScope)"
          />
        </div>

        <!-- Fitness & fatigue (hidden by default) -->
        <div v-if="sectionSettings.pmc?.visible" class="space-y-4">
          <PerformancePmcCard
            v-model:period="pmcPeriod"
            :period-options="pmcPeriodOptions"
            :settings="chartSettings.pmc"
            @settings="
              openChartSettings('pmc', t('pmc_fitness_fatigue_title', 'Fitness & fatigue'), {
                max: 150,
                step: 5,
                showOverlays: false,
                showWellnessEventsOption: true
              })
            "
          />
        </div>

        <!-- Power Duration Curve (hidden by default) -->
        <div v-if="sectionSettings.powerCurve?.visible" class="space-y-4">
          <PerformancePowerCurveCard
            v-model:period="powerCurvePeriod"
            v-model:scope="powerCurveScope"
            :period-options="periodOptions"
            :scope-options="workoutScopeOptions"
            :sport="scopeToSport(powerCurveScope)"
            :tags="scopeToTags(powerCurveScope)"
            :settings="chartSettings.powerCurve"
            @settings="
              openChartSettings('powerCurve', t('power_curve_title'), {
                unit: 'W',
                max: 1500,
                step: 50,
                showOverlays: false,
                showFreshnessBandsOption: true
              })
            "
          />
        </div>

        <!-- Training Intensity Distribution (hidden by default) -->
        <div v-if="sectionSettings.distribution?.visible" class="space-y-4">
          <PerformanceIntensityDistributionCard
            v-model:period="distributionPeriod"
            v-model:scope="distributionScope"
            :period-options="distributionPeriodOptions"
            :scope-options="workoutScopeOptions"
            :sport="scopeToSport(distributionScope)"
            :tags="scopeToTags(distributionScope)"
            :settings="chartSettings.distribution"
            @settings="
              openChartSettings('distribution', t('intensity_dist_title'), {
                unit: 'h',
                max: 50,
                step: 1,
                showOverlays: false
              })
            "
          />
        </div>

        <ChartSettingsModal
          v-if="activeMetricSettings"
          :metric-key="activeMetricSettings.key"
          :title="activeMetricSettings.title"
          :group-key="'performanceCharts'"
          :unit="activeMetricSettings.unit"
          :max="activeMetricSettings.max"
          :step="activeMetricSettings.step"
          :show-overlays="activeMetricSettings.showOverlays"
          :show-freshness-bands-option="activeMetricSettings.showFreshnessBandsOption"
          :show-estimated-ftp-option="activeMetricSettings.showEstimatedFtpOption"
          :show-wellness-events-option="activeMetricSettings.showWellnessEventsOption"
          :default-type="activeMetricSettings.defaultType"
          :open="!!activeMetricSettings"
          @update:open="activeMetricSettings = null"
        />
      </div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import ActivityHighlights from '~/components/ActivityHighlights.vue'
  import ChartSettingsModal from '~/components/charts/ChartSettingsModal.vue'
  import PerformanceSettingsModal from '~/components/performance/PerformanceSettingsModal.vue'
  import PerformancePmcCard from '~/components/performance/PerformancePmcCard.vue'
  import PerformancePowerCurveCard from '~/components/performance/PerformancePowerCurveCard.vue'
  import PerformanceFtpEvolutionCard from '~/components/performance/PerformanceFtpEvolutionCard.vue'
  import PerformanceIntensityDistributionCard from '~/components/performance/PerformanceIntensityDistributionCard.vue'
  import PerformanceBestsSummary from '~/components/performance/PerformanceBestsSummary.vue'
  import RowingZonesCard from '~/components/performance/RowingZonesCard.vue'

  const { t } = useTranslate('performance')
  const { t: tc } = useTranslate('common')

  const userStore = useUserStore()
  const integrationStore = useIntegrationStore()
  const isGarminConnected = computed(() => {
    return (
      integrationStore.integrationStatus?.integrations?.some((i: any) => i.provider === 'garmin') ??
      false
    )
  })

  const activeMetricSettings = ref<{
    key: string
    title: string
    unit?: string
    max?: number
    step?: number
    showOverlays?: boolean
    showFreshnessBandsOption?: boolean
    showEstimatedFtpOption?: boolean
    showWellnessEventsOption?: boolean
    defaultType?: 'line' | 'bar'
  } | null>(null)

  const defaultChartSettings: any = {
    pmc: {
      smooth: true,
      yScale: 'dynamic',
      yMin: 0,
      showWellnessEvents: true,
      showDailyCheckins: true
    },
    powerCurve: { smooth: true, showFreshnessBands: true, yScale: 'dynamic', yMin: 0 },
    ftp: {
      type: 'line',
      smooth: false,
      showPoints: true,
      showEstimatedFtp: true,
      yScale: 'dynamic',
      yMin: 0
    },
    distribution: { type: 'bar', yScale: 'dynamic', yMin: 0 }
  }

  const chartSettings = computed(() => {
    const userSettings = userStore.user?.dashboardSettings?.performanceCharts || {}
    const merged: any = {}
    for (const key in defaultChartSettings) {
      merged[key] = {
        ...defaultChartSettings[key],
        ...(userSettings[key] || {})
      }
    }
    return merged
  })

  // Keep in sync with PerformanceSettingsModal.vue
  const defaultSectionSettings = {
    records: { visible: true },
    ftp: { visible: true },
    highlights: { visible: true },
    pmc: { visible: false },
    powerCurve: { visible: false },
    distribution: { visible: false }
  }

  const sectionSettings = computed(() => {
    const userSections = userStore.user?.dashboardSettings?.performanceSections || {}
    const merged: any = {}
    for (const key in defaultSectionSettings) {
      merged[key] = {
        ...defaultSectionSettings[key as keyof typeof defaultSectionSettings],
        ...(userSections[key] || {})
      }
    }
    return merged
  })

  function openChartSettings(key: string, title: string, options: any = {}) {
    activeMetricSettings.value = { key, title, ...options }
  }

  definePageMeta({
    middleware: 'auth',
    layout: 'default'
  })

  useHead({
    title: 'Performance',
    meta: [
      {
        name: 'description',
        content:
          'Rowing-first progress: personal bests, split and watts trends, and training volume.'
      },
      { property: 'og:title', content: 'Performance | Coach Row' },
      {
        property: 'og:description',
        content:
          'Rowing-first progress: personal bests, split and watts trends, and training volume.'
      }
    ]
  })

  const highlightsPeriod = ref<number | string>(30)
  const highlightsScope = ref<string>('all')
  const powerCurvePeriod = ref<number | string>(90)
  const powerCurveScope = ref<string>('all')
  const scopeToSport = (scope: string) =>
    scope === 'all' || scope.startsWith('tag:') ? 'all' : scope
  const scopeToTags = (scope: string) => (scope.startsWith('tag:') ? [scope.slice(4)] : [])

  // These requests are independent; start them together instead of creating a waterfall.
  const [sportsResult, workoutTagsResult, profileResult] = await Promise.all([
    useAsyncData<string[]>('workouts-sports', () => ($fetch as any)('/api/workouts/sports')),
    useAsyncData<Array<{ value: string; count: number }>>('workouts-tags', () =>
      ($fetch as any)('/api/workouts/tags')
    ),
    // Only personalBests is used; the endpoint also returns AI scores we no longer show.
    useAsyncData<{ personalBests?: any[] }>('athlete-profile', () =>
      ($fetch as any)('/api/scores/athlete-profile')
    )
  ])

  const { data: sportsData } = sportsResult as any
  const { data: workoutTagsData } = workoutTagsResult as any
  const { data: profileData } = profileResult as any
  const sportOptions = computed(() => {
    const options = [{ label: t.value('highlights_all_sports'), value: 'all' }]
    if (sportsData.value) {
      sportsData.value.forEach((sport: string) => {
        options.push({ label: sport, value: sport })
      })
    }
    return options
  })

  const availableWorkoutTags = computed(() =>
    (workoutTagsData.value || []).map((tag: any) => ({
      label: `${tag.value} (${tag.count})`,
      value: tag.value
    }))
  )

  const workoutScopeOptions = computed(() => {
    const groups: Array<Array<{ label: string; value?: string; type?: 'label' }>> = [
      [
        { label: 'Sports', type: 'label' },
        ...sportOptions.value.map((option) => ({ label: option.label, value: option.value }))
      ]
    ]

    if (availableWorkoutTags.value.length > 0) {
      groups.push([
        { label: 'Tags', type: 'label' },
        ...availableWorkoutTags.value.map((tag: any) => ({
          label: tag.label,
          value: `tag:${tag.value}`
        }))
      ])
    }

    return groups
  })

  const periodOptions = computed(() => [
    { label: t.value('period_7_days'), value: 7 },
    { label: t.value('period_14_days'), value: 14 },
    { label: t.value('period_30_days'), value: 30 },
    { label: t.value('period_90_days'), value: 90 },
    { label: t.value('period_ytd'), value: 'YTD' },
    { label: t.value('period_all_time'), value: 3650 }
  ])

  const pmcPeriod = ref<number | string>(90)
  const pmcPeriodOptions = computed(() => [
    { label: t.value('period_30_days'), value: 30 },
    { label: t.value('period_60_days'), value: 60 },
    { label: t.value('period_90_days'), value: 90 },
    { label: t.value('period_180_days'), value: 180 },
    { label: t.value('period_ytd'), value: 'YTD' },
    { label: t.value('period_all_time'), value: 3650 }
  ])

  const ftpPeriod = ref<number | string>(12)
  const ftpScope = ref<string>('all')
  const ftpPeriodOptions = computed(() => [
    { label: t.value('period_3_months'), value: 3 },
    { label: t.value('period_6_months'), value: 6 },
    { label: t.value('period_12_months'), value: 12 },
    { label: t.value('period_24_months'), value: 24 },
    { label: t.value('period_ytd'), value: 'YTD' },
    { label: t.value('period_all_time'), value: 3650 }
  ])

  const distributionPeriod = ref<number | string>(12)
  const distributionScope = ref<string>('all')
  const distributionPeriodOptions = computed(() => [
    { label: t.value('period_4_weeks'), value: 4 },
    { label: t.value('period_8_weeks'), value: 8 },
    { label: t.value('period_12_weeks'), value: 12 },
    { label: t.value('period_24_weeks'), value: 24 },
    { label: t.value('period_ytd'), value: 'YTD' },
    { label: t.value('period_all_time'), value: 3650 }
  ])

  const hasPersonalBests = computed(() => (profileData.value?.personalBests?.length || 0) > 0)

  const isPerformanceSettingsModalOpen = ref(false)
</script>
