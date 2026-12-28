/**
 * Compass Chat panel — top of the Compass tab.
 *
 * Composes: header, scrollback, pending-action card, composer, empty state.
 * Hidden entirely when status.enabled = false. Composer disabled when rate
 * limit exhausted.
 */
import { useState, useRef, useEffect, useMemo, useContext } from 'react'
import UIcon from '../../../components/ui/UIcon'
import useJ2CoachChat from '../hooks/useJ2CoachChat'
import LoadFailed from './LoadFailed'
import ChatMessage from './ChatMessage'
import { isEmptyOldCard } from '../lib/compassCardText'
import ChatActionCard from './ChatActionCard'
import VoiceInputButton from './VoiceInputButton'
import UnlimitedBadge from './UnlimitedBadge'
import { VoiceContext } from '../../../context/VoiceContext'
import useRealtimeSession from '../../../hooks/useRealtimeSession'
import styles from './CompassChat.module.css'
import Textarea from '../../../components/ui/Textarea'
import { useHasNoHover } from '../../../hooks/useBreakpoint'
import useHardwareKeyboard from '../../../hooks/useHardwareKeyboard'
import { modKeyLabel } from '../lib/platform'
import { tint } from '../lib/tint'
import useCardMenu from '../lib/cardMenu'

const SUGGESTED_PROMPTS = [
  'How am I doing this week?',
  "Why did I lose on my worst recent day?",
  'Compare my Bull Flag and Pullback performance',
  'What is the biggest pattern in my recent losses?',
]

const REDO = 'This starts a fresh interview. Your existing profile stays unless you complete the new one. Continue?'

export const CHAT_OFF = 'Compass is turned off for this account. Turn it on in the account settings.'

// `fill`: on a Journal board, where the widget is the frame: no box or title of its own, the talk takes the height.
export default function CompassChat({ accountId, fill = false }) {
  const {
    messages, status, isStreaming, streamingTokens, pendingAction,
    error, loadError, refresh, send, confirm, cancel, forgetAll,
    isOnboarding, needsOnboarding,
    startOnboarding, skipOnboarding, redoOnboarding,
  } = useJ2CoachChat(accountId)
  // Phase 2-C unification: full Realtime voice session from Compass tab.
  // The session writes its transcript to the same Compass thread via the
  // P2-B bridge in api/routers/voice.py::_bridge_session_to_compass_thread,
  // so anything the user says in voice shows up in this chat on the next
  // refresh. The button is hidden when no VoiceProvider is mounted (e.g.
  // in component tests rendered without the global app shell).
  const voice = useContext(VoiceContext)
  const inVoiceSession = !!voice
    && voice.mode === 'c' && voice.status !== 'idle' && voice.status !== 'error'
  const [input, setInput] = useState('')
  // QA pass 1 (2026-12-20): a phone or tablet has no Cmd key; the shortcut hint is for a keyboard and pointer only.
  const noHover = useHasNoHover()
  // …unless that touch screen has a hardware keyboard (an iPad with a keyboard attached: Lane Y5 / X9).
  const hwKeyboard = useHardwareKeyboard()
  const composerHint = noHover && !hwKeyboard ? 'Type to Compass…' : `Type to Compass… (${modKeyLabel()}+Enter to send)`
  const scrollerRef = useRef(null)
  const [showMenu, setShowMenu] = useState(false)
  const [ttsEnabled, setTtsEnabled] = useState(() => {
    try { return localStorage.getItem('compassTtsEnabled') === 'true' } catch { return false }
  })
  const [autoSubmitVoice, setAutoSubmitVoice] = useState(() => {
    try { return localStorage.getItem('compassVoiceAutoSubmit') === 'true' } catch { return false }
  })
  const lastSpokenIdRef = useRef(null)

  // The end stays in view while the member is at the end. That is read when they scroll, not after new text has landed:
  // measured then, a long answer, the card that asks before a change, or a chat just opened was already "not at the end".
  const atEnd = useRef(true)
  const onScroll = (e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80 }
  useEffect(() => {
    const el = scrollerRef.current
    if (el && (pendingAction || (atEnd.current && (messages.length || streamingTokens)))) el.scrollTop = el.scrollHeight
  }, [messages.length, streamingTokens, pendingAction])

  useEffect(() => {
    try { localStorage.setItem('compassTtsEnabled', String(ttsEnabled)) } catch {}
  }, [ttsEnabled])

  useEffect(() => {
    try { localStorage.setItem('compassVoiceAutoSubmit', String(autoSubmitVoice)) } catch {}
  }, [autoSubmitVoice])

  useEffect(() => {
    if (!ttsEnabled) return
    if (typeof window === 'undefined') return
    if (!window.speechSynthesis) return
    const lastAssistant = [...messages].reverse().find(
      (m) => m.role === 'assistant' && m.content,
    )
    if (!lastAssistant) return
    if (lastAssistant.id === lastSpokenIdRef.current) return
    lastSpokenIdRef.current = lastAssistant.id
    try {
      window.speechSynthesis.cancel()
      const utterance = new window.SpeechSynthesisUtterance(lastAssistant.content)
      utterance.rate = 1.0
      utterance.pitch = 1.0
      window.speechSynthesis.speak(utterance)
    } catch { /* ignore */ }
  }, [messages, ttsEnabled])

  // Stop speaking when the user turns TTS off or navigates away. Without this a
  // long answer kept talking after the chat was closed, with no control left to
  // stop it (speechSynthesis outlives the component).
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

  // On a card these are in the card's own menu; elsewhere the chat draws a menu of its own, below.
  const canRedo = Boolean(status?.onboarded) && !isOnboarding
  const items = useMemo(() => (!fill ? null : [
    { label: 'Speak replies aloud', icon: 'volume', tick: ttsEnabled, run: () => setTtsEnabled(v => !v) },
    { label: 'Send what I dictate right away', icon: 'mic', tick: autoSubmitVoice, run: () => setAutoSubmitVoice(v => !v) },
    canRedo && { label: 'Do the interview again', icon: 'refresh', run: () => { if (window.confirm(REDO)) redoOnboarding?.() } },
    { label: 'Clear conversation', icon: 'trash', danger: true, run: () => forgetAll() },
  ].filter(Boolean)), [fill, ttsEnabled, autoSubmitVoice, canRedo, redoOnboarding, forgetAll])
  const inCardMenu = useCardMenu(items)

  if (status && status.enabled === false) return fill ? <p style={{ margin: 0, fontSize: 13, color: 'var(--text-muted)' }}>{CHAT_OFF}</p> : null

  const limitHit = status?.rate_limit_remaining <= 0
  const composerDisabled = isStreaming || limitHit

  const onSubmit = (text) => {
    const t = (text ?? input).trim()
    if (!t) return
    setInput('')
    atEnd.current = true       // their own words, and the answer, are what they want to see
    send(t)
  }

  const onKeyDown = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault()
      onSubmit()
    }
  }

  const hasContent = messages.length > 0 || isStreaming
  // On a board the main button is the board's soft one; gold there marks only what is chosen.
  const solid = { background: 'color-mix(in srgb, var(--text) 12%, transparent)', color: 'var(--text-bright)' }

  return (
    <section aria-label={fill ? 'Compass chat' : undefined} style={fill ? { display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 } : {
      background: 'var(--bg-elevated)',
      border: '1px solid var(--border)', borderRadius: 8,
      margin: '12px 0', padding: '12px 16px',
    }}>
      {!(inCardMenu && !isOnboarding) && <header style={{
        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
        ...(fill ? { flex: 'none', minHeight: 0 } : { marginBottom: 6, paddingBottom: 6, borderBottom: '1px solid var(--border)' }),
      }}>
        <div style={{ fontSize: 14, fontWeight: 600, color: fill ? 'var(--text-muted)' : 'var(--text-bright)' }}>
          {fill && !isOnboarding ? null : <><UIcon name="compass" size={14} style={{ verticalAlign: '-2px', marginRight: 5 }} />{isOnboarding ? 'Onboarding interview' : 'Talk to Compass'}</>}
        </div>
        {!inCardMenu && <div style={{ position: 'relative' }}>
          <button
            type="button" aria-label="Chat options"
            onClick={() => setShowMenu((v) => !v)}
            style={{
              background: 'transparent', border: 'none',
              color: 'var(--text-muted)', cursor: 'pointer', fontSize: 16,
            }}
          >⋯</button>
          {showMenu && (
            <div style={{
              position: 'absolute', right: 0, top: '100%', zIndex: 5,
              background: 'var(--set-raised)',
              border: '1px solid var(--border)', borderRadius: 6,
              minWidth: 200, padding: 4,
            }}>
              <button
                type="button"
                onClick={() => { setShowMenu(false); forgetAll() }}
                style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '8px 12px', fontSize: 12,
                  background: 'transparent', border: 'none',
                  color: 'var(--text-bright)', cursor: 'pointer',
                }}
              >Clear conversation</button>
              {status?.onboarded && !isOnboarding && (
                <button
                  type="button"
                  onClick={() => {
                    if (window.confirm(REDO)) {
                      setShowMenu(false)
                      redoOnboarding && redoOnboarding()
                    }
                  }}
                  style={{
                    display: 'block', width: '100%', textAlign: 'left',
                    padding: '8px 12px', fontSize: 12,
                    background: 'transparent', border: 'none',
                    color: 'var(--text-bright)', cursor: 'pointer',
                  }}
                >Redo onboarding</button>
              )}
              <button
                type="button"
                onClick={() => { setTtsEnabled((v) => !v) }}
                style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '8px 12px', fontSize: 12,
                  background: 'transparent', border: 'none',
                  color: 'var(--text-bright)', cursor: 'pointer',
                }}
              >
                {ttsEnabled ? <><UIcon name="volume" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Speaking replies (click to mute)</> : <><UIcon name="volumeOff" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Speak Compass replies</>}
              </button>
              <button
                type="button"
                onClick={() => { setAutoSubmitVoice((v) => !v) }}
                style={{
                  display: 'block', width: '100%', textAlign: 'left',
                  padding: '8px 12px', fontSize: 12,
                  background: 'transparent', border: 'none',
                  color: 'var(--text-bright)', cursor: 'pointer',
                }}
              >
                {autoSubmitVoice ? <><UIcon name="bolt" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Voice auto-submits (click to disable)</> : <><UIcon name="edit" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Voice fills input (click to auto-submit)</>}
              </button>
            </div>
          )}
        </div>}
      </header>}

      <div ref={scrollerRef} onScroll={onScroll} style={{
        ...(fill ? { flex: '1 1 0' } : { maxHeight: 480 }), overflowY: 'auto', padding: '4px 2px', minHeight: 80,
        overscrollBehavior: 'contain',  // keep scroll inside the chat (no page-scroll bleed on touch)
      }}>
        {!hasContent && needsOnboarding && (
          <div style={{ textAlign: 'center', padding: '24px 8px', color: 'var(--text-muted)' }}>
            <div style={{ fontSize: 32, marginBottom: 6 }}><UIcon name="compass" size={32} /></div>
            <div style={{ fontSize: 14, marginBottom: 4 }}>
              <strong style={{ color: 'var(--text-bright)' }}>Welcome to Compass.</strong>
            </div>
            <div style={{ fontSize: 12, margin: '0 auto 14px', maxWidth: 380, lineHeight: 1.6, textWrap: 'balance' }}>
              Before we start coaching, I'd like to interview you for a few minutes
              so I can be useful to you.
            </div>
            <button
              type="button"
              onClick={() => startOnboarding && startOnboarding()}
              style={{
                padding: '10px 18px', fontSize: 13, fontWeight: 600,
                background: solid.background, color: solid.color,
                border: 'none', borderRadius: 6, cursor: 'pointer',
              }}
            >
              <UIcon name="compass" size={14} style={{ verticalAlign: '-2px', marginRight: 5 }} />Start onboarding interview
            </button>
            <div style={{ marginTop: 12 }}>
              <button
                type="button"
                onClick={() => skipOnboarding && skipOnboarding()}
                style={{
                  fontSize: 11, color: 'var(--text-muted)', background: 'none',
                  border: 'none', cursor: 'pointer', textDecoration: 'underline',
                }}
              >
                Skip and start chatting →
              </button>
            </div>
          </div>
        )}

        {!hasContent && !needsOnboarding && (
          <div style={{ textAlign: 'center', padding: '24px 8px', color: 'var(--text-muted)' }}>
            <div style={{ fontSize: 24, marginBottom: 6 }}><UIcon name="compass" size={24} /></div>
            <div style={{ fontSize: 13, marginBottom: 4 }}>
              <strong style={{ color: 'var(--text-bright)' }}>Compass is here.</strong>
            </div>
            <div style={{ fontSize: 12, marginBottom: 12 }}>
              Ask me anything about your trading.
            </div>
            <div style={{
              display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: 6, maxWidth: 700, margin: '0 auto',
            }}>
              {SUGGESTED_PROMPTS.map((p) => (
                <button
                  key={p} type="button"
                  onClick={() => onSubmit(p)}
                  className={styles.starter}
                >{p}</button>
              ))}
            </div>
          </div>
        )}

        {messages
          .filter((m) => m.content !== '[BEGIN_ONBOARDING_INTERVIEW]' && !isEmptyOldCard(m))
          .map((m) => (
            <ChatMessage key={m.id} message={m} toolResults={toolResults} />
          ))}

        {isStreaming && streamingTokens && (
          <ChatMessage
            message={{ id: '_streaming', role: 'assistant', content: streamingTokens + '▌' }}
            toolResults={{}}
          />
        )}

        {pendingAction && (
          <ChatActionCard
            pendingAction={pendingAction}
            onConfirm={() => confirm(pendingAction.message_id, pendingAction.tool_call_id)}
            onCancel={() => cancel(pendingAction.message_id, pendingAction.tool_call_id)}
            disabled={isStreaming}
          />
        )}
      </div>

      <LoadFailed compact what="your earlier messages" error={loadError} onRetry={refresh} stale={messages.length > 0} />
      {error && (
        <div role="alert" style={{
          margin: '6px 0', padding: '6px 10px', fontSize: 11,
          background: 'var(--set-bad-soft)', color: 'var(--set-bad)',
          border: `1px solid ${tint('set-bad', 40)}`, borderRadius: 4,
        }}>{String(error)}</div>
      )}

      <div style={{ marginTop: 8, flex: 'none' }}>
        {/* On a board the day's count is right under it, and the two would contradict each other. */}
        {!fill && <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 6 }}>
          <UnlimitedBadge />
        </div>}
        <Textarea aria-label="Message Compass"
          rows={2}
          className={styles.composerInput}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          placeholder={limitHit ? 'Daily limit reached. Resets at midnight UTC.' : composerHint}
          disabled={composerDisabled}
          style={{
            width: '100%', boxSizing: 'border-box', padding: '8px 12px',
            fontSize: 13, fontFamily: 'inherit',
            background: 'var(--set-well)', color: 'var(--text-bright)',
            border: '1px solid var(--border)', borderRadius: 6, resize: 'vertical',
          }}
        />
        <div className={fill ? styles.boardTools : undefined} style={{ display: 'flex', justifyContent: 'space-between',
                       alignItems: fill ? 'flex-end' : 'center', gap: fill ? 8 : undefined, marginTop: 6 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, ...(fill ? { flexWrap: 'wrap', flex: 1, minWidth: 0 } : null) }}>
            <VoiceInputButton
              onTranscript={(text) => {
                if (autoSubmitVoice) {
                  onSubmit(text)
                } else {
                  setInput(text)
                }
              }}
              disabled={composerDisabled}
              hintInFlow={fill}
            />
            {voice && (
              <TalkToCompassButton
                quiet={fill}
                inVoiceSession={inVoiceSession}
                disabled={composerDisabled && !inVoiceSession}
              />
            )}
            <span style={{ fontSize: 10, color: 'var(--text-muted)' }}>
              {limitHit
                ? 'Daily limit reached'
                : `${status?.rate_limit_remaining ?? 200} left today`}
            </span>
          </div>
          <button
            type="button"
            className={styles.sendBtn}
            onClick={() => onSubmit()}
            disabled={composerDisabled || !input.trim()}
            style={{
              padding: '5px 14px', fontSize: 12, fontWeight: 600,
              background: solid.background, color: solid.color,
              border: 'none', borderRadius: 4, cursor: composerDisabled ? 'not-allowed' : 'pointer',
              opacity: composerDisabled || !input.trim() ? 0.5 : 1,
            }}
          >Send</button>
        </div>
      </div>
      <div style={{
        fontSize: 10, color: 'var(--text-muted)', textAlign: 'center',
        padding: '6px 12px 2px', lineHeight: 1.4,
      }}>
        Compass is an educational trading coach — not personalized financial advice. Its
        verdicts grade setups against the firm's own method; they are not recommendations
        to buy or sell for your account.
      </div>
    </section>
  )
}


/**
 * TalkToCompassButton — sub-component so the realtime-session hook is only
 * instantiated when the parent has a VoiceProvider in scope. The hook is
 * imported eagerly but only mounted from within this child, which itself
 * is only rendered when VoiceContext has a non-null value.
 */
// `quiet`: on a board gold means chosen, so the button is gold only during a call.
function TalkToCompassButton({ inVoiceSession, disabled, quiet = false }) {
  // This component is only rendered when VoiceContext has a non-null value,
  // so it is safe to call useRealtimeSession (which depends on useVoice).
  const { connect, disconnect } = useRealtimeSession()
  return (
    <button
      type="button"
      onClick={() => (inVoiceSession ? disconnect() : connect('compass'))}
      disabled={disabled}
      title={inVoiceSession
        ? 'Tap to end the voice conversation'
        : 'Open a full voice conversation with Compass'}
      style={{
        padding: '4px 10px', fontSize: 11, fontWeight: 600,
        background: inVoiceSession ? 'color-mix(in srgb, var(--text) 14%, transparent)' : 'transparent',
        boxShadow: inVoiceSession ? 'inset 0 -2px 0 var(--ut-gold)' : 'none',
        color: 'var(--text-bright)',
        border: `1px solid ${inVoiceSession ? 'transparent' : 'var(--border)'}`,
        borderRadius: 4,
        cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.4 : 1,
      }}
      aria-label={inVoiceSession
        ? 'End voice conversation'
        : 'Start voice conversation with Compass'}
    >
      {inVoiceSession ? '◉ End call' : <><UIcon name="compass" size={13} style={{ verticalAlign: '-2px', marginRight: 4 }} />Talk</>}
    </button>
  )
}
