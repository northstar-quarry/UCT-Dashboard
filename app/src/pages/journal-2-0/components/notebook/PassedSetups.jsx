import { useState, useEffect, useRef } from 'react'
import { Link } from 'react-router-dom'
import useSWR from 'swr'
import UIcon from '../../../../components/ui/UIcon'
import LoadFailed, { SaveFailed } from '../LoadFailed'
import {
  PASSED_URL, passedSetupsEnabled, fetchPassedSetups, addPassedSetup, removePassedSetup,
  SOURCE_TEXT, HORIZON_TEXT, outcomeText, fmtDay,
} from '../../lib/researchCapture'
import { SUGGESTED_NAMES } from '../../lib/myNames'
import { libraryError } from './styles/styleErrors'
import p from './library/parts.module.css'
import s from './page.module.css'
import styles from './PassedSetups.module.css'

/** Today's date in New York, 'YYYY-MM-DD' -- the day the server dates a pass by. */
function etToday() {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date())
  } catch {
    return new Date().toISOString().slice(0, 10)
  }
}

function Outcome({ o }) {
  const has = typeof o.pct === 'number'
  const tone = !has ? styles.gap : o.pct > 0 ? styles.up : o.pct < 0 ? styles.down : ''
  return (
    <span className={styles.cell} data-outcome={o.key} data-missing={o.missing || undefined}>
      <span className={styles.cellLabel}>{HORIZON_TEXT[o.key] || o.key}</span>
      <span className={`${styles.cellValue} ${tone}`}>{outcomeText(o)}</span>
    </span>
  )
}

/**
 * Wave 13 lane 13G-1 -- "Passed setups" (Research Home's box, on the Daily brief).
 *
 * Names the member saved (a scanner or Screener capture in a note, a name added to their own
 * watchlist, or one added here) and did NOT trade, with what happened next: +1, +5, +10 and +20
 * sessions and the best move within 20, scored by the server from the stored daily bars. A cell
 * with no bar says why (the server's label), never a number. A name traded within 10 sessions
 * leaves the list; the count is shown, so nothing disappears silently.
 *
 * Renders nothing, and fetches nothing, while `notebook_passed_setups_enabled` is off.
 */
/** How many passed setups show before "Show all". Each row is two Tab stops. */
export const PASSED_SETUPS_SHOWN = 5

export default function PassedSetups() {
  const enabled = passedSetupsEnabled()
  const { data, error, isLoading, mutate } = useSWR(
    enabled ? PASSED_URL : null, () => fetchPassedSetups(),
    { revalidateOnFocus: false, shouldRetryOnError: false },
  )
  // The list is a plain read; the server refreshes scores AFTER answering and says so
  // (`refreshQueued`). One follow-up read picks the fresher list up. The server queues at
  // most one refresh per member per interval, so the follow-up never asks for another.
  const refreshQueued = data?.refreshQueued === true
  useEffect(() => {
    if (!refreshQueued) return undefined
    const t = setTimeout(() => { mutate() }, 2500)
    return () => clearTimeout(t)
  }, [refreshQueued, mutate])
  const [symbol, setSymbol] = useState('')
  const [savedOn, setSavedOn] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  // FIN-A11Y (review R4, M-5): Add and Remove were silent, and Remove took the focused
  // button away. `notice` fills a status line that is always mounted; after a remove, focus
  // goes to the row that took the removed one's place (else the row before, else the field).
  const [notice, setNotice] = useState('')
  // Finish program, lane KEYS: every row is two Tab stops and the box sits ahead of later doors
  // on Research Home, so the list shows the newest few and one button for the rest.
  const [showAll, setShowAll] = useState(false)
  const listRef = useRef(null)
  const tickerRef = useRef(null)
  const focusRowRef = useRef(null) // index of the removed row, until the list re-renders
  const rowCount = Array.isArray(data?.items) ? data.items.length : 0
  useEffect(() => {
    const at = focusRowRef.current
    if (at == null) return
    focusRowRef.current = null
    const buttons = [...(listRef.current?.querySelectorAll('[data-passed-remove]') || [])]
    const target = buttons[Math.min(at, buttons.length - 1)] || tickerRef.current
    target?.focus()
  }, [rowCount])

  if (!enabled) return null

  const add = async (e) => {
    e.preventDefault()
    await addOne(symbol)
  }

  // S17 (M7): the form's add, and each of the empty box's three suggestions.
  const addOne = async (raw) => {
    const sym = String(raw || '').trim().toUpperCase().replace(/^\$/, '')
    if (!sym || busy) return
    setBusy(true)
    setMessage('')
    try {
      await addPassedSetup({ symbol: sym, savedOn: savedOn || undefined })
      setSymbol('')
      await mutate()
      setNotice(`Added ${sym} to passed setups.`)
    } catch (err) {
      setMessage(libraryError(err, `Couldn't add ${sym}. Nothing was saved. Try again.`))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (item) => {
    setMessage('')
    const at = (Array.isArray(data?.items) ? data.items : []).findIndex((i) => i.id === item.id)
    try {
      await removePassedSetup(item.id)
      focusRowRef.current = at < 0 ? 0 : at
      await mutate()
      setNotice(`Removed ${item.symbol} from passed setups.`)
    } catch (err) {
      setMessage(libraryError(err, `Couldn't remove ${item.symbol}. Try again.`))
    }
  }

  const allItems = Array.isArray(data?.items) ? data.items : []
  const capped = allItems.length > PASSED_SETUPS_SHOWN
  const items = capped && !showAll ? allItems.slice(0, PASSED_SETUPS_SHOWN) : allItems
  const traded = data?.tradedCount || 0

  return (
    <section aria-label="Passed setups" data-passed-setups="">
      <p className={s.sectionNote}>Names you saved from a scan or a watchlist and did not trade, and what they did next.</p>

      {error && <LoadFailed compact what="your passed setups" error={error} onRetry={() => mutate()} />}
      {!error && isLoading && <p className={p.note} role="status">Scoring your passed setups…</p>}
      {!error && data && items.length === 0 && <p className={s.empty}>Nothing here yet. Save a name from a scanner, or add one below.</p>}

      {items.length > 0 && (
        <ul ref={listRef} className={s.rows} aria-label="Passed setups" data-tour="passed-list">
          {items.map((item) => (
            <li key={item.id} className={`${s.row} ${styles.row}`} data-passed-symbol={item.symbol} data-status={item.status}>
              <Link className={s.symbol} to={`/journal/notebook/research/${encodeURIComponent(item.symbol)}`}
                aria-label={`${item.symbol} research`}>
                {item.symbol}
              </Link>
              <span className={`${s.rowMain} ${styles.saved}`}>
                <span>{SOURCE_TEXT[item.source] || item.source}</span>
                <span className={s.sectionNote} title={item.baseDate ? `Measured from the ${fmtDay(item.baseDate)} close` : undefined}>
                  Saved {fmtDay(item.savedDay)}
                </span>
              </span>
              {item.noBarsLabel ? (
                <span className={`${s.sectionNote} ${styles.cells}`} data-no-bars="">{item.noBarsLabel}.</span>
              ) : (
                <span className={styles.cells} data-tour="passed-outcomes">
                  {item.outcomes.map((o) => <Outcome key={o.key} o={o} />)}
                </span>
              )}
              <button type="button" className={`${p.btn} ${p.icon} ${styles.remove}`} onClick={() => remove(item)}
                aria-label={`Remove ${item.symbol} from passed setups`} data-passed-remove="">
                <UIcon name="x" size={16} gold={false} />
              </button>
            </li>
          ))}
        </ul>
      )}
      {capped && (
        <button type="button" className={`${p.btn} ${p.ghost}`} aria-expanded={showAll}
          onClick={() => setShowAll((v) => !v)} data-passed-show-all="">
          {showAll ? 'Show fewer' : `Show all ${allItems.length}`}
        </button>
      )}
      {traded > 0 && (
        <p className={p.note} role="note">
          {traded} name{traded === 1 ? '' : 's'} you traded within {data?.tradedWithin ?? 10} sessions of
          saving {traded === 1 ? 'is' : 'are'} not listed.
        </p>
      )}

      <form className={styles.add} onSubmit={add} aria-label="Add a passed setup" data-tour="passed-add">
        <input ref={tickerRef} className={`${p.input} ${styles.ticker}`} value={symbol} onChange={(e) => setSymbol(e.target.value)}
          placeholder="Ticker" autoComplete="off" spellCheck={false} aria-label="Ticker you passed on" />
        <label className={styles.day}>
          <span>passed on</span>
          <input className={`${p.input} ${styles.date}`} type="date" value={savedOn} max={etToday()}
            onChange={(e) => setSavedOn(e.target.value)} aria-label="Day you passed on it" />
        </label>
        <button type="submit" className={p.btn} disabled={busy || !symbol.trim()}>{busy ? 'Adding…' : 'Add'}</button>
        {!error && data && items.length === 0 && (
          <span className={styles.day} role="group" aria-label="Suggestions">
            <span>or start with</span>
            {SUGGESTED_NAMES.map((n) => (
              <button key={n} type="button" className={`${p.btn} ${p.ghost}`} aria-label={`Add ${n} to passed setups`}
                disabled={busy} onClick={() => addOne(n)}>{n}</button>
            ))}
          </span>
        )}
      </form>
      {message && <SaveFailed message={message} onDismiss={() => setMessage('')} />}
      <p className={`${p.note} ${styles.notice}`} role="status" data-passed-status="">{notice}</p>
    </section>
  )
}
