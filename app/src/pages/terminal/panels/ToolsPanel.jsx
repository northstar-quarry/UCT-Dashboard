// TOOLS: "What do you want to find out?" Every tool of the Terminal in plain words, with a search box (2026-12-23, the redesign's third page).
// The list is the registry's (toolsModel.js); a click opens the tool beside this page. No read, so nothing here can fail to load.
import { useMemo, useState } from 'react'
import { usePanelLinkedSym, usePanelOpen } from '../../../components/terminal'
import Input from '../../../components/ui/Input'
import { useAuth } from '../../../context/AuthContext'
import { matchTools, toolGroups } from './toolsModel'
import { stockTicker } from '../stockBoardModel'
import styles from './pages.module.css'

export default function ToolsPanel() {
  const auth = useAuth()
  const open = usePanelOpen()
  const linked = usePanelLinkedSym()
  const [typed, setTyped] = useState('')
  const [stock, setStock] = useState(null)
  const groups = useMemo(() => toolGroups({ auth }), [auth])
  const shown = useMemo(() => matchTools(groups, typed), [groups, typed])
  const total = groups.reduce((n, g) => n + g.tools.length, 0)
  const box = stock ?? linked ?? 'NVDA'
  const sym = stockTicker(box)
  return (
    <div className={`uct-sig ${styles.page}`} data-testid="terminal-tools-page">
      <div className={styles.inner}>
        <h2 className={styles.title}>What do you want to find out?</h2>
        <p className={styles.sub}>All {total} tools in plain words. The short codes still work if you like typing them.</p>
        <Input type="search" className={styles.search} aria-label="Search the tools" placeholder="Try short interest, earnings or breakout" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
        <p className={styles.sub}>
          <label>Tools about one stock open for{' '}
            <Input className={styles.ticker} value={box} onChange={(e) => setStock(e.target.value.toUpperCase())} maxLength={9} autoComplete="off" spellCheck={false} error={!sym} data-testid="terminal-tools-stock" />
          </label>{sym ? null : <span role="alert"> Type a ticker, like NVDA.</span>}
        </p>
        <p className="sr-only" role="status">{typed.trim() ? `${shown.reduce((n, g) => n + g.tools.length, 0)} tools match` : ''}</p>
        {shown.length ? (
          <div className={styles.columns}>
            {shown.map((g) => (
              <section key={g.group} className={styles.toolCard} aria-label={g.group}>
                <div className={styles.cardHead}><h3>{g.group}</h3></div>
                <ul className={styles.list}>
                  {g.tools.map((t) => (
                    <li key={t.code} className={styles.toolRow}>
                      <button type="button" className={styles.tool} disabled={!open || (t.stock && !sym)} onClick={() => open(t.stock ? `${sym} ${t.code}` : t.code)} data-testid={`terminal-tools-open-${t.code}`}>
                        <span className={styles.toolName}>{t.name}</span><span className={styles.code}>{t.code}</span>
                        {t.about ? <small>{t.about}</small> : null}
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        ) : <p className={styles.quiet} style={{ marginTop: 'var(--space-lg)' }}>No tool matches “{typed.trim()}”. Try one plain word, like “volume”{open ? <>, or <button type="button" className={styles.retry} onClick={() => open(`ASK ${/\s/.test(typed.trim()) ? typed.trim() : `what is ${typed.trim()}?`}`)} data-testid="terminal-tools-ask">ask it as a question</button></> : null}.</p>}
      </div>
    </div>
  )
}
