/**
 * Compass Chat hook.
 *
 * Returns: { messages, hasMore, status, isLoading, send, confirm, cancel, forgetAll,
 *            isStreaming, streamingTokens, pendingAction,
 *            sent, error, refresh }.
 *
 * `messages`: the latest 200; `hasMore` says that there are older ones. While an answer is being written it stands still at what
 * was there before: read again meanwhile, the server's list has parts of the answer already, and each would show twice.
 * `sent`: the member's own words while they are on their way; the server's list has them once the answer is complete.
 * `send` answers false when the words were not kept, so that the box can give them back.
 * SSE consumed via fetch + getReader (POST bodies are required).
 *
 * An answer on its way belongs to the chat of its account, not to the piece of the page that shows it: the chat opened again
 * meanwhile shows it being written.
 */
import { useCallback, useMemo } from 'react'
import useSWR from 'swr'
import { isNotNow } from '../../../lib/aiConsent'
import { OFF_WHERE } from '../lib/coachWords'
import { compassScope } from './compassScope'
import useOutliving from './useOutliving'

const fetcher = (url) =>
  fetch(url, { credentials: 'include' }).then((r) => {
    if (!r.ok) throw new Error(`${r.status}`)
    return r.json()
  })

// Why Compass did not answer, by the server's code. Anything else is "didn't respond".
const TOO_LONG = 'This took Compass too long to work through. Ask a smaller part of it.'
const REST = 'Compass has reached its limit for today. It will be back tomorrow.'
const REFUSED = {
  rate_limited: 'Daily limit reached. You can write again after midnight, New York time.',
  cost_capped: REST,
  POPULATION_DAILY_LIMIT_REACHED: REST,
  turn_budget_exceeded: TOO_LONG,
  loop_limit_exceeded: TOO_LONG,
  no_pending_action: 'This has been answered already.',
  already_onboarded: 'You have done the interview. It can be done again from the menu.',
  turned_off: OFF_WHERE,
}
const NO_ANSWER = "Compass didn't respond. Try again."

// The server gives up on an answer after three minutes and says so. A line that is silent for longer than any of its steps is
// dead (a phone that slept, a network that changed), and the chat would wait for it for good.
const SILENT = 120_000

const NONE = []
/** `after`: the last message before the answer that is being written now. */
const QUIET = { streaming: false, tokens: '', pending: null, error: null, sent: null, after: null }
const leave = (now) => (now.streaming ? now : QUIET)

/** The list as it was before the answer that is being written. */
function before(messages, after) {
  const at = messages.findIndex((m) => m.id === after)
  return at < 0 && after !== null ? messages : messages.slice(0, at + 1)
}

/** What Compass asks before it changes something, oldest first: every request that was not answered, until the member says something
 *  else. The server keeps what the card says with the request, so it is there again after a reload and after a refused answer. */
function openRequests(messages) {
  const from = messages.findLastIndex((m) => m.role === 'user') + 1
  return messages.slice(from).flatMap((m) => (m.tool_calls || [])
    .filter((call) => call.status === 'pending_confirm' && call.preview)
    .map((call) => ({ message_id: m.id, tool_call_id: call.id, name: call.name, args: call.args, preview: call.preview })))
}

async function* sseFromFetch(response, onSound) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    onSound()
    buffer += decoder.decode(value, { stream: true })
    let idx
    while ((idx = buffer.indexOf('\n\n')) >= 0) {
      const chunk = buffer.slice(0, idx)
      buffer = buffer.slice(idx + 2)
      const line = chunk.split('\n').find((l) => l.startsWith('data: '))
      if (line) {
        try { yield JSON.parse(line.slice(6)) } catch { /* skip */ }
      }
    }
  }
}

export default function useJ2CoachChat(accountId) {
  const scope = compassScope(accountId)
  const messagesUrl = `/api/j2/accounts/${scope}/coach/chat/messages?limit=200`
  const statusUrl = `/api/j2/accounts/${scope}/coach/chat/status`
  const { data: messagesData, error, isLoading, mutate: refreshMessages } = useSWR(
    messagesUrl, fetcher,
    { revalidateOnFocus: true, shouldRetryOnError: false },
  )
  const { data: status, error: statusError, mutate: refreshStatus } = useSWR(
    statusUrl, fetcher,
    { revalidateOnFocus: true, refreshInterval: 30000 },
  )

  const list = messagesData?.messages ?? NONE
  const [live, setLive] = useOutliving(`chat:${scope}`, QUIET, leave)
  const messages = useMemo(() => (live.streaming ? before(list, live.after) : list), [list, live.streaming, live.after])
  const requests = useMemo(() => openRequests(list), [list])
  // `live.pending`: until the list has the message it was asked in.
  const pendingAction = live.streaming ? live.pending
    : requests[0] ?? (list.some((m) => m.id === live.pending?.message_id) ? null : live.pending)

  const last = list.at(-1)?.id ?? null
  const consumeStream = useCallback(async (url, body) => {
    const said = body?.message || null
    const line = new AbortController()
    let complete = false, silence
    const onSound = () => { clearTimeout(silence); silence = setTimeout(() => line.abort(), SILENT) }
    setLive({ ...QUIET, streaming: true, sent: said, after: last })
    onSound()
    try {
      const resp = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        signal: line.signal,
      })
      if (!resp.ok) {
        let msg = `${resp.status}`
        try { const j = await resp.json(); if (j?.detail) msg = j.detail } catch { /* no words with it */ }
        if (isNotNow(msg)) return !said        // asked whether AI may read it, the member said "Not now": as if it had never been sent
        throw Object.assign(new Error(msg), { code: resp.status === 403 ? 'turned_off' : null })
      }
      for await (const event of sseFromFetch(resp, onSound)) {
        if (event.type === 'token') {
          setLive((now) => ({ ...now, tokens: now.tokens + (event.text || '') }))
        } else if (event.type === 'tool_call') {      // it looked something up: what it writes next is a new paragraph
          setLive((now) => ({ ...now, tokens: now.tokens.trim() ? `${now.tokens.trimEnd()}\n\n` : '' }))
        } else if (event.type === 'tool_call_pending') {
          const { message_id, tool_call_id, name, args, preview } = event
          setLive((now) => ({ ...now, pending: { message_id, tool_call_id, name, args, preview } }))
        } else if (event.type === 'error') {
          throw Object.assign(new Error(event.message || event.code || 'chat error'), { code: event.code })
        } else if (event.type === 'complete') {
          complete = true
          await refreshMessages()
          await refreshStatus()
        }
      }
      if (!complete) throw new Error('the answer broke off')
      return true
    } catch (e) {
      console.error('Compass chat stream failed:', e)
      const error = (Object.hasOwn(REFUSED, e?.code || '') && REFUSED[e.code]) || NO_ANSWER
      setLive((now) => ({ ...now, error }))
      refreshStatus().catch(() => {})
      // The server keeps what was said before it answers, or refuses it: its list says which. No list, and the words stay
      // in the box.
      try {
        const now = await refreshMessages()
        return !said || (now?.messages || []).filter((m) => m.role === 'user').pop()?.content === said
      } catch { return !said }
    } finally {
      clearTimeout(silence)
      setLive(({ error, pending }) => (error || pending ? { ...QUIET, error, pending } : QUIET))
    }
  }, [last, refreshMessages, refreshStatus, setLive])

  const send = useCallback((text) => {
    if (!text?.trim()) return
    return consumeStream(
      `/api/j2/accounts/${scope}/coach/chat/stream`,
      { message: text.trim() },
    )
  }, [scope, consumeStream])

  const confirm = useCallback((message_id, tool_call_id) => {
    return consumeStream(
      `/api/j2/accounts/${scope}/coach/chat/confirm`,
      { message_id, tool_call_id },
    )
  }, [scope, consumeStream])

  const cancel = useCallback((message_id, tool_call_id) => {
    return consumeStream(
      `/api/j2/accounts/${scope}/coach/chat/cancel`,
      { message_id, tool_call_id },
    )
  }, [scope, consumeStream])

  // Answers whether it was done.
  const forgetAll = useCallback(async () => {
    try {
      const r = await fetch(`/api/j2/accounts/${scope}/coach/chat/forget`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      })
      if (!r.ok) throw new Error(`${r.status}`)
    } catch { return false }
    setLive(QUIET)
    await refreshMessages()
    return true
  }, [scope, refreshMessages, setLive])

  const startOnboarding = useCallback(() => {
    return consumeStream(
      `/api/j2/accounts/${scope}/coach/chat/start_onboarding`,
      {},
    )
  }, [scope, consumeStream])

  const skipOnboarding = useCallback(async () => {
    try {
      const r = await fetch(`/api/j2/accounts/${scope}/coach/chat/skip_onboarding`, {
        method: 'POST', credentials: 'include',
      })
      if (!r.ok) throw new Error(`${r.status}`)
    } catch { return false }
    await refreshStatus()
    await refreshMessages()
    return true
  }, [scope, refreshStatus, refreshMessages])

  const redoOnboarding = useCallback(() => {
    return consumeStream(
      `/api/j2/accounts/${scope}/coach/chat/redo_onboarding`,
      {},
    )
  }, [scope, consumeStream])

  return {
    messages,
    hasMore: !!messagesData?.has_more,
    status: status ?? {
      enabled: true,
      rate_limit_remaining: 200,
      conversation_message_count: 0,
      onboarded: false,
      onboarding_mode: false,
    },
    isLoading: isLoading || (!status && !statusError),
    error: live.error,    // what was sent went unanswered: a sentence
    loadError: error,     // the earlier messages did not load (LoadFailed says it; `refresh` asks again)
    isStreaming: live.streaming,
    streamingTokens: live.tokens,
    pendingAction,
    sent: live.sent,
    isOnboarding: !!status?.onboarding_mode,
    needsOnboarding: status?.onboarded === false && status?.onboarding_mode === false,
    send,
    confirm,
    cancel,
    forgetAll,
    startOnboarding,
    skipOnboarding,
    redoOnboarding,
    refresh: refreshMessages,
  }
}
