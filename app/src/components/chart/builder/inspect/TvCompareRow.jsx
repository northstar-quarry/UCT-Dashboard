// app/src/components/chart/builder/inspect/TvCompareRow.jsx
//
// ⭐ H7 — COMPARE WITH TRADINGVIEW YOURSELF, on one row of Inspect a bar. The member pastes TradingView's value for
// this variable on the pinned bar; UCT answers agree or disagree by the one rule (`tvCompare.js`: equal to the
// precision TradingView shows). A disagreement is filed as a capture request (`POST /api/pine/tv-report`), marked as
// the member's own reading: it is never counted as a match, and the server judges the pair again before it files.
import { useState } from 'react'
import { sha256Hex } from '../../engine/ast/parse.js'
import { compareWithTv, compareWords } from './tvCompare'
import styles from './InspectBar.module.css'
import { failureDetail, readSuccessBody } from '../../../../lib/responseBody'

export const TV_REPORT_PATH = '/api/pine/tv-report'

/** The script's two source hashes (as written, and with LF line ends): the G10 identity of a runtime script. */
export function sourceShas(source) {
  const src = typeof source === 'string' ? source : ''
  return [...new Set([sha256Hex(src), sha256Hex(src.replace(/\r\n?/g, '\n'))])]
}

/** (TERM-033) the server took the report (its status) but its answer could not be read: filed, nothing more known */
export const FILED_BODY_UNREAD = Object.freeze({ filed: true, bodyUnread: true })

/** The real filing door. Answers the server's body, or throws with its sentence. The failure is decided by the status;
 *  an accepted report whose body cannot be read is `FILED_BODY_UNREAD`, never `null`. */
export async function fileTvReport(body) {
  const r = await fetch(TV_REPORT_PATH, {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  if (!r.ok) throw new Error((await failureDetail(r)) || 'It could not be filed. Try again.')
  const got = await readSuccessBody(r)
  return got.ok ? got.body : FILED_BODY_UNREAD
}

export default function TvCompare({ name, value, barTime, source, sym, tf, fileReport = fileTvReport }) {
  const [open, setOpen] = useState(false)
  const [text, setText] = useState('')
  const [answer, setAnswer] = useState(null)
  const [filing, setFiling] = useState({ state: 'idle', message: '' })

  const check = async (e) => {
    e.preventDefault()
    const got = compareWithTv(value, text)
    setAnswer(got)
    setFiling({ state: 'idle', message: '' })
    if (got.state !== 'disagree' || typeof fileReport !== 'function') return
    if (!sym || barTime === null || barTime === undefined) {
      setFiling({ state: 'failed', message: 'This chart names no symbol or bar time, so it cannot be filed from here.' })
      return
    }
    setFiling({ state: 'filing', message: '' })
    try {
      const out = await fileReport({
        shas: sourceShas(source), lane: 'runtime-on', symbol: String(sym), tf: String(tf || 'D'),
        barTime: String(barTime), name, uctValue: value, tvValue: text,
      })
      setFiling({ state: 'filed', message: out && out.filed === false ? 'You filed this one already.' : '' })
    } catch (err) {
      setFiling({ state: 'failed', message: String((err && err.message) || 'It could not be filed. Try again.') })
    }
  }

  if (!open) {
    return (
      <button type="button" className={styles.compareOpen} data-testid="tv-compare-open" onClick={() => setOpen(true)}>
        Compare with TradingView
      </button>
    )
  }
  return (
    <form className={styles.compare} data-testid="tv-compare" onSubmit={check}>
      <label className={styles.compareLabel}>
        <span>TradingView&rsquo;s value for {name} on this bar</span>
        <input className={styles.compareInput} inputMode="decimal" value={text} data-testid="tv-compare-input"
          onChange={(e) => { setText(e.target.value); setAnswer(null); setFiling({ state: 'idle', message: '' }) }} />
      </label>
      <button type="submit" className={styles.compareGo} data-testid="tv-compare-go" disabled={!text.trim()}>Compare</button>
      {answer ? (
        <p className={styles.compareAnswer} role="status" data-testid="tv-compare-answer" data-state={answer.state}>
          {compareWords(answer)}
        </p>
      ) : null}
      {filing.state === 'filing' ? <p className={styles.note} role="status">Filing it…</p> : null}
      {filing.state === 'filed' ? (
        <p className={styles.note} role="status" data-testid="tv-compare-filed">
          {filing.message || 'Filed for UCT to check against a TradingView capture of this script.'} It is your reading,
          so it is never counted as a match.
        </p>
      ) : null}
      {filing.state === 'failed' ? <p className={styles.note} role="alert" data-testid="tv-compare-failed">{filing.message}</p> : null}
    </form>
  )
}
