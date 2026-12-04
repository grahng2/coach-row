<script setup lang="ts">
  import ChatTicketPreview from '~/components/chat/ChatTicketPreview.vue'

  interface Props {
    approvalId: string
    toolCall: {
      toolName: string
      args: any
    }
    result?: unknown
  }

  const props = defineProps<Props>()
  const emit = defineEmits(['approve', 'deny'])

  const submitToolApproval = inject<
    ((approval: { approvalId: string; approved: boolean; result?: string }) => Promise<void>) | null
  >('chatToolApproval', null)

  const submitting = ref(false)
  const showDenyEditor = ref(false)
  const denyReason = ref('')
  const supportToolNames = new Set([
    'ticket_create',
    'report_bug',
    'ticket_update',
    'ticket_comment'
  ])
  const isSupportTicketTool = computed(() => supportToolNames.has(props.toolCall.toolName))
  const resultText = computed(() => {
    if (typeof props.result === 'string') return props.result
    if (props.result == null) return ''
    if (typeof props.result === 'object') {
      try {
        return JSON.stringify(props.result)
      } catch {
        return String(props.result)
      }
    }
    return String(props.result)
  })
  const resultLabel = computed(() => resultText.value.toLowerCase())
  // After approval the card receives the tool's result object; treat it as approved unless it
  // reports an error or an explicit denial (it used to fall through and render raw JSON).
  const resultObject = computed(() =>
    props.result && typeof props.result === 'object' ? (props.result as Record<string, any>) : null
  )
  const resultError = computed(() => {
    const error = resultObject.value?.error
    return typeof error === 'string' ? error : error ? 'The action failed.' : ''
  })
  const isApprovedResult = computed(() =>
    resultObject.value
      ? !resultError.value && resultObject.value.approved !== false
      : resultLabel.value.includes('confirmed') || resultLabel.value.includes('approved')
  )
  const resultDisplay = computed(() => {
    if (isApprovedResult.value) return 'Approved'
    if (resultError.value) return resultError.value
    if (/cancel|denied|declin/.test(resultLabel.value)) return 'Cancelled'
    return resultText.value
  })

  // Human-readable argument rows instead of a raw JSON dump.
  const argRows = computed(() =>
    Object.entries(props.toolCall.args || {})
      .filter(([, value]) => value !== null && value !== undefined && value !== '')
      .map(([key, value]) => {
        // Friendlier units: duration_seconds → "30 min", distance_meters → "7.0 km".
        if (/_seconds$/.test(key) && typeof value === 'number') {
          const minutes = value / 60
          return {
            label: key
              .replace(/_seconds$/, '')
              .replace(/_/g, ' ')
              .replace(/^./, (c) => c.toUpperCase()),
            value: minutes >= 1 ? `${Number(minutes.toFixed(1))} min` : `${value} s`
          }
        }
        if (/_meters$/.test(key) && typeof value === 'number') {
          return {
            label: key
              .replace(/_meters$/, '')
              .replace(/_/g, ' ')
              .replace(/^./, (c) => c.toUpperCase()),
            value: value >= 1000 ? `${(value / 1000).toFixed(1)} km` : `${value} m`
          }
        }
        return {
          label: key.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
          value:
            typeof value === 'object'
              ? JSON.stringify(value).slice(0, 160)
              : String(value).slice(0, 240)
        }
      })
  )

  // Format tool name for display
  const formatToolName = (name: string) => {
    return name
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ')
  }

  // Reset submitting if the parent provides a result (approval was processed)
  watch(
    () => resultText.value,
    (val) => {
      if (val) submitting.value = false
    }
  )

  const submitApproval = async (payload: {
    approvalId: string
    approved: boolean
    result: string
  }) => {
    if (submitToolApproval) {
      await submitToolApproval(payload)
      return
    }

    emit(payload.approved ? 'approve' : 'deny', {
      approvalId: payload.approvalId,
      result: payload.result
    })
  }

  const handleApprove = async () => {
    if (submitting.value || resultText.value) return
    submitting.value = true
    try {
      await submitApproval({
        approvalId: props.approvalId,
        approved: true,
        result: 'User confirmed action.'
      })
    } catch {
      submitting.value = false
    }
  }

  const openDenyEditor = () => {
    showDenyEditor.value = true
  }

  const closeDenyEditor = () => {
    showDenyEditor.value = false
    denyReason.value = ''
  }

  const handleDeny = async () => {
    if (submitting.value || resultText.value) return
    submitting.value = true
    const trimmedReason = denyReason.value.trim()
    const result = isSupportTicketTool.value
      ? trimmedReason
        ? `User cancelled this ticket draft for refinement. Requested changes: ${trimmedReason}`
        : 'User cancelled this ticket draft for now. Ask what should be changed, or confirm if they want to cancel.'
      : trimmedReason
        ? `User cancelled action. Reason: ${trimmedReason}`
        : 'User cancelled action.'

    try {
      await submitApproval({
        approvalId: props.approvalId,
        approved: false,
        result
      })
    } catch {
      submitting.value = false
    }
  }

  const handleDenyClick = () => {
    if (isSupportTicketTool.value) {
      openDenyEditor()
      return
    }
    handleDeny()
  }
</script>

<template>
  <div
    class="my-3 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 overflow-hidden"
  >
    <div class="px-4 py-3 flex items-start gap-3">
      <UIcon
        name="i-heroicons-shield-check"
        class="w-5 h-5 text-amber-600 dark:text-amber-400 flex-shrink-0 mt-0.5"
      />
      <div class="flex-1 min-w-0">
        <h4 class="font-medium text-sm text-amber-900 dark:text-amber-100 mb-1">
          Permission Request
        </h4>
        <p class="text-xs text-amber-700 dark:text-amber-300 mb-3">
          The AI wants to run <strong>{{ formatToolName(toolCall.toolName) }}</strong
          >. Do you want to proceed?
        </p>

        <!-- Arguments Preview -->
        <div
          v-if="toolCall.args && Object.keys(toolCall.args).length > 0"
          class="bg-white dark:bg-black/20 rounded border border-amber-200 dark:border-amber-800/50 p-2 mb-3"
        >
          <ChatTicketPreview
            v-if="isSupportTicketTool"
            :tool-name="toolCall.toolName"
            :args="toolCall.args"
            compact
            class="mb-2"
          />
          <dl v-if="!isSupportTicketTool" class="space-y-0.5 text-xs">
            <div v-for="row in argRows" :key="row.label" class="flex gap-2">
              <dt class="shrink-0 text-gray-500 dark:text-gray-400">{{ row.label }}:</dt>
              <dd class="min-w-0 break-words text-gray-800 dark:text-gray-200">{{ row.value }}</dd>
            </div>
          </dl>
        </div>

        <!-- Result State -->
        <div v-if="resultText" class="flex items-center gap-2">
          <UIcon
            :name="isApprovedResult ? 'i-heroicons-check-circle' : 'i-heroicons-minus-circle'"
            :class="isApprovedResult ? 'text-green-500' : 'text-amber-500'"
            class="w-5 h-5"
          />
          <span class="text-xs font-medium text-gray-700 dark:text-gray-300">
            {{ resultDisplay }}
          </span>
        </div>

        <!-- Action Buttons -->
        <div v-else-if="showDenyEditor" class="space-y-2">
          <UTextarea
            v-model="denyReason"
            size="xs"
            :rows="3"
            :placeholder="
              isSupportTicketTool
                ? 'Tell the AI what to change in this ticket draft...'
                : 'Optional reason for cancelling this action...'
            "
            class="w-full"
          />
          <div class="flex gap-2">
            <UButton
              size="xs"
              color="neutral"
              variant="solid"
              icon="i-heroicons-paper-airplane"
              :loading="submitting"
              @click="
                () => {
                  void handleDeny()
                }
              "
            >
              Cancel Action
            </UButton>
            <UButton
              size="xs"
              color="neutral"
              variant="ghost"
              :disabled="submitting"
              @click="
                () => {
                  void closeDenyEditor()
                }
              "
            >
              Back
            </UButton>
          </div>
        </div>

        <div v-else class="flex gap-2">
          <UButton
            size="xs"
            color="primary"
            variant="solid"
            icon="i-heroicons-check"
            :loading="submitting"
            :disabled="submitting || Boolean(resultText)"
            @click="
              () => {
                void handleApprove()
              }
            "
          >
            Approve
          </UButton>
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            icon="i-heroicons-x-mark"
            :loading="submitting"
            @click="
              () => {
                void handleDenyClick()
              }
            "
          >
            Cancel
          </UButton>
        </div>
      </div>
    </div>
  </div>
</template>
