<script setup lang="ts">
  import { ref, watch } from 'vue'
  import { CHAT_MODELS, findChatModel } from '~~/shared/chat-models'

  const open = defineModel<boolean>('open', { default: false })
  const current = ref<string | null>(null)
  const saving = ref(false)
  const toast = useToast()

  const options = [
    { id: null, label: 'Default', note: 'Use the AI Coach settings level' },
    ...CHAT_MODELS
  ]

  async function loadCurrent() {
    const res = (await ($fetch as any)('/api/chat/model').catch(() => null)) as {
      model: string | null
    } | null
    current.value = res?.model ?? null
  }

  async function choose(id: string | null) {
    saving.value = true
    try {
      await ($fetch as any)('/api/chat/model', { method: 'POST', body: { model: id } })
      current.value = id
      open.value = false
      const label = options.find((o) => o.id === id)?.label
      toast.add({ title: `Chat model: ${label}`, color: 'success' })
    } catch (error: any) {
      toast.add({ title: 'Could not change model', description: error?.message, color: 'error' })
    } finally {
      saving.value = false
    }
  }

  /** `/model <query>`: pick by id or (partial) name; `default` resets. */
  async function select(query: string) {
    if (query.trim().toLowerCase() === 'default') return choose(null)
    const match = findChatModel(query)
    if (match) return choose(match.id)
    toast.add({ title: `Unknown model "${query}"`, color: 'error' })
    open.value = true
  }

  watch(open, (isOpen) => {
    if (isOpen) void loadCurrent()
  })

  defineExpose({ select })
</script>

<template>
  <UModal v-model:open="open" title="Select model" description="Used for replies in chat.">
    <template #body>
      <div class="space-y-1">
        <button
          v-for="option in options"
          :key="option.id ?? 'default'"
          type="button"
          class="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-left hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-gray-800"
          :disabled="saving"
          @click="choose(option.id)"
        >
          <UIcon
            name="i-heroicons-check"
            class="h-4 w-4 shrink-0 text-primary-500"
            :class="option.id === current ? '' : 'invisible'"
          />
          <span class="flex-1">
            <span class="block text-sm font-medium">{{ option.label }}</span>
            <span v-if="option.note" class="block text-xs text-gray-500">{{ option.note }}</span>
          </span>
          <span v-if="option.id" class="text-xs text-gray-400">{{ option.id }}</span>
        </button>
      </div>
    </template>
  </UModal>
</template>
