// @vitest-environment happy-dom

import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import EventGoalWizard from '../../../../../app/components/goals/EventGoalWizard.vue'

const fetchMock = vi.fn()

vi.mock('../../../../../app/composables/useFormat', () => ({
  useFormat: () => ({
    formatDate: (date: string) => date,
    formatDateUTC: (date: string) => date.slice(0, 10),
    getUserDateFromLocal: (date: string) => new Date(`${date}T00:00:00.000Z`),
    getUserLocalDate: () => new Date('2026-08-10T00:00:00.000Z')
  })
}))

function mountWizard(goal: Record<string, unknown>) {
  return mount(EventGoalWizard, {
    props: { goal: { id: 'goal-1', ...goal } },
    global: {
      stubs: {
        UButton: { template: '<button><slot /></button>' },
        UIcon: { template: '<i />' },
        UFormField: { template: '<div><slot name="label" /><slot /><slot name="help" /></div>' },
        UInput: {
          props: ['modelValue'],
          emits: ['update:modelValue'],
          template:
            '<input :value="modelValue" @input="$emit(\'update:modelValue\', $event.target.value)" />'
        },
        UInputNumber: { template: '<input />' },
        USelect: { template: '<select />' },
        UTextarea: { template: '<textarea />' }
      }
    }
  })
}

describe('EventGoalWizard', () => {
  beforeEach(() => {
    fetchMock.mockResolvedValue([
      {
        id: 'event-1',
        title: 'Autumn Fondo',
        date: '2026-10-15T00:00:00.000Z',
        distance: null,
        elevation: null
      }
    ])
    vi.stubGlobal('$fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    fetchMock.mockReset()
  })

  const eventGoal = (distance: number, eventType?: string) => ({
    type: 'EVENT',
    title: 'Autumn Head',
    distance,
    eventType,
    events: [{ id: 'event-1' }]
  })

  const rowingEvent = () =>
    fetchMock.mockResolvedValue([
      { id: 'event-1', title: 'Autumn Head', date: '2026-10-15T00:00:00.000Z', type: 'Rowing' }
    ])

  it('shows the saved goal distance in metres for rowing events', async () => {
    rowingEvent()
    const wrapper = mountWizard(eventGoal(4.2))

    await flushPromises()

    expect(wrapper.text()).toContain('4,200 m')
    expect(wrapper.text()).not.toContain('Elevation')
  })

  it('does not treat existing events without a type as rowing', async () => {
    fetchMock.mockResolvedValue([
      { id: 'event-1', title: 'Autumn Fondo', date: '2026-10-15T00:00:00.000Z', type: null }
    ])
    const wrapper = mountWizard(eventGoal(4.2))

    await flushPromises()

    expect(wrapper.text()).toContain('4.2 km')
    expect(wrapper.text()).toContain('Elevation')
  })

  it('renders a zero saved distance instead of N/A', async () => {
    rowingEvent()
    const wrapper = mountWizard(eventGoal(0))

    await flushPromises()

    expect(wrapper.text()).toContain('0 m')
  })

  it('keeps km and elevation for non-rowing events', async () => {
    const wrapper = mountWizard(eventGoal(42.2, 'Marathon'))

    await flushPromises()

    expect(wrapper.text()).toContain('42.2 km')
    expect(wrapper.text()).toContain('Elevation')
  })

  it('previews a rowing test target as time, split and watts', async () => {
    const wrapper = mountWizard({
      type: 'PERFORMANCE',
      title: 'Sub-7 2k',
      metric: 'ROWING_TEST_2K'
    })

    await flushPromises()
    await wrapper.find('[data-testid="rowing-target-input"]').setValue('6:55.0')

    expect(wrapper.find('[data-testid="rowing-target-preview"]').text()).toBe(
      '6:55.0 (1:43.8 /500m · 313 W)'
    )
  })
})
