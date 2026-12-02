<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar :title="p('title', 'Connect Garmin (Personal API key)')">
        <template #leading>
          <UButton
            icon="i-heroicons-arrow-left"
            variant="ghost"
            color="neutral"
            to="/settings/apps"
          >
            {{ back() }}
          </UButton>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="p-6 max-w-2xl mx-auto">
        <UCard>
          <template #header>
            <div class="flex items-center gap-4">
              <img
                src="/images/logos/Garmin_Connect_app_1024x1024.png"
                alt="Garmin Logo"
                class="w-12 h-12 shrink-0 rounded-lg object-cover"
              />
              <div>
                <h2 class="text-xl font-semibold">
                  {{ p('title', 'Connect Garmin (Personal API key)') }}
                </h2>
                <p class="text-sm text-muted">
                  {{ p('subtitle', 'Import your activities, with full FIT file detail.') }}
                </p>
              </div>
            </div>
          </template>

          <div class="space-y-6">
            <div class="bg-muted/50 p-4 rounded-lg">
              <h3 class="font-medium mb-2">Create a personal API key</h3>
              <ol class="text-sm text-muted space-y-2">
                <li>1. Open Garmin Connect on the web and go to Settings → Personal API Token.</li>
                <li>2. Create a key. Garmin shows it only once, so copy it right away.</li>
                <li>3. Paste it below. Coach Row uses it to fetch your activities.</li>
              </ol>
              <UButton
                class="mt-3"
                color="neutral"
                variant="link"
                size="sm"
                to="https://connect.garmin.com/app/settings/personalApiToken"
                target="_blank"
                trailing-icon="i-heroicons-arrow-top-right-on-square"
              >
                Open Garmin Connect settings
              </UButton>
            </div>

            <UForm :schema="schema" :state="state" @submit="connect">
              <UFormField name="apiKey" label="API Key" required>
                <UInput
                  v-model="state.apiKey"
                  type="password"
                  size="lg"
                  autocomplete="off"
                  class="w-full"
                />
              </UFormField>

              <div class="flex justify-end gap-3 mt-6">
                <UButton to="/settings/apps" color="neutral" variant="outline">
                  {{ cancel() }}
                </UButton>
                <UButton type="submit" :loading="connecting">
                  {{ p('button', 'Connect') }}
                </UButton>
              </div>
            </UForm>
          </div>
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
  import { z } from 'zod'

  const toast = useToast()
  const { p, back, cancel, failedTitle } = useConnectI18n('garmin_personal')

  definePageMeta({ middleware: 'auth' })
  useHead({ title: () => p('title', 'Connect Garmin (Personal API key)') })

  const schema = z.object({ apiKey: z.string().trim().min(1, 'Paste your Garmin API key') })
  const state = reactive({ apiKey: '' })
  const connecting = ref(false)

  async function connect() {
    connecting.value = true
    try {
      await $fetch<any, string & {}>('/api/integrations/garmin_personal', {
        method: 'POST',
        body: { apiKey: state.apiKey }
      })
      await $fetch<any, string & {}>('/api/integrations/sync', {
        method: 'POST',
        body: { provider: 'garmin_personal' }
      })
      toast.add({
        title: p('success_title', 'Connected!'),
        description: p('success_desc', 'Garmin is connected and the initial sync has started.'),
        color: 'success'
      })
      await navigateTo('/settings/apps')
    } catch (error: any) {
      toast.add({
        title: failedTitle(),
        description: error.data?.message || p('failed_desc', 'Failed to connect to Garmin'),
        color: 'error'
      })
    } finally {
      connecting.value = false
    }
  }
</script>
