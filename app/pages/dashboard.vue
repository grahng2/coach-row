<template>
  <UDashboardPanel id="dashboard">
    <template #header>
      <UDashboardNavbar :title="t('dashboard_title')">
        <template #leading>
          <UDashboardSidebarCollapse />
        </template>
        <template #right>
          <LayoutPageNavbarActions :overflow-items="dashboardOverflowItems">
            <ClientOnly>
              <DashboardTriggerMonitorButton />
              <NotificationDropdown />
            </ClientOnly>
            <DashboardReleaseNotification />
            <UButton
              to="/workouts/upload"
              icon="i-heroicons-cloud-arrow-up"
              color="neutral"
              variant="outline"
              size="sm"
              class="font-bold"
              :aria-label="t('header_upload')"
            >
              <span class="hidden md:inline">{{ t('header_upload') }}</span>
            </UButton>
            <UButton
              to="/chat"
              icon="i-heroicons-chat-bubble-left-right"
              color="primary"
              variant="solid"
              size="sm"
              class="font-bold"
            >
              <span class="hidden md:inline">{{ t('header_new_chat') }}</span>
              <span class="md:hidden">{{ t('header_chat') }}</span>
            </UButton>

            <template #mobile>
              <LayoutNavbarIconButton
                to="/chat"
                icon="i-heroicons-chat-bubble-left-right"
                :label="t('header_new_chat')"
                color="primary"
                variant="solid"
              />
            </template>
          </LayoutPageNavbarActions>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="quick-capture-inset">
        <ClientOnly>
          <!-- Loading State -->
          <div
            v-if="isLoading || onboardingStatusLoading"
            class="flex justify-center items-center py-24 min-h-[60vh]"
          >
            <UIcon name="i-heroicons-arrow-path" class="w-10 h-10 animate-spin text-primary-500" />
          </div>

          <!-- Onboarding View (New User) -->
          <div
            v-else-if="showFullSetupHub && onboardingStatus"
            class="p-4 sm:p-6 max-w-6xl mx-auto"
          >
            <DashboardOnboardingView
              :status="onboardingStatus"
              @sync="handleSync"
              @connect-later="handleConnectLater"
            />
          </div>

          <!-- Dashboard Grid -->
          <template v-else>
            <div class="p-0 sm:p-6 !pt-0 space-y-4 sm:space-y-8">
              <DashboardSetupProgressCard
                v-if="showCompactSetupCard && onboardingStatus"
                :status="onboardingStatus"
                @sync="handleSync"
                @complete="handleCompleteSetup"
                @dismiss="handleCompleteSetup"
              />

              <!-- Garmin Attribution -->
              <div v-if="isGarminConnected" class="flex justify-end px-4 sm:px-0">
                <div class="flex items-center gap-1.5">
                  <span
                    class="text-[10px] font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest"
                    >{{ t('attribution_garmin') }}</span
                  >
                  <img
                    src="/images/logos/Garmin-Tag-black-high-res.png"
                    class="h-5 w-auto dark:hidden"
                    alt="Garmin"
                  />
                  <img
                    src="/images/logos/Garmin-Tag-white-high-res.png"
                    class="h-5 w-auto hidden dark:block"
                    alt="Garmin"
                  />
                </div>
              </div>

              <div v-if="userStore.isTrialActive" class="px-4 sm:px-0">
                <div
                  class="relative overflow-hidden rounded-xl p-4 sm:p-6 shadow-lg group"
                  :class="isTrialEndingSoon ? 'bg-amber-600' : 'bg-primary-600'"
                >
                  <!-- Decorative Icon -->
                  <div
                    class="absolute -right-4 -bottom-4 opacity-10 transform -rotate-12 group-hover:scale-110 transition-transform duration-700"
                  >
                    <UIcon name="i-heroicons-sparkles" class="w-32 h-32 text-white" />
                  </div>

                  <div
                    class="relative flex flex-col md:flex-row md:items-center justify-between gap-4"
                  >
                    <div class="flex items-start gap-4">
                      <div class="p-3 bg-white/20 rounded-xl backdrop-blur-sm shrink-0">
                        <UIcon name="i-heroicons-bolt-solid" class="w-6 h-6 text-white" />
                      </div>
                      <div>
                        <div class="flex flex-wrap items-center gap-2">
                          <h3 class="text-white font-black tracking-tight text-lg">
                            {{ trialAccessTitle }}
                          </h3>
                          <UBadge
                            color="neutral"
                            variant="subtle"
                            size="xs"
                            class="bg-white/12 text-white ring-white/20"
                          >
                            {{ t('trial_badge') }}
                          </UBadge>
                        </div>
                        <p class="text-white/80 text-sm font-medium leading-relaxed max-w-xl">
                          {{
                            isTrialEndingSoon
                              ? t('trial_ending_soon_desc', {
                                  date: trialEndsAtLabel
                                })
                              : t('trial_unlock_improvement')
                          }}
                        </p>
                      </div>
                    </div>
                    <div
                      class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 shrink-0"
                    >
                      <UButton
                        to="/settings/ai"
                        color="neutral"
                        variant="subtle"
                        size="sm"
                        class="justify-center bg-white/10 hover:bg-white/20 text-white font-bold border-none"
                      >
                        {{ t('trial_view_usage') }}
                      </UButton>
                      <UButton
                        to="/settings/billing"
                        color="neutral"
                        variant="solid"
                        size="sm"
                        class="justify-center bg-white text-primary-600 hover:bg-gray-100 font-bold border-none"
                      >
                        {{ t('trial_keep_access') }}
                      </UButton>
                    </div>
                  </div>
                </div>
              </div>

              <DashboardSystemMessageCard />

              <DashboardMissingDataBanner
                v-if="missingFields.length > 0"
                :missing-fields="missingFields"
              />

              <div
                class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-8 items-start"
              >
                <DashboardTrainingRecommendationCard
                  @open-details="openRecommendationModal"
                  @open-checkin="openCheckinModal"
                />

                <DashboardRecentActivityCard />

                <DashboardMonthlyComparisonCard v-if="canUseDashboardActions" />

                <!-- Upcoming Workouts Card -->
                <UCard
                  :ui="{
                    root: 'rounded-none sm:rounded-lg shadow-none sm:shadow',
                    body: 'p-4 sm:p-6'
                  }"
                  class="flex flex-col"
                >
                  <template #header>
                    <div class="flex items-center justify-between">
                      <h3
                        class="text-xs font-bold text-gray-500 dark:text-gray-400 uppercase tracking-widest flex items-center gap-2"
                      >
                        <UIcon name="i-heroicons-calendar-days" class="w-4 h-4" />
                        {{ t('upcoming_workouts_header') }}
                      </h3>
                      <UButton
                        to="/plan"
                        variant="ghost"
                        color="neutral"
                        size="xs"
                        icon="i-heroicons-arrow-right"
                        trailing
                      />
                    </div>
                  </template>

                  <div class="flex-1 space-y-4">
                    <div v-if="loadingUpcoming" class="space-y-3">
                      <div v-for="i in 3" :key="i" class="flex items-center gap-3">
                        <USkeleton class="w-10 h-10 rounded-lg" />
                        <div class="flex-1 space-y-2">
                          <USkeleton class="h-3 w-3/4" />
                          <USkeleton class="h-2 w-1/2" />
                        </div>
                      </div>
                    </div>

                    <div v-else-if="upcomingWorkoutsError" class="text-center py-8">
                      <UIcon
                        name="i-heroicons-exclamation-triangle"
                        class="w-8 h-8 text-amber-500 mx-auto mb-2"
                      />
                      <p class="text-sm text-gray-500 dark:text-gray-400 mb-3">
                        {{ upcomingWorkoutsError }}
                      </p>
                      <UButton
                        variant="soft"
                        color="neutral"
                        size="xs"
                        icon="i-heroicons-arrow-path"
                        @click="
                          () => {
                            void fetchUpcomingWorkouts()
                          }
                        "
                      >
                        {{ t('upcoming_workouts_retry') }}
                      </UButton>
                    </div>

                    <div v-else-if="upcomingWorkouts.length === 0" class="text-center py-8">
                      <UIcon
                        name="i-heroicons-calendar"
                        class="w-8 h-8 text-gray-300 dark:text-gray-600 mx-auto mb-2"
                      />
                      <p class="text-sm text-gray-500">{{ t('upcoming_workouts_empty') }}</p>
                      <UButton to="/plans" variant="link" color="primary" size="xs" class="mt-2">{{
                        t('upcoming_workouts_view_plans')
                      }}</UButton>
                    </div>

                    <div v-else class="divide-y divide-gray-100 dark:divide-gray-800 -mx-4 px-4">
                      <div
                        v-for="workout in upcomingWorkouts"
                        :key="workout.id"
                        class="py-3 flex items-center gap-3 hover:bg-gray-50 dark:hover:bg-gray-800/50 cursor-pointer -mx-4 px-4 rounded-lg transition-colors group relative"
                        @click="
                          () => {
                            void handleUpcomingWorkoutClick(workout.id)
                          }
                        "
                      >
                        <!-- Date Box (Standardized) -->
                        <div
                          class="flex flex-col items-center justify-center w-10 h-10 rounded-lg bg-gray-50 dark:bg-gray-900 border border-gray-100 dark:border-gray-700 text-gray-600 dark:text-gray-400 shrink-0 shadow-sm"
                        >
                          <span class="text-[10px] font-bold uppercase leading-none">{{
                            formatDayShort(workout.date)
                          }}</span>
                          <span class="text-sm font-bold">{{ formatDateDay(workout.date) }}</span>
                        </div>

                        <!-- Workout Icon -->
                        <UTooltip :text="workout.type" class="shrink-0">
                          <div class="flex items-center justify-center w-8 h-8">
                            <UIcon
                              :name="getWorkoutIcon(workout.type)"
                              class="w-5 h-5"
                              :class="getWorkoutColorClass(workout.type)"
                            />
                          </div>
                        </UTooltip>

                        <!-- Workout Details -->
                        <div class="flex-1 min-w-0">
                          <div class="flex items-center gap-2">
                            <div class="text-sm font-bold text-gray-900 dark:text-white truncate">
                              {{ workout.title }}
                            </div>
                            <UTooltip
                              v-if="workout.planName"
                              :text="
                                t('upcoming_workouts_plan_part_of', { name: workout.planName })
                              "
                            >
                              <UIcon
                                name="i-heroicons-trophy"
                                class="w-3.5 h-3.5 text-primary shrink-0"
                              />
                            </UTooltip>
                          </div>
                          <div
                            class="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-3 mt-0.5"
                          >
                            <span v-if="workout.type">{{ workout.type }}</span>
                            <div v-if="workout.durationSec" class="flex items-center gap-1">
                              <UIcon
                                name="i-tabler-clock"
                                class="w-3 h-3 opacity-80"
                                :class="getWorkoutColorClass(workout.type)"
                              />
                              <span class="font-medium"
                                >{{ Math.round(workout.durationSec / 60) }}m</span
                              >
                            </div>
                          </div>
                        </div>
                        <UIcon
                          name="i-heroicons-chevron-right"
                          class="w-4 h-4 text-gray-300 group-hover:text-primary transition-colors"
                        />
                      </div>
                    </div>
                  </div>
                </UCard>

                <DashboardAthleteProfileCard @open-wellness="openWellnessModal" />
              </div>

              <!-- App Info Footer -->
              <div class="flex justify-center pt-8 pb-12 sm:pb-4">
                <UButton
                  to="/settings/changelog"
                  variant="link"
                  color="neutral"
                  size="xs"
                  :padded="false"
                  class="text-gray-400 dark:text-gray-500 font-normal hover:text-gray-600 dark:hover:text-gray-400 transition-colors"
                >
                  {{ buildVersionDisplay }}
                </UButton>
              </div>
            </div>
          </template>
        </ClientOnly>
      </div>
    </template>
  </UDashboardPanel>

  <!-- Wellness Modal -->
  <WellnessModal v-model:open="showWellnessModal" :date="wellnessModalDate" />

  <!-- Recommendation Modal -->
  <DashboardRecommendationDetailModal
    v-model:open="showRecommendationModal"
    :recommendation="recommendationStore.todayRecommendation"
  />

  <!-- Daily Check-in Modal -->
  <DashboardDailyCheckinModal v-model:open="showCheckinModal" />

  <!-- Share Coach Row Modal -->
  <DashboardShareCoachWattsModal v-model:open="showShareCoachWattsModal" />

  <DashboardTrialEndedModal />
</template>

<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'
  import { getWorkoutIcon, getWorkoutColorClass } from '~/utils/activity-types'
  import { showDashboardProgressToast } from '~/utils/dashboard-progress-toast'
  import DashboardTrialEndedModal from '~/components/dashboard/TrialEndedModal.vue'

  const { t } = useTranslate('dashboard')
  const { trackWidgetClick } = useAnalytics()

  const { formatDate, formatDateUTC, getUserLocalDate } = useFormat()

  definePageMeta({
    middleware: 'auth'
  })

  useHead({
    title: 'Dashboard',
    meta: [
      {
        name: 'description',
        content:
          "Your daily athlete dashboard. Monitor your recovery, check today's training recommendation, and review your performance trends."
      }
    ]
  })

  const config = useRuntimeConfig()
  const route = useRoute()
  const buildVersionDisplay = computed(
    () =>
      (config.public.buildVersion as string) ||
      `v${config.public.version}+${config.public.buildDate}.${config.public.commitHash}.${config.public.buildCodename}`
  )
  const toast = useToast()

  const integrationStore = useIntegrationStore()
  const {
    status: onboardingStatus,
    isLoading: onboardingStatusLoading,
    activationComplete,
    showFullSetupHub,
    showCompactSetupCard,
    refresh: refreshOnboardingStatus,
    deferConnection,
    completeActivation
  } = useOnboardingStatus()
  const userStore = useUserStore()
  const { missingFields } = storeToRefs(userStore)

  const isGarminConnected = computed(() => {
    return (
      integrationStore.integrationStatus?.integrations?.some((i: any) => i.provider === 'garmin') ??
      false
    )
  })

  const recommendationStore = useRecommendationStore()

  const activityStore = useActivityStore()
  const checkinStore = useCheckinStore()
  const trialAccessTitle = computed(() => {
    const daysRemaining = userStore.trialDaysRemaining || 0
    return typeof t.value === 'function'
      ? t.value('trial_access_remaining', { count: daysRemaining })
      : String(daysRemaining)
  })
  const isTrialEndingSoon = computed(() => {
    const daysRemaining = userStore.trialDaysRemaining || 0
    return daysRemaining > 0 && daysRemaining <= 2
  })
  const trialEndsAtLabel = computed(() => {
    if (!userStore.user?.trialEndsAt) return ''
    return formatDate(userStore.user.trialEndsAt)
  })

  // Background Task Monitoring
  const { refresh: refreshRuns } = useUserRuns()
  const { onTaskCompleted, onTaskFailed } = useUserRunsState()

  async function handleSync() {
    await integrationStore.syncAllData()
    refreshRuns()
  }

  // syncingData and the ingest-all failure toast are owned by the integrations store.
  async function handleIngestTaskComplete() {
    await integrationStore.fetchStatus()
    await refreshOnboardingStatus()
    await Promise.all([
      userStore.fetchProfile(),
      recommendationStore.fetchTodayRecommendation(),
      activityStore.fetchRecentActivity(),
      fetchUpcomingWorkouts(),
      checkinStore.fetchToday()
    ])
  }

  async function handleIngestAllComplete(run: {
    output?: { success?: boolean; failedCount?: number; results?: any[] }
  }) {
    await handleIngestTaskComplete()

    // Require an explicit success flag — missing output must not look like a full sync.
    const failedCount = Number(run.output?.failedCount || 0)
    const fullySuccessful = run.output?.success === true && failedCount === 0

    showDashboardProgressToast(
      toast,
      {
        title: fullySuccessful ? t.value('sync_toast_title') : t.value('sync_toast_partial_title'),
        description: fullySuccessful
          ? t.value('sync_toast_description')
          : t.value('sync_toast_partial_description', {
              count: failedCount > 0 ? failedCount : 1
            }),
        color: fullySuccessful ? 'success' : 'warning',
        icon: fullySuccessful ? 'i-heroicons-check-circle' : 'i-heroicons-exclamation-triangle',
        duration: 2500
      },
      'dashboard.sync.complete'
    )
  }

  async function handleIngestTaskFailed(run: { error?: { message?: string } }) {
    await integrationStore.fetchStatus()
    await refreshOnboardingStatus()
    toast.add({
      title: t.value('sync_toast_failed_title') || 'Sync Failed',
      description:
        run.error?.message || t.value('sync_toast_failed_description') || 'Data sync failed',
      color: 'error',
      icon: 'i-heroicons-exclamation-circle'
    })
  }

  // Listen for sync completion
  onTaskCompleted('ingest-all', handleIngestAllComplete)
  onTaskCompleted('ingest-intervals', handleIngestTaskComplete)
  onTaskCompleted('ingest-strava', handleIngestTaskComplete)

  onTaskFailed('ingest-all', () => refreshOnboardingStatus())
  onTaskFailed('ingest-intervals', handleIngestTaskFailed)
  onTaskFailed('ingest-strava', handleIngestTaskFailed)

  const upcomingWorkouts = ref<any[]>([])
  const upcomingWorkoutsError = ref<string | null>(null)
  const loadingUpcoming = ref(false)
  const isLoading = ref(true)
  const canUseDashboardActions = computed(
    () =>
      activationComplete.value ||
      onboardingStatus.value?.hasIntegration ||
      onboardingStatus.value?.hasUsableData ||
      false
  )
  const hasLoadedDashboardWidgets = ref(false)

  async function loadDashboardWidgets() {
    if (!canUseDashboardActions.value || hasLoadedDashboardWidgets.value) {
      return
    }

    hasLoadedDashboardWidgets.value = true
    // Onboarding status is already fresh here: canUseDashboardActions is derived from it.
    await Promise.all([
      userStore.fetchProfile(),
      recommendationStore.fetchTodayRecommendation(),
      activityStore.fetchRecentActivity(),
      fetchUpcomingWorkouts(),
      checkinStore.fetchToday()
    ])
  }

  async function fetchUpcomingWorkouts() {
    loadingUpcoming.value = true
    upcomingWorkoutsError.value = null
    try {
      const { workouts } = (await ($fetch as any)('/api/workouts/planned/upcoming')) as {
        workouts: any[]
      }
      if (workouts) {
        upcomingWorkouts.value = workouts
      }
    } catch (error: any) {
      console.error('Failed to fetch upcoming workouts:', error)
      upcomingWorkoutsError.value =
        error?.statusMessage || error?.message || t.value('upcoming_workouts_error')
    } finally {
      loadingUpcoming.value = false
    }
  }

  function formatDayShort(d: string) {
    return formatDateUTC(d, 'EEE')
  }

  function formatDateDay(d: string) {
    return formatDateUTC(d, 'd')
  }

  function handleUpcomingWorkoutClick(workoutId: string) {
    trackWidgetClick('upcoming_workouts', 'open_workout')
    return navigateTo(`/workouts/planned/${workoutId}`)
  }

  async function handleConnectLater() {
    await deferConnection()
  }

  async function handleCompleteSetup() {
    await completeActivation('dashboard_insight')
    await Promise.all([
      recommendationStore.fetchTodayRecommendation(),
      activityStore.fetchRecentActivity(),
      fetchUpcomingWorkouts(),
      checkinStore.fetchToday()
    ])
  }

  // Initial data fetch
  onMounted(async () => {
    try {
      await Promise.all([
        integrationStore.fetchStatus(),
        userStore.fetchProfile(),
        refreshOnboardingStatus()
      ])
      await loadDashboardWidgets()
    } finally {
      isLoading.value = false
    }
  })

  watch(canUseDashboardActions, async (enabled) => {
    if (enabled) {
      await loadDashboardWidgets()
    }
  })

  watch(
    () => onboardingStatus.value?.hasFirstInsight,
    async (ready) => {
      if (ready && onboardingStatus.value?.hasUsableData && !activationComplete.value) {
        await refreshOnboardingStatus()
      }
    }
  )

  // Recommendation state
  const showRecommendationModal = ref(false)

  // Wellness modal state
  const showWellnessModal = ref(false)
  const wellnessModalDate = ref<Date | null>(null)

  function openRecommendationModal() {
    trackWidgetClick('training_recommendation', 'open_details')
    showRecommendationModal.value = true
  }

  // Wellness modal handlers
  function openWellnessModal() {
    trackWidgetClick('athlete_profile', 'open_wellness')
    // Use today's date or the latest wellness date
    const latestDate = userStore.profile?.latestWellnessDate
      ? new Date(userStore.profile.latestWellnessDate)
      : getUserLocalDate()

    const today = getUserLocalDate()
    wellnessModalDate.value = latestDate > today ? today : latestDate
    showWellnessModal.value = true
  }

  // Daily Check-in Modal
  const showCheckinModal = ref(false)
  function openCheckinModal() {
    trackWidgetClick('training_recommendation', 'open_checkin')
    showCheckinModal.value = true
  }

  watch(
    () => route.query.focus,
    async (focus) => {
      if (focus !== 'checkin' && focus !== 'wellness') return

      if (focus === 'checkin') {
        openCheckinModal()
      } else {
        openWellnessModal()
      }

      const nextQuery = { ...route.query }
      delete nextQuery.focus
      await navigateTo({ path: route.path, query: nextQuery }, { replace: true })
    },
    { immediate: true }
  )

  // Share Coach Row modal
  const showShareCoachWattsModal = ref(false)
  const { openReleaseModal } = useReleaseNotes()
  const { toggle: toggleTriggerMonitor } = useTriggerMonitor()

  const dashboardOverflowItems = computed(() => {
    const items: Array<{
      label: string
      icon?: string
      to?: string
      onSelect?: () => void
    }> = [
      {
        label: t.value('share_footer_button'),
        icon: 'i-lucide-heart',
        onSelect: () => {
          showShareCoachWattsModal.value = true
        }
      },
      {
        label: t.value('navbar_tasks'),
        icon: 'i-heroicons-cpu-chip',
        onSelect: () => {
          toggleTriggerMonitor()
        }
      },
      {
        label: t.value('navbar_notifications'),
        icon: 'i-heroicons-bell',
        to: '/notifications'
      },
      {
        label: t.value('navbar_whats_new'),
        icon: 'i-heroicons-gift',
        onSelect: () => {
          void openReleaseModal()
        }
      },
      {
        label: t.value('header_upload'),
        icon: 'i-heroicons-cloud-arrow-up',
        to: '/workouts/upload'
      }
    ]

    return [items]
  })

  useHead({
    title: 'Dashboard',
    meta: [
      {
        name: 'description',
        content:
          'Your training overview, recovery status, and personalized AI coaching recommendations.'
      },
      { property: 'og:title', content: 'Dashboard | Coach Row' },
      {
        property: 'og:description',
        content:
          'Your training overview, recovery status, and personalized AI coaching recommendations.'
      }
    ]
  })
</script>
