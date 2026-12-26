// ASK: a question in plain English, answered in a panel (2026-12-25). The answers are AI Search's, the member's own daily allowance and
// limits included; this panel adds no model call, no route and no data of its own. What it adds is the Terminal around the answer:
//   * a ticker in an answer loads into the board, as a ticker in any list does;
//   * under the last answer, the Terminal's own tools for the same question, one click away;
//   * the conversation comes back after a reload, from the member's own saved conversations.
// ⛔ ANSWERS ONLY. Nothing here changes a chart, a layout or a list; an alert an answer offers is set only by the member's own click.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { panelAsOf, usePanelFreshness, usePanelOpen, usePanelRun } from '../../../components/terminal'
import usePanelView from '../../../components/terminal/usePanelView'
import { useAuth } from '../../../context/AuthContext'
import { WorkspaceContext, WORKSPACE_FALLBACK } from '../../charts/WorkspaceContext'
import AiSearchWidget from '../../charts/widgets/AiSearchWidget'
import { onQuestion, takeQuestion } from '../askQueue'
import { ASK_EXAMPLES, toolsForQuestion } from './askModel'
import { toolGroups } from './toolsModel'
import styles from './AskPanel.module.css'

const VIEW = { filters: { chat: '' } }
const newChatId = () => (globalThis.crypto?.randomUUID?.() || `t-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`)
const restoredTurns = (turns) => turns.map((t, i) => ({
  id: i + 1, q: t.q, answer: t.a, citations: t.citations || [], related: [], personal: !!t.personal, answerId: t.answer_id || null,
}))

export default function AskPanel() {
  const auth = useAuth()
  const run = usePanelRun()
  const open = usePanelOpen()
  const [view, setView] = usePanelView(VIEW)
  // The conversation on screen. `turns: undefined` = being fetched back; it is read once, at mount.
  const [chat, setChat] = useState(() => (view.filters?.chat ? { id: view.filters.chat, turns: undefined } : { id: newChatId(), turns: null }))
  const [last, setLast] = useState(null)
  // When the answer on screen arrived. A conversation brought back has no time of its own, so its header gives the source alone.
  const [at, setAt] = useState(null)
  usePanelFreshness(last ? panelAsOf('UCT data and web', at) : null)
  const saved = view.filters?.chat || ''
  const reading = chat.turns === undefined
  useEffect(() => {
    if (!reading) return undefined
    let on = true
    const done = (turns) => { if (on) setChat((c) => ({ id: turns ? c.id : newChatId(), turns })) }
    fetch(`/api/ai-search/threads/${encodeURIComponent(chat.id)}`, { credentials: 'include' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => done(Array.isArray(d?.turns) && d.turns.length ? restoredTurns(d.turns) : null))
      .catch(() => done(null))
    return () => { on = false }
  }, [reading, chat.id])

  // The widget's own bus: a question typed on the command line runs in the conversation on screen.
  const askRef = useRef(null)
  const give = useCallback(() => { if (askRef.current) { const q = takeQuestion(); if (q) askRef.current(q) } }, [])
  const workspace = useMemo(() => ({ ...WORKSPACE_FALLBACK,
    aiSearchBus: { request: () => false, subscribe: (fn) => { askRef.current = fn; give(); return () => { if (askRef.current === fn) askRef.current = null } } },
  }), [give])
  useEffect(() => onQuestion(give), [give])

  const onThread = useCallback((thread) => {
    const entry = thread[thread.length - 1] || null
    setLast(entry)
    if (entry && 'grounding' in entry) setAt(new Date().toISOString())   // answered now; a turn read back carries no such key
    if (entry && saved !== chat.id) setView({ filters: { chat: chat.id } })
  }, [saved, chat.id, setView])
  const startOver = () => { setLast(null); setView({ filters: { chat: '' } }); setChat({ id: newChatId(), turns: null }) }

  const groups = useMemo(() => toolGroups({ auth }), [auth])
  const tools = useMemo(() => (last ? toolsForQuestion(groups, last) : []), [groups, last])

  return (
    <div className={styles.hold}>
    <div className={styles.page} data-testid="terminal-ask">
      <div className={styles.answers}>
        {reading ? <p className={styles.quiet} role="status">Bringing your conversation back…</p> : (
          <WorkspaceContext.Provider value={workspace}>
            <AiSearchWidget key={chat.id} chrome={false} surface="terminal" scope={{ suggestions: ASK_EXAMPLES }} threadId={chat.id} initialThread={chat.turns} onThread={onThread}
              onTicker={run ? (sym) => run(`$${sym}`) : null} />
          </WorkspaceContext.Provider>
        )}
      </div>
      <div className={styles.after}>
        {last ? (<>
          <button type="button" className={styles.fresh} onClick={startOver} data-testid="terminal-ask-new">New conversation</button>
          {tools.length && open ? (
            <div className={styles.tools} role="group" aria-label="Open in the Terminal">
              <span>Open in the Terminal</span>
              {tools.map((t) => <button key={t.command} type="button" onClick={() => open(t.command)} data-testid={`terminal-ask-open-${t.code}`}>{t.name} <small>{t.command}</small></button>)}
            </div>
          ) : null}
        </>) : <span>Answers only. Asking never changes your charts, lists or layouts.</span>}
      </div>
    </div>
    </div>
  )
}
