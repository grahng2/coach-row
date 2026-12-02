<template>
  <UDashboardPanel id="performance-tests">
    <template #header>
      <UDashboardNavbar title="Test Results">
        <template #leading>
          <UButton icon="i-heroicons-arrow-left" color="neutral" variant="ghost" to="/performance">
            Back to Performance
          </UButton>
        </template>
      </UDashboardNavbar>
    </template>

    <template #body>
      <div class="p-4 sm:p-6 space-y-6 pb-24 max-w-4xl">
        <UCard>
          <template #header>
            <h2 class="font-semibold">Add a test</h2>
            <p class="text-sm text-muted">
              Your newest 2k also becomes the 2k reference for your rowing training zones.
            </p>
          </template>

          <UForm :state="form" class="grid grid-cols-1 sm:grid-cols-2 gap-4" @submit="save">
            <UFormField label="Test" name="type" required>
              <USelect v-model="form.type" :items="testItems" class="w-full" />
            </UFormField>
            <UFormField label="Date" name="date" required>
              <UInput v-model="form.date" type="date" :max="today" class="w-full" />
            </UFormField>
            <UFormField
              :label="isTimed ? 'Distance (m)' : 'Time'"
              :help="isTimed ? 'e.g. 7850' : 'e.g. 7:00.0 or 21:30'"
              name="result"
              required
            >
              <UInput
                v-model="form.result"
                :placeholder="isTimed ? '7850' : '7:00.0'"
                inputmode="decimal"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Avg stroke rate (spm)" name="strokeRate">
              <UInput
                v-model.number="form.strokeRate"
                type="number"
                min="10"
                max="60"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Notes" name="notes" class="sm:col-span-2">
              <UInput v-model="form.notes" placeholder="Erg, drag factor 120…" class="w-full" />
            </UFormField>
            <div class="sm:col-span-2 flex items-center justify-between gap-3">
              <span class="text-sm text-muted">
                <template v-if="preview"
                  >Split {{ formatSplit(preview) }} · {{ previewWatts }} W</template
                >
              </span>
              <UButton type="submit" :loading="saving" :disabled="!preview">Save test</UButton>
            </div>
          </UForm>
        </UCard>

        <UCard>
          <template #header>
            <h2 class="font-semibold">History</h2>
          </template>
          <div v-if="pending" class="py-8 text-center text-muted">Loading…</div>
          <p v-else-if="!rows.length" class="py-8 text-center text-muted">No tests recorded yet.</p>
          <div v-else class="overflow-x-auto -mx-4 sm:mx-0">
            <table class="w-full text-sm">
              <thead class="text-left text-xs uppercase text-muted">
                <tr>
                  <th class="px-4 py-2">Date</th>
                  <th class="px-4 py-2">Test</th>
                  <th class="px-4 py-2">Result</th>
                  <th class="px-4 py-2">Split</th>
                  <th class="px-4 py-2">Watts</th>
                  <th class="px-4 py-2">Notes</th>
                  <th class="px-4 py-2"><span class="sr-only">Actions</span></th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :key="row.id" class="border-t border-default">
                  <td class="px-4 py-2 whitespace-nowrap">{{ row.date }}</td>
                  <td class="px-4 py-2 font-medium">
                    {{ row.label }}
                    <UBadge v-if="row.isBest" size="xs" variant="subtle" class="ml-1">PB</UBadge>
                  </td>
                  <td class="px-4 py-2 tabular-nums">{{ row.result }}</td>
                  <td class="px-4 py-2 tabular-nums">{{ formatSplit(row.split, false) }}</td>
                  <td class="px-4 py-2 tabular-nums">{{ row.watts }}</td>
                  <td class="px-4 py-2 text-muted">{{ row.notes }}</td>
                  <td class="px-4 py-2 text-right">
                    <UButton
                      icon="i-heroicons-trash"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      :aria-label="`Delete ${row.label} test from ${row.date}`"
                      @click="() => void remove(row.id)"
                    />
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </UCard>
      </div>
    </template>
  </UDashboardPanel>
</template>

<script setup lang="ts">
  import {
    ROWING_TESTS,
    formatSplit,
    getRowingTest,
    parseDuration,
    rowingTestSplit,
    splitToWatts,
    type RowingTestType
  } from '#shared/rowing'

  definePageMeta({ middleware: 'auth' })
  useHead({ title: 'Test Results' })

  const toast = useToast()
  const today = new Date().toISOString().slice(0, 10)

  const testItems = ROWING_TESTS.map((t) => ({ label: t.label, value: t.type }))
  const form = reactive({
    type: 'ROWING_TEST_2K' as RowingTestType,
    date: today,
    result: '',
    strokeRate: null as number | null,
    notes: ''
  })
  const saving = ref(false)

  const isTimed = computed(() => getRowingTest(form.type)?.kind === 'time')
  const value = computed(() =>
    isTimed.value ? Number(form.result) || null : parseDuration(form.result)
  )
  const preview = computed(() => (value.value ? rowingTestSplit(form.type, value.value) : null))
  const previewWatts = computed(() => Math.round(splitToWatts(preview.value) || 0))

  const { data, pending, refresh } = (await useAsyncData<any>('rowing-tests', () =>
    ($fetch as any)('/api/performance/rowing-tests')
  )) as any

  const rows = computed(() => {
    const tests: any[] = data.value?.tests || []
    // Best = fastest split per test type
    const best = new Map<string, number>()
    for (const t of tests) {
      const split = rowingTestSplit(t.type, t.value) ?? Infinity
      if (split < (best.get(t.type) ?? Infinity)) best.set(t.type, split)
    }
    return tests.map((t) => {
      const test = getRowingTest(t.type)
      const split = rowingTestSplit(t.type, t.value)
      return {
        id: t.id,
        date: String(t.date).slice(0, 10),
        label: test?.label || t.type,
        result: test?.kind === 'time' ? `${Math.round(t.value)} m` : formatSplit(t.value, false),
        split,
        watts: Math.round(splitToWatts(split) || 0),
        notes: t.notes || '',
        isBest: split !== null && split === best.get(t.type)
      }
    })
  })

  async function save() {
    if (!value.value) return
    saving.value = true
    try {
      const res = await $fetch<any, string & {}>('/api/performance/rowing-tests', {
        method: 'POST',
        body: {
          type: form.type,
          value: value.value,
          date: form.date,
          strokeRate: form.strokeRate || null,
          notes: form.notes || null
        }
      })
      toast.add({
        title: 'Test saved',
        description: res.updatedProfiles
          ? 'Your rowing zones were updated from this 2k.'
          : undefined,
        color: 'success'
      })
      form.result = ''
      form.notes = ''
      form.strokeRate = null
      await refresh()
    } catch (error: any) {
      toast.add({
        title: 'Could not save test',
        description: error.data?.message || 'Please check the result and try again.',
        color: 'error'
      })
    } finally {
      saving.value = false
    }
  }

  async function remove(id: string) {
    try {
      await $fetch<any, string & {}>(`/api/performance/rowing-tests/${id}`, { method: 'DELETE' })
      await refresh()
    } catch {
      toast.add({ title: 'Could not delete test', color: 'error' })
    }
  }
</script>
