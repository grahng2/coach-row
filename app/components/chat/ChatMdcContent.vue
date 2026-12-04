<script setup lang="ts">
  import { ref } from 'vue'

  defineProps<{
    value: string
    /** Unique per message part. MDC otherwise keys its parse cache on a hash of the FIRST value
     * it sees, so a streaming reply that starts like an earlier one ("Här är…") showed the
     * earlier reply's text. */
    cacheKey?: string
  }>()

  const renderError = ref(false)

  onErrorCaptured((error) => {
    console.warn('[ChatMdcContent] MDC render failed, falling back to plain text:', error)
    renderError.value = true
    return false
  })
</script>

<template>
  <pre
    v-if="renderError"
    class="whitespace-pre-wrap break-words font-sans text-sm leading-7 text-inherit"
    >{{ value }}</pre>
  <MDC v-else :value="value" :cache-key="cacheKey" />
</template>
