/**
 * Compass Chat hook.
 *
 * Returns: { messages, status, isLoading, send, confirm, cancel, forget,
 *            forgetAll, isStreaming, streamingTokens, pendingAction,
 *            sent, error, refresh }.
 *
 * `sent`: the member's own words while they are on their way; the server's list has them once the answer is complete.
 * `send` answers false when the words were not kept, so that the box can give them back.
 * SSE consumed via fetch + getReader (POST bodies are required).
 */
import { useState, useCallback, useRef } from 'react'
import useSWR from 'swr'
import { OFF_WHERE } from '../lib/coachWords'
import { compassScope } from './compassScope'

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

async function* sseFromFetch(response) {
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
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

  const [isStreaming, setStreaming] = useState(false)
  const [streamingTokens, setStreamingTokens] = useState('')
  const [pendingAction, setPendingAction] = useState(null)
  const [streamError, setStreamError] = useState(null)
  const [sent, setSent] = useState(null)
  const abortRef = useRef(null)

  const consumeStream = useCallback(async (url, body) => {
    const said = body?.message || null
    setStreamError(null)
    setStreaming(true)
    setStreamingTokens('')
    setPendingAction(null)
    setSent(said)
    abortRef.current = new AbortController()
    try {
      const resp = await fetch(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body || {}),
        signal: abortRef.current.signal,
      })
      if (!resp.ok) {
        let msg = `${resp.status}`
        try { const j = await resp.json(); if (j?.detail) msg = j.detail } catch { /* no words with it */ }
        throw Object.assign(new Error(msg), { code: resp.status === 403 ? 'turned_off' : null })
      }
      for await (const event of sseFromFetch(resp)) {
        if (event.type === 'token') {
          setStreamingTokens((s) => s + (event.text || ''))
        } else if (event.type === 'tool_call_pending') {
          setPendingAction({
            message_id: event.message_id,
            tool_call_id: event.tool_call_id,
            name: event.name,
            args: event.args,
            preview: event.preview,
          })
        } else if (event.type === 'error') {
          throw Object.assign(new Error(event.message || event.code || 'chat error'), { code: event.code })
        } else if (event.type === 'complete') {
          await refreshMessages()
          await refreshStatus()
        }
      }
      return true
    } catch (e) {
      console.error('Compass chat stream failed:', e)
      setStreamError((Object.hasOwn(REFUSED, e?.code || '') && REFUSED[e.code]) || NO_ANSWER)
      refreshStatus().catch(() => {})
      // The server keeps what was said before it answers, or refuses it: its list says which. No list, and the words stay
      // in the box.
      try {
        const now = await refreshMessages()
        return !said || (now?.messages || []).filter((m) => m.role === 'user').pop()?.content === said
      } catch { return !said }
    } finally {
      setStreaming(false)
      setStreamingTokens('')
      setSent(null)
      abortRef.current = null
    }
  }, [refreshMessages, refreshStatus])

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

  const forget = useCallback(async (message_id) => {
    await fetch(`/api/j2/accounts/${scope}/coach/chat/forget`, {
      method: 'POST', credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message_id }),
    })
    await refreshMessages()
  }, [scope, refreshMessages])

  // Both answer whether it was done.
  const forgetAll = useCallback(async () => {
    try {
      const r = await fetch(`/api/j2/accounts/${scope}/coach/chat/forget`, {
        method: 'POST', credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ all: true }),
      })
      if (!r.ok) throw new Error(`${r.status}`)
    } catch { return false }
    setStreamError(null)
    await refreshMessages()
    return true
  }, [scope, refreshMessages])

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
    messages: messagesData?.messages ?? [],
    status: status ?? {
      enabled: true,
      rate_limit_remaining: 200,
      conversation_message_count: 0,
      onboarded: false,
      onboarding_mode: false,
    },
    isLoading: isLoading || (!status && !statusError),
    error: streamError,   // what was sent went unanswered: a sentence
    loadError: error,     // the earlier messages did not load (LoadFailed says it; `refresh` asks again)
    isStreaming,
    streamingTokens,
    pendingAction,
    sent,
    isOnboarding: !!status?.onboarding_mode,
    needsOnboarding: status?.onboarded === false && status?.onboarding_mode === false,
    send,
    confirm,
    cancel,
    forget,
    forgetAll,
    startOnboarding,
    skipOnboarding,
    redoOnboarding,
    refresh: refreshMessages,
  }
}
