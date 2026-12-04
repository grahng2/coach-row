/**
 * Chat probe: drives the real chat API on a running dev server (AUTH_BYPASS_USER) through
 * scenarios a user hits, and reports latency + correctness problems.
 *
 *   DATABASE_URL=... pnpm exec tsx scripts/chat-probe.ts [scenario ...]
 *
 * Every scenario uses its own fresh chat room, which is deleted afterwards (plus anything the
 * scenario created, e.g. a logged workout). Exit code 1 when any scenario reports a problem.
 */
import 'dotenv/config'
import { prisma } from '../server/utils/db'

const BASE = process.env.CHAT_PROBE_BASE_URL || 'http://localhost:3099'
const TURN_TIMEOUT_MS = Number(process.env.CHAT_PROBE_TURN_TIMEOUT_MS || 90_000)
const ACTIVE = ['RECEIVED', 'QUEUED', 'RUNNING', 'STREAMING', 'WAITING_FOR_TOOLS']
const FAILURE_TEXT = /response issue|couldn't finish|could not finish|Stopped\./i

let cookie = ''
const problems: { scenario: string; problem: string }[] = []
const results: Record<string, any> = {}

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(BASE + path, {
    ...init,
    headers: {
      'content-type': 'application/json',
      origin: BASE,
      cookie,
      ...(init.headers || {})
    }
  })
  const setCookie = res.headers.getSetCookie?.() || []
  for (const c of setCookie) {
    const pair = c.split(';')[0]!
    const name = pair.split('=')[0]
    cookie = [...cookie.split('; ').filter((p) => p && !p.startsWith(name + '=')), pair].join('; ')
  }
  return res
}

async function newRoom() {
  const res = await api('/api/chat/rooms', { method: 'POST', body: '{}' })
  const json: any = await res.json()
  return (json.roomId || json.id) as string
}

async function getMessages(roomId: string): Promise<any[]> {
  const res = await api(`/api/chat/messages?roomId=${roomId}`)
  return res.ok ? ((await res.json()) as any[]) : []
}

async function send(roomId: string, text: string, extraParts: any[] = []) {
  const res = await api('/api/chat/messages', {
    method: 'POST',
    body: JSON.stringify({
      roomId,
      messages: [
        {
          id: crypto.randomUUID(),
          role: 'user',
          parts: [{ type: 'text', text }, ...extraParts]
        }
      ]
    })
  })
  await res.text()
  return res.status
}

const turnStatusOf = (m: any) => m?.metadata?.turnStatus || m?.turn?.status
const textOf = (m: any) =>
  (m?.parts || [])
    .filter((p: any) => p.type === 'text')
    .map((p: any) => p.text)
    .join('') || (typeof m?.content === 'string' ? m.content : '')

/** Waits until every assistant reply in the room is terminal (or a tool approval is pending). */
async function waitForIdle(
  roomId: string,
  sentAt: number,
  expectedReplies: number,
  answeredApprovalId?: string
) {
  let firstVisibleMs: number | null = null
  for (;;) {
    const msgs = await getMessages(roomId)
    const assistants = msgs.filter((m) => m.role === 'assistant')
    const anyVisible = assistants.some(
      (m) =>
        textOf(m).trim() || (m.parts || []).some((p: any) => String(p.type).startsWith('tool-'))
    )
    if (anyVisible && firstVisibleMs === null) firstVisibleMs = Date.now() - sentAt
    const found = findApproval(msgs)
    const pendingApproval = found && found.approvalId !== answeredApprovalId ? found : null
    // After answering an approval, wait until the tool actually ran (result persisted).
    if (answeredApprovalId) {
      const resultIn = msgs.some((m) =>
        (m.parts || []).some(
          (p: any) =>
            (p.toolCallId === answeredApprovalId || p.approval?.id === answeredApprovalId) &&
            (p.state === 'output-available' || p.type === 'tool-result')
        )
      )
      const active = msgs.some((m) => m.role === 'assistant' && ACTIVE.includes(turnStatusOf(m)))
      if ((!resultIn || active) && Date.now() - sentAt < TURN_TIMEOUT_MS) {
        await new Promise((r) => setTimeout(r, 250))
        continue
      }
    }
    const active = assistants.some((m) => ACTIVE.includes(turnStatusOf(m)))
    if (assistants.length >= expectedReplies && (!active || pendingApproval)) {
      return {
        msgs,
        firstVisibleMs,
        totalMs: Date.now() - sentAt,
        pendingApproval,
        timedOut: false
      }
    }
    if (Date.now() - sentAt > TURN_TIMEOUT_MS) {
      return { msgs, firstVisibleMs, totalMs: Date.now() - sentAt, pendingApproval, timedOut: true }
    }
    await new Promise((r) => setTimeout(r, 250))
  }
}

function findApproval(msgs: any[]) {
  const answered = new Set(
    msgs.flatMap((m) =>
      (m.parts || [])
        .filter((p: any) => p.type === 'tool-approval-response')
        .map((p: any) => p.approvalId || p.toolCallId)
    )
  )
  for (const m of [...msgs].reverse()) {
    for (const p of m.parts || []) {
      const id = p.approval?.id || p.approvalId
      const awaiting = p.state === 'approval-requested' || p.type === 'tool-approval-request'
      if (id && awaiting && !answered.has(id)) {
        return { approvalId: id, toolName: String(p.type).replace('tool-', ''), input: p.input }
      }
    }
  }
  return null
}

async function toolExecutions(roomId: string) {
  return prisma.chatTurnToolExecution.findMany({
    where: { turn: { roomId } },
    select: { turnId: true, toolName: true, argsHash: true, status: true, result: true }
  })
}

async function checkRoom(scenario: string, roomId: string) {
  const msgs = await getMessages(roomId)
  for (const m of msgs.filter((x) => x.role === 'assistant')) {
    const status = turnStatusOf(m)
    if (ACTIVE.includes(status) && !findApproval(msgs)) {
      problems.push({ scenario, problem: `reply stuck in ${status}` })
    }
    if (['FAILED', 'INTERRUPTED'].includes(status)) {
      problems.push({ scenario, problem: `reply ${status}: ${m.turn?.failureReason || ''}` })
    }
    if (FAILURE_TEXT.test(textOf(m)) && status !== 'CANCELLED') {
      problems.push({ scenario, problem: `failure text shown: "${textOf(m).slice(0, 80)}"` })
    }
  }
  const failedTurns = await prisma.chatTurn.findMany({
    where: { roomId, status: { in: ['FAILED', 'INTERRUPTED'] } },
    select: { status: true, failureReason: true }
  })
  for (const t of failedTurns)
    problems.push({ scenario, problem: `turn ${t.status}: ${t.failureReason}` })
  const execs = await toolExecutions(roomId)
  const seen = new Map<string, number>()
  for (const e of execs) {
    const key = `${e.turnId}:${e.toolName}:${e.argsHash}`
    seen.set(key, (seen.get(key) || 0) + 1)
  }
  for (const [key, n] of seen) {
    if (n > 1)
      problems.push({ scenario, problem: `duplicate tool call x${n}: ${key.split(':')[1]}` })
  }
  return { msgs, execs }
}

async function cleanup(roomId: string) {
  if (process.env.CHAT_PROBE_KEEP) {
    console.log('kept room', roomId)
    return
  }
  await prisma.chatRoom.delete({ where: { id: roomId } }).catch(() => null)
}

const SLOW_FIRST_VISIBLE_MS = 8_000
function noteLatency(scenario: string, r: { firstVisibleMs: number | null; totalMs: number }) {
  if (r.firstVisibleMs === null) problems.push({ scenario, problem: 'nothing visible before idle' })
  else if (r.firstVisibleMs > SLOW_FIRST_VISIBLE_MS)
    problems.push({ scenario, problem: `slow first output ${r.firstVisibleMs} ms` })
}

const scenarios: Record<string, () => Promise<void>> = {
  async simple() {
    const room = await newRoom()
    try {
      const t = Date.now()
      await send(room, 'Hur många meter är en 2k? Svara med en siffra.')
      const r = await waitForIdle(room, t, 1)
      if (r.timedOut) problems.push({ scenario: 'simple', problem: 'timed out' })
      noteLatency('simple', r)
      await checkRoom('simple', room)
      results.simple = { firstVisibleMs: r.firstVisibleMs, totalMs: r.totalMs }
    } finally {
      await cleanup(room)
    }
  },

  async sequential() {
    const room = await newRoom()
    try {
      const timings = []
      const prompts = ['Hej, kort fråga.', 'Vad betyder UT2? En mening.', 'Och AT? En mening.']
      for (let i = 0; i < prompts.length; i++) {
        const t = Date.now()
        const status = await send(room, prompts[i]!)
        if (status !== 200)
          problems.push({ scenario: 'sequential', problem: `send #${i + 1} HTTP ${status}` })
        const r = await waitForIdle(room, t, i + 1)
        if (r.timedOut)
          problems.push({ scenario: 'sequential', problem: `message ${i + 1} timed out` })
        noteLatency('sequential', r)
        timings.push(r.totalMs)
      }
      const { msgs } = await checkRoom('sequential', room)
      const replies = msgs.filter((m) => m.role === 'assistant' && textOf(m).trim()).length
      if (replies < prompts.length)
        problems.push({
          scenario: 'sequential',
          problem: `only ${replies}/${prompts.length} answered`
        })
      results.sequential = { totalMs: timings }
    } finally {
      await cleanup(room)
    }
  },

  async rapid() {
    // Two messages sent back-to-back while the first reply is still running.
    const room = await newRoom()
    try {
      const t = Date.now()
      await send(room, 'Vad är en bra stroke rate på UT2? En mening.')
      await new Promise((r) => setTimeout(r, 300))
      await send(room, 'Och på 2k-tävlingstempo? En mening.')
      const r = await waitForIdle(room, t, 2)
      if (r.timedOut) problems.push({ scenario: 'rapid', problem: 'timed out' })
      const { msgs } = await checkRoom('rapid', room)
      const replies = msgs.filter((m) => m.role === 'assistant' && textOf(m).trim()).length
      if (replies < 2) problems.push({ scenario: 'rapid', problem: `only ${replies}/2 answered` })
      results.rapid = { totalMs: r.totalMs }
    } finally {
      await cleanup(room)
    }
  },

  async toolRead() {
    const room = await newRoom()
    try {
      const t = Date.now()
      await send(
        room,
        'Vilka sportprofiler har jag inställda? Kolla inställningarna och svara kort.'
      )
      const r = await waitForIdle(room, t, 1)
      if (r.timedOut) problems.push({ scenario: 'toolRead', problem: 'timed out' })
      noteLatency('toolRead', r)
      const { execs } = await checkRoom('toolRead', room)
      if (!execs.length) problems.push({ scenario: 'toolRead', problem: 'no tool was called' })
      results.toolRead = {
        firstVisibleMs: r.firstVisibleMs,
        totalMs: r.totalMs,
        tools: execs.map((e) => e.toolName)
      }
    } finally {
      await cleanup(room)
    }
  },

  async logWorkout() {
    // Write flow with approval: must request approval, then create the workout once.
    const room = await newRoom()
    let createdWorkoutId: string | null = null
    try {
      const t = Date.now()
      await send(
        room,
        'Logga ett genomfört roddpass som jag gjorde 2026-11-30: 30 minuter, 7000 meter, snittpuls 150. Titel "PROBE test".'
      )
      const r = await waitForIdle(room, t, 1)
      if (!r.pendingApproval) {
        problems.push({ scenario: 'logWorkout', problem: 'no approval requested for the write' })
      } else {
        if (r.pendingApproval.toolName !== 'create_manual_workout')
          problems.push({
            scenario: 'logWorkout',
            problem: `wrong tool for completed session: ${r.pendingApproval.toolName}`
          })
        const t2 = Date.now()
        const res = await api('/api/chat/messages', {
          method: 'POST',
          body: JSON.stringify({
            roomId: room,
            messages: [
              ...r.msgs.slice(-2),
              {
                id: crypto.randomUUID(),
                role: 'tool',
                parts: [
                  {
                    type: 'tool-approval-response',
                    approvalId: r.pendingApproval.approvalId,
                    toolCallId: r.pendingApproval.approvalId,
                    approved: true,
                    reason: 'User confirmed action.'
                  }
                ]
              }
            ]
          })
        })
        await res.text()
        const r2 = await waitForIdle(room, t2, 1, r.pendingApproval.approvalId)
        if (r2.timedOut)
          problems.push({ scenario: 'logWorkout', problem: 'approval continuation timed out' })
        results.logWorkout = { toApprovalMs: r.totalMs, afterApprovalMs: r2.totalMs }
      }
      const { execs } = await checkRoom('logWorkout', room)
      const created = execs.find(
        (e) => e.toolName === 'create_manual_workout' && (e.result as any)?.workout?.id
      )
      createdWorkoutId = (created?.result as any)?.workout?.id || null
      if (r.pendingApproval && !createdWorkoutId)
        problems.push({ scenario: 'logWorkout', problem: 'approved but no workout created' })
    } finally {
      if (createdWorkoutId)
        await prisma.workout.delete({ where: { id: createdWorkoutId } }).catch(() => null)
      await prisma.workout
        .deleteMany({ where: { title: { contains: 'PROBE test' } } })
        .catch(() => null)
      await cleanup(room)
    }
  },

  async afterApproval() {
    // Regression: the first turn after an approved write failed with
    // "Invalid prompt: The messages do not match the ModelMessage[] schema".
    const room = await newRoom()
    try {
      const t = Date.now()
      await send(
        room,
        'Logga ett genomfört roddpass 2026-11-29: 20 min, 5000 m. Titel "PROBE test".'
      )
      const r = await waitForIdle(room, t, 1)
      if (!r.pendingApproval) {
        problems.push({ scenario: 'afterApproval', problem: 'no approval requested' })
        return
      }
      const res = await api('/api/chat/messages', {
        method: 'POST',
        body: JSON.stringify({
          roomId: room,
          messages: [
            ...r.msgs.slice(-2),
            {
              id: crypto.randomUUID(),
              role: 'tool',
              parts: [
                {
                  type: 'tool-approval-response',
                  approvalId: r.pendingApproval.approvalId,
                  toolCallId: r.pendingApproval.approvalId,
                  approved: true,
                  reason: 'User confirmed action.'
                }
              ]
            }
          ]
        })
      })
      await res.text()
      await waitForIdle(room, Date.now(), 1, r.pendingApproval.approvalId)
      const t3 = Date.now()
      const before = (await getMessages(room)).filter((m) => m.role === 'assistant').length
      await send(room, 'Vilken plan har jag just nu? Svara kort.')
      const r3 = await waitForIdle(room, t3, before + 1)
      if (r3.timedOut) problems.push({ scenario: 'afterApproval', problem: 'follow-up timed out' })
      await checkRoom('afterApproval', room)
      results.afterApproval = { followUpMs: r3.totalMs }
    } finally {
      await prisma.workout
        .deleteMany({ where: { title: { contains: 'PROBE test' } } })
        .catch(() => null)
      await cleanup(room)
    }
  },

  async workoutDetailsFollowUp() {
    // Regression: after get_workout_details ran, every later turn in the room failed
    // ("Tool result is missing for tool call ...").
    const room = await newRoom()
    try {
      const t = Date.now()
      await send(room, 'Visa detaljer för mitt senaste roddpass. Hämta passets detaljer.')
      await waitForIdle(room, t, 1)
      const execs = await toolExecutions(room)
      if (!execs.some((e) => e.toolName === 'get_workout_details'))
        problems.push({
          scenario: 'workoutDetailsFollowUp',
          problem: `get_workout_details not called (${execs.map((e) => e.toolName).join(',')})`
        })
      for (const [i, q] of ['Tack! Vad är 4+4? Svara utan verktyg.', 'Och 6+6?'].entries()) {
        const t2 = Date.now()
        await send(room, q)
        const r = await waitForIdle(room, t2, i + 2)
        if (r.timedOut)
          problems.push({
            scenario: 'workoutDetailsFollowUp',
            problem: `follow-up ${i + 1} timed out`
          })
      }
      const { msgs } = await checkRoom('workoutDetailsFollowUp', room)
      const answered = msgs.filter((m) => m.role === 'assistant' && textOf(m).trim()).length
      if (answered < 3)
        problems.push({
          scenario: 'workoutDetailsFollowUp',
          problem: `only ${answered}/3 answered`
        })
    } finally {
      await cleanup(room)
    }
  },

  async stopThenSend() {
    const room = await newRoom()
    try {
      await send(room, 'Skriv en mycket detaljerad 12-veckors plan för en 2k, vecka för vecka.')
      await new Promise((r) => setTimeout(r, 1500))
      const stop = await api(`/api/chat/rooms/${room}/stop`, { method: 'POST' })
      if (!stop.ok) problems.push({ scenario: 'stopThenSend', problem: `stop HTTP ${stop.status}` })
      const t = Date.now()
      await send(room, 'Okej, bara: vad är UT2? En mening.')
      const r = await waitForIdle(room, t, 2)
      if (r.timedOut)
        problems.push({ scenario: 'stopThenSend', problem: 'message after stop timed out' })
      const msgs = await getMessages(room)
      const last = msgs.filter((m) => m.role === 'assistant').at(-1)
      if (!textOf(last).trim() || turnStatusOf(last) !== 'COMPLETED')
        problems.push({
          scenario: 'stopThenSend',
          problem: `reply after stop: ${turnStatusOf(last)} "${textOf(last).slice(0, 40)}"`
        })
      results.stopThenSend = { afterStopMs: r.totalMs }
    } finally {
      await cleanup(room)
    }
  }
}

;(async () => {
  await api('/api/auth/session')
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(scenarios)
  for (const name of names) {
    const started = Date.now()
    try {
      await scenarios[name]!()
    } catch (error: any) {
      problems.push({ scenario: name, problem: `crashed: ${error?.message}` })
    }
    console.log(`[${name}] ${Date.now() - started} ms`)
  }
  console.log('\nRESULTS', JSON.stringify(results, null, 1))
  console.log(`\nPROBLEMS (${problems.length})`)
  for (const p of problems) console.log(` - [${p.scenario}] ${p.problem}`)
  process.exit(problems.length ? 1 : 0)
})()
