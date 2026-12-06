<script setup lang="ts">
  import { useTranslate } from '@tolgee/vue'

  const { t } = useTranslate('common')
  const integrationStore = useIntegrationStore()
  const { formatRelativeTime } = useFormat()

  onMounted(() => {
    if (!integrationStore.integrationStatus) void integrationStore.fetchStatus()
  })

  const tooltip = computed(() => {
    if (integrationStore.syncingData) return t.value('sync_syncing', 'Syncing…')
    const last = integrationStore.lastSyncTime
    return last
      ? `${t.value('sync_now', 'Sync now')} · ${t.value('sync_last_synced', 'Last synced {when}', { when: formatRelativeTime(last) })}`
      : t.value('sync_now', 'Sync now')
  })
</script>

<template>
  <UTooltip :text="tooltip">
    <LayoutNavbarIconButton
      icon="i-heroicons-arrow-path"
      :label="tooltip"
      :loading="integrationStore.syncingData"
      :disabled="integrationStore.syncingData"
      @click="integrationStore.syncAllData()"
    />
  </UTooltip>
</template>
