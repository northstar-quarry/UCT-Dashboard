/**
 * The chat with Compass: what was said, the question it asks before it changes something, and the message box with one
 * microphone. Everything else is in its "…": on a card the card's own, elsewhere one beside its name.
 *
 *   - It fills what holds it, and scrolls inside itself.
 *   - A member who has not met Compass is offered the interview first, or can go straight to asking.
 *   - Starter questions name only setups the member has.
 *   - The day's allowance is said when it is nearly used up.
 */
import { useState, useRef, useEffect, useImperativeHandle, useMemo } from 'react'
import UIcon from '../../../components/ui/UIcon'
import useCompassOff from '../hooks/useCompassOff'
import useOutliving from '../hooks/useOutliving'
import useJ2CoachChat from '../hooks/useJ2CoachChat'
import useJ2Playbook from '../hooks/useJ2Playbook'
import LoadFailed, { SaveFailed } from './LoadFailed'
import ChatMessage from './ChatMessage'
import { isEmptyOldCard } from '../lib/compassCardText'
import { plainWords } from '../lib/coachMarkdown'
import ChatActionCard from './ChatActionCard'
import ConfirmModal from './ConfirmModal'
import { OFF } from '../lib/coachWords'
import VoiceInputButton from './VoiceInputButton'
import CoachCall from './compass/CoachCall'
import CompassOff from './compass/CompassOff'
import useInCall, { useCallShownHere } from './compass/useInCall'
import Textarea from '../../../components/ui/Textarea'
import { useHasNoHover } from '../../../hooks/useBreakpoint'
import useHardwareKeyboard from '../../../hooks/useHardwareKeyboard'
import { modKeyLabel } from '../lib/platform'
import useCardMenu from '../lib/cardMenu'
import MenuButton from '../board/MenuButton'
import Waiting from '../board/Waiting'
import p from './analytics/parts.module.css'
import w from './CoachWriting.module.css'
import c from './compass/compass.module.css'
import styles from './CompassChat.module.css'

const STARTERS = ['How am I doing this week?', 'Why did I lose on my worst recent day?', 'What is the biggest pattern in my recent losses?']
const NEARLY = 20      // answers left today, from which on the number is said

export const CHAT_AWAY = 'The chat with Compass is not available right now.'
const LIMIT = 'Daily limit reached. You can write again after midnight, New York time.'

const kept = (key) => { try { return localStorage.getItem(key) === 'true' } catch { return false } }
const keep = (key, on) => { try { localStorage.setItem(key, String(on)) } catch { /* private window: for this visit only */ } }

/** Questions to start with; the one about setups only when the member has two of them. */
function Starters({ onAsk }) {
  const { stats } = useJ2Playbook()
  const [a, b] = [...stats].filter((s) => s.setup && s.tradeCount > 0).sort((x, y) => y.tradeCount - x.tradeCount)
  const all = a && b ? [...STARTERS, `Compare my ${a.setup} and ${b.setup} trades`] : STARTERS
  return (
    <ul className={styles.starters}>
      {all.map((q) => <li key={q}><button type="button" className={styles.starter} onClick={() => onAsk(q)}><UIcon name="chat" size={14} gold={false} />{q}</button></li>)}
    </ul>
  )
}

/** `ref`: `{ ask(words) }`, for a button beside the chat that puts a question to it. Answers with a sentence when it could not.
 *  Every account has a chat of its own: whoever draws this gives it the account as its `key`. */
export default function CompassChat({ accountId, ref = null }) {
  const {
    messages, hasMore, status, isLoading, isStreaming, streamingTokens, pendingAction, sent,
    error, loadError, refresh, send, confirm, cancel, forgetAll,
    isOnboarding, needsOnboarding,
    startOnboarding, skipOnboarding, redoOnboarding,
  } = useJ2CoachChat(accountId)
  // What is said in a call stands here while it runs. Afterwards the server writes a short note of it into this conversation
  // (api/routers/voice.py::_bridge_session_to_compass_thread), a moment after the call has ended.
  const call = useInCall()
  const callLine = useRef(null)
  useCallShownHere(callLine, call.on)
  const talked = useRef(false)
  useEffect(() => {
    if (call.on) { talked.current = true; return undefined }
    if (!talked.current) return undefined
    talked.current = false
    const looks = [1200, 4000].map((ms) => setTimeout(() => refresh(), ms))
    return () => looks.forEach(clearTimeout)
  }, [call.on, refresh])
  const [line, setLine] = useState(null)
  const free = call.on ? null : line
  const [input, setInput] = useOutliving(`chat-box:${accountId ?? 'all'}`, '')
  const [asking, setAsking] = useState(null)      // 'clear' | 'again'
  const [undone, setUndone] = useState(null)      // what did not work, in a sentence
  const [ttsEnabled, setTtsEnabled] = useState(() => kept('compassTtsEnabled'))
  const [autoSubmitVoice, setAutoSubmitVoice] = useState(() => kept('compassVoiceAutoSubmit'))
  // A phone or tablet has no Ctrl key, unless a keyboard is attached to it.
  const noHover = useHasNoHover()
  const hwKeyboard = useHardwareKeyboard()
  const composerHint = noHover && !hwKeyboard ? 'Type to Compass…' : `Type to Compass… (${modKeyLabel()}+Enter to send)`

  // The end stays in view while the member is at the end. That is read when they scroll, not after new text has landed:
  // measured then, a long answer, the card that asks before a change, or a chat just opened was already "not at the end".
  const scrollerRef = useRef(null)
  const atEnd = useRef(true)
  const onScroll = (e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }
  const said = call.words.length ? `${call.words.length} ${call.words[call.words.length - 1].text.length}` : ''
  useEffect(() => {
    const el = scrollerRef.current
    if (el && (pendingAction || (atEnd.current && (messages.length || streamingTokens || sent || said)))) el.scrollTop = el.scrollHeight
  }, [messages.length, streamingTokens, pendingAction, sent, said])

  useEffect(() => keep('compassTtsEnabled', ttsEnabled), [ttsEnabled])
  useEffect(() => keep('compassVoiceAutoSubmit', autoSubmitVoice), [autoSubmitVoice])

  // An answer is read aloud when it comes; what was there before the chat was opened, or before this was turned on, is not.
  const heard = useRef(undefined)
  useEffect(() => {
    if (isLoading) return
    const last = [...messages].reverse().find((m) => m.role === 'assistant' && m.content)
    const before = heard.current
    heard.current = last?.id ?? null
    if (!ttsEnabled || before === undefined || !last || last.id === before) return
    if (typeof window === 'undefined' || !window.speechSynthesis) return
    try {
      window.speechSynthesis.cancel()
      window.speechSynthesis.speak(new window.SpeechSynthesisUtterance(plainWords(last.content)))
    } catch { /* this browser cannot speak */ }
  }, [messages, ttsEnabled, isLoading])
  // It stops when this is turned off or the chat is left: the browser's voice outlives the component.
  useEffect(() => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return undefined
    if (!ttsEnabled) { try { window.speechSynthesis.cancel() } catch { /* ignore */ } }
    return () => { try { window.speechSynthesis.cancel() } catch { /* ignore */ } }
  }, [ttsEnabled])

  const toolResults = useMemo(() => {
    const out = {}
    for (const m of messages) {
      if (m.role === 'tool' && Array.isArray(m.tool_results)) {
        for (const tr of m.tool_results) out[tr.tool_call_id] = tr
      }
    }
    return out
  }, [messages])

  const { off: turnedOff, openSettings } = useCompassOff(accountId)
  const off = turnedOff || status?.enabled === false
  const canRedo = Boolean(status?.onboarded) && !isOnboarding
  const hasMessages = messages.length > 0
  const items = useMemo(() => (off ? null : [
    free && { label: 'Talk with Compass', icon: 'mic', run: () => free.start() },
    { label: 'Speak replies aloud', icon: 'volume', tick: ttsEnabled, run: () => setTtsEnabled((v) => !v) },
    { label: 'Send what I dictate right away', icon: 'mic', tick: autoSubmitVoice, run: () => setAutoSubmitVoice((v) => !v) },
    canRedo && { label: 'Do the interview again', icon: 'refresh', line: true, run: () => setAsking('again') },
    hasMessages && { label: 'Clear conversation', icon: 'trash', danger: true, line: !canRedo, run: () => setAsking('clear') },
  ].filter(Boolean)), [off, free, ttsEnabled, autoSubmitVoice, canRedo, hasMessages])
  const inCardMenu = useCardMenu(items)

  const left = status?.rate_limit_remaining
  const limitHit = left <= 0
  const composerDisabled = isStreaming || limitHit
  // What is typed in the box is cleared only when it is itself what is sent: not for a question from a button.
  const onSubmit = async (text) => {
    const t = (text ?? input).trim()
    if (!t || composerDisabled) return
    if (text === undefined) setInput('')
    setUndone(null)
    atEnd.current = true       // their own words, and the answer, are what they want to see
    if (await send(t) === false) setInput((now) => now || t)
  }
  const box = useRef(null)
  useImperativeHandle(ref, () => ({ ask: async (words) => {
    if (off) return turnedOff ? OFF : CHAT_AWAY
    if (limitHit) return LIMIT
    if (isStreaming) return 'Compass is still answering. Try again when it has finished.'
    box.current?.scrollIntoView?.({ block: 'nearest' })      // where the two are under one another the answer would come out of sight
    await onSubmit(words)
    return null
  } }))
  // Dictated words go behind what is typed already, and stand in the box where they can't be sent right away.
  const onDictated = (words) => {
    if (autoSubmitVoice && !composerDisabled) onSubmit(words)
    else setInput((now) => (now.trim() ? `${now.trimEnd()} ${words}` : words))
  }
  if (turnedOff) return <CompassOff openSettings={openSettings} />
  if (off) return <div className={c.none} data-off=""><p>{CHAT_AWAY}</p></div>

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      onSubmit()
    }
  }
  const tried = async (work, sentence) => { setUndone(null); if (await work?.() === false) setUndone(sentence) }

  const shown = messages.filter((m) => m.content !== '[BEGIN_ONBOARDING_INTERVIEW]' && !isEmptyOldCard(m))
  const empty = !hasMessages && !isStreaming && !loadError && !call.words.length
  const unread = <LoadFailed compact what="your earlier messages" error={loadError} onRetry={refresh} stale={hasMessages} />
  return (
    <section ref={box} aria-label="Compass chat" className={styles.chat}>
      {call.can && <CoachCall ref={setLine} />}
      {!inCardMenu && (
        <header className={styles.head}>
          <h2>Chat</h2>
          <MenuButton label="Options for the chat" title="Options" items={items} className={p.icon} testId="chat-menu" />
        </header>
      )}
      {isOnboarding && <p className={styles.about}><b>Onboarding interview.</b> Your answers tell Compass how you trade.</p>}

      <div ref={scrollerRef} onScroll={onScroll} className={styles.said} style={{ overflowY: 'auto' }}>
        {isLoading && !hasMessages && !isStreaming && <Waiting kind="list" n={3} />}
        {!hasMessages && unread}
        {!isLoading && empty && needsOnboarding && (
          <div className={styles.empty}>
            <h3>Welcome to Compass.</h3>
            <p>It starts with a few questions about how you trade, so its answers fit you. That takes a few minutes.</p>
            <div className={styles.go}>
              <button type="button" className={w.act} data-main="" onClick={() => startOnboarding?.()}>Start the interview</button>
              <button type="button" className={w.act} onClick={() => tried(skipOnboarding, 'The interview could not be skipped. Try again.')}>Skip it</button>
            </div>
          </div>
        )}
        {!isLoading && empty && !needsOnboarding && (
          <div className={styles.empty}>
            <h3>Compass is here.</h3>
            <p>Ask about your trading. You can type or speak.</p>
            <Starters onAsk={onSubmit} />
          </div>
        )}

        {hasMore && <p className={w.earlier}>Only the latest messages are shown.</p>}
        {shown.map((m) => <ChatMessage key={m.id} message={m} toolResults={toolResults} />)}
        {call.words.map((t, i) => <ChatMessage key={`call-${i}`} message={{ id: `call-${i}`, role: t.role, content: t.text }} />)}
        {isStreaming && sent && <ChatMessage message={{ id: '_sent', role: 'user', content: sent }} />}
        {isStreaming && streamingTokens && <ChatMessage message={{ id: '_streaming', role: 'assistant', content: streamingTokens }} />}
        {isStreaming && <p className={styles.busy} role="status">{streamingTokens ? 'Compass is writing…' : 'Compass is thinking…'}</p>}

        {pendingAction && (
          <ChatActionCard
            pendingAction={pendingAction}
            onConfirm={() => confirm(pendingAction.message_id, pendingAction.tool_call_id)}
            onCancel={() => cancel(pendingAction.message_id, pendingAction.tool_call_id)}
            disabled={isStreaming}
          />
        )}
      </div>

      {hasMessages && unread}
      {(undone || error) && <SaveFailed message={undone || String(error)} />}
      {call.on && (
        <div ref={callLine} className={styles.call} role="status">
          <UIcon name="mic" size={14} gold={false} />{call.opening ? 'Calling Compass…' : call.speaking ? 'Compass is speaking…' : 'Compass is listening…'}
          <button type="button" className={w.act} onClick={() => line?.end()}>End the call</button>
        </div>
      )}

      <div className={styles.box}>
        <Textarea
          aria-label="Message Compass" rows={2} className={styles.words} value={input} disabled={composerDisabled}
          placeholder={limitHit ? '' : composerHint} onChange={(e) => setInput(e.target.value)} onKeyDown={onKeyDown}
        />
        <div className={styles.tools}>
          <VoiceInputButton disabled={composerDisabled} onTranscript={onDictated} />
          {limitHit
            ? <span className={styles.left}>{LIMIT}</span>
            : left <= NEARLY && <span className={styles.left}>{left} left today</span>}
          <button type="button" className={`${w.act} ${styles.send}`} data-main="" onClick={() => onSubmit()} disabled={composerDisabled || !input.trim()}>Send</button>
        </div>
      </div>
      <p className={styles.small}>Compass is a coach for learning, not financial advice.</p>

      {asking === 'clear' && (
        <ConfirmModal
          title="Clear this conversation?" body="Every message in it goes for good. What Compass remembers of it and knows about you stays." confirmLabel="Clear conversation"
          onConfirm={() => tried(forgetAll, 'The conversation could not be cleared. Try again.')} onClose={() => setAsking(null)}
        />
      )}
      {asking === 'again' && (
        <ConfirmModal
          title="Do the interview again?" body="A new interview starts in this chat. What Compass knows about you stays until you finish it." confirmLabel="Start the interview" tone="primary"
          onConfirm={() => { redoOnboarding?.() }} onClose={() => setAsking(null)}
        />
      )}
    </section>
  )
}
