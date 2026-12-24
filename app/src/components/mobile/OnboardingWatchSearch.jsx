// The onboarding watch step's search field (lane SR, 2026-12-23, top-tier audit round 3 #8: "a fixed set of 12 large
// caps, no search; Robinhood's first screen is search and add"). The same search the app's search box runs
// (components/search/useSymbolSearch: local Popular on the keystroke, the server's ranked answer after a short pause,
// stale requests cancelled), one tap adds a symbol to Flagged. Its own chunk: the cards load without it, and it loads
// when the watch card shows.
import { useState } from 'react'
import useSymbolSearch from '../search/useSymbolSearch'
import { haptic } from '../../lib/nativeBridge'
import styles from './AppOnboarding.module.css'

export default function OnboardingWatchSearch({ isFlagged, toggle }) {
  const [text, setText] = useState('')
  const { rows, searching, failed } = useSymbolSearch(text, { limit: 6 })
  const q = text.trim()
  return (
    <div className={styles.search}>
      <input className={styles.searchInput} type="search" value={text} onChange={(e) => setText(e.target.value)}
        placeholder="Search a ticker or company" aria-label="Search a ticker or company to watch"
        autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} enterKeyHint="search"
        data-testid="onboarding-search" />
      {q && (
        <ul className={styles.results} aria-label="Search results">
          {rows.map((r) => {
            const on = isFlagged(r.ticker)
            return (
              <li key={r.ticker}>
                <button type="button" className={on ? styles.resultOn : styles.result} aria-pressed={on}
                  onClick={() => { toggle(r.ticker); haptic('selection') }}>
                  <span className={styles.resultSym}>{r.ticker}</span>
                  <span className={styles.resultName}>{r.name || ''}</span>
                  <span className={styles.resultAdd} aria-hidden="true">{on ? 'Added' : 'Add'}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      <p className={styles.small} role="status">
        {q && searching && !rows.length ? 'Searching…' : ''}
        {q && !searching && !rows.length ? (failed ? 'Search is briefly unavailable. Try again in a moment.' : `No match for "${q}".`) : ''}
      </p>
    </div>
  )
}
