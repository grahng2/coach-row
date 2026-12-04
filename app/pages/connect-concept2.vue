<template>
  <UDashboardPanel>
    <template #header>
      <UDashboardNavbar :title="p('title', 'Connect Concept2 Logbook')">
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
              <div
                class="w-12 h-12 flex items-center justify-center shrink-0 rounded-lg bg-[#003a70] text-white font-bold"
                aria-hidden="true"
              >
                C2
              </div>
              <div>
                <h2 class="text-xl font-semibold">
                  {{ p('title', 'Connect Concept2 Logbook') }}
                </h2>
                <p class="text-sm text-muted">
                  {{ p('subtitle', 'Import your erg and on-water results, with stroke data.') }}
                </p>
              </div>
            </div>
          </template>

          <div class="space-y-6">
            <div class="bg-muted/50 p-4 rounded-lg">
              <h3 class="font-medium mb-2">Get your Logbook token</h3>
              <ol class="text-sm text-muted space-y-2">
                <li>1. Sign in to the Concept2 Logbook and open Edit Profile → Applications.</li>
                <li>2. Under "Concept2 Logbook API integration", copy your personal token.</li>
                <li>3. Paste it below. Coach Row uses it to fetch your results.</li>
              </ol>
              <UButton
                class="mt-3"
                color="neutral"
                variant="link"
                size="sm"
                to="https://log.concept2.com"
                target="_blank"
                trailing-icon="i-heroicons-arrow-top-right-on-square"
              >
                Open Concept2 Logbook
              </UButton>
            </div>

            <UForm :schema="schema" :state="state" @submit="connect">
              <UFormField name="token" label="Token" required>
                <UInput
                  v-model="state.token"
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
  const { p, back, cancel, failedTitle } = useConnectI18n('concept2')

  definePageMeta({ middleware: 'auth' })
  useHead({ title: () => p('title', 'Connect Concept2 Logbook') })

  const schema = z.object({ token: z.string().trim().min(1, 'Paste your Concept2 token') })
  const state = reactive({ token: '' })
  const connecting = ref(false)

  async function connect() {
    connecting.value = true
    try {
      await $fetch<any, string & {}>('/api/integrations/concept2', {
        method: 'POST',
        body: { token: state.token }
      })
      await $fetch<any, string & {}>('/api/integrations/sync', {
        method: 'POST',
        body: { provider: 'concept2' }
      })
      toast.add({
        title: p('success_title', 'Connected!'),
        description: p('success_desc', 'Concept2 is connected and the initial sync has started.'),
        color: 'success'
      })
      await navigateTo('/settings/apps')
    } catch (error: any) {
      toast.add({
        title: failedTitle(),
        description: error.data?.message || p('failed_desc', 'Failed to connect to Concept2'),
        color: 'error'
      })
    } finally {
      connecting.value = false
    }
  }
</script>
