// ⭐⭐ (2026-12-27) LOOK INSIDE A BAR: the Code tab's reading of what a JavaScript indicator did on one bar.
//
// It runs the code AS TYPED (not the applied indicator) on the chart's bars and shows, for the bar the member picks:
// every output's value there or why there is none, every series the program named with `bar.set`, and the notes the
// program wrote with `bar.log(...)`. A program that stops says where it stopped and what it had logged by then.
//
// Nothing runs until the member opens it. Open, it follows the text (a pause in typing reads it again) and keeps the
// bar that was picked. The run is the dock's (`inspect/jsInspection.js`), which says what it cannot supply.
import { useEffect, useMemo, useRef, useState } from 'react'
import { readJsBar, logList, LOG_PAGE } from '../inspect/jsInspection'
import { barWhen, isIntraday } from '../inspect/barTime'
import { JS_CHECK_MS } from './scriptCodeWords'
import styles from './IndicatorStudio.module.css'

const LOOK_WORDS = Object.freeze({
  title: 'Look inside a bar',
  hint: 'Your code as typed, run on this chart: what each output and each bar.set series holds on one bar, and your bar.log notes.',
  running: 'Running your code on this chart…',
  noBars: 'There are no bars loaded to run on.',
  noLogs: 'No bar.log notes on this bar.',
  logHow: 'Write bar.log(\'label\', value) in compute to leave a note on each bar.',
})

export default function ScriptInspect({ text, look, tf = 'D' }) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState({ status: 'idle', result: null, of: null })
  const [index, setIndex] = useState(null)             // null: the newest bar (or the bar a stopped run reached)
  const [allLogs, setAllLogs] = useState(false)
  const runId = useRef(0)

  useEffect(() => {
    if (!open || typeof look !== 'function') return undefined
    const id = runId.current + 1
    runId.current = id
    let live = true
    const timer = setTimeout(() => {
      setState((s) => ({ ...s, status: 'running' }))
      Promise.resolve().then(() => look(text))
        .then((result) => { if (live && runId.current === id) setState({ status: 'done', result, of: text }) })
        .catch((e) => { if (live && runId.current === id) setState({ status: 'done', of: text, result: { ok: false, error: { message: String((e && e.message) || e), line: null }, bars: [], logs: {}, logsDropped: 0, stoppedAt: null } }) })
    }, state.result ? JS_CHECK_MS * 2 : 0)
    return () => { live = false; clearTimeout(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads again when the panel opens or the text changes; `state.result` only chooses the pause
  }, [open, text, look])

  const result = state.result
  const bars = useMemo(() => (result && Array.isArray(result.bars) ? result.bars : []), [result])
  const last = bars.length - 1
  const home = result && !result.ok && Number.isInteger(result.stoppedAt) ? Math.min(result.stoppedAt, last) : last
  const at = index === null ? home : Math.max(0, Math.min(last, index))
  const intraday = isIntraday(tf)
  const dateOf = (i) => barWhen(bars[i], intraday) || `bar ${i + 1}`
  const bar = useMemo(() => (result ? readJsBar(result, at, { dateOf: (i) => barWhen(bars[i], intraday) }) : { values: [], logs: [] }), [result, at, bars, intraday])
  const logged = useMemo(() => logList(result), [result])
  const stoppedLogs = result && !result.ok && Array.isArray(result.logs[at]) ? result.logs[at] : []
  const lines = result && result.ok ? bar.logs : stoppedLogs
  const stale = result && state.of !== text

  return (
    <details className={styles.support} data-testid="create-indicator-js-inspect" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{LOOK_WORDS.title}</summary>
      <p className={styles.replyNote}>{LOOK_WORDS.hint}</p>
      {open && (
        <div className={styles.lookBody}>
          {state.status === 'running' && !result && <p className={styles.replyNote} role="status" data-testid="create-indicator-js-inspect-running">{LOOK_WORDS.running}</p>}
          {result && !bars.length && <p className={styles.replyNote} data-testid="create-indicator-js-inspect-nobars">{LOOK_WORDS.noBars}</p>}

          {result && !result.ok && (
            <p className={styles.replyNote} role="alert" data-testid="create-indicator-js-inspect-stopped">
              {Number.isInteger(result.stoppedAt) && bars.length ? `It stopped on ${dateOf(Math.min(result.stoppedAt, last))}: ` : 'It did not run: '}
              {result.error.message}{Number.isInteger(result.error.line) ? ` (line ${result.error.line})` : ''}
            </p>
          )}

          {result && bars.length > 0 && (
            <div className={styles.lookPicker}>
              <button type="button" className={styles.lookStep} aria-label="Earlier bar" disabled={at <= 0}
                data-testid="create-indicator-js-inspect-prev" onClick={() => setIndex(at - 1)}>◀</button>
              <input type="range" className={styles.lookRange} min={0} max={last} value={at} aria-label="Which bar"
                data-testid="create-indicator-js-inspect-range" onChange={(e) => setIndex(Number(e.target.value))} />
              <button type="button" className={styles.lookStep} aria-label="Later bar" disabled={at >= last}
                data-testid="create-indicator-js-inspect-next" onClick={() => setIndex(at + 1)}>▶</button>
              <span className={styles.lookWhen} data-testid="create-indicator-js-inspect-when">
                {dateOf(at)}{at === last ? ' (latest)' : ''}{stale || state.status === 'running' ? ' · reading your change…' : ''}
              </span>
            </div>
          )}

          {result && result.ok && (
            <ul className={styles.lookRows} data-testid="create-indicator-js-inspect-values">
              {bar.values.map((v) => (
                <li key={`${v.kind}:${v.key || v.name}`} className={styles.lookRow} data-testid="create-indicator-js-inspect-value"
                  data-name={v.key || v.name} data-kind={v.kind} data-empty={v.empty ? 'true' : undefined}>
                  <span className={styles.lookName}>{v.name}</span>
                  <span className={styles.refDetail}>{v.kind === 'output' ? v.type : 'bar.set'}{v.offset ? `, drawn ${Math.abs(v.offset)} bars ${v.offset > 0 ? 'later' : 'earlier'}` : ''}</span>
                  {v.empty ? <span className={styles.refNote}>{v.empty}</span> : <span className={styles.lookValue}>{v.text}</span>}
                </li>
              ))}
            </ul>
          )}

          {result && bars.length > 0 && (
            <>
              {lines.length > 0 ? (
                <ul className={styles.lookLogs} data-testid="create-indicator-js-inspect-logs">
                  {lines.map((line, i) => <li key={`${i}:${line}`} className={styles.lookLog}>{line}</li>)}
                </ul>
              ) : (
                <p className={styles.refNote} data-testid="create-indicator-js-inspect-nologs">
                  {LOOK_WORDS.noLogs}{logged.length === 0 ? ` ${LOOK_WORDS.logHow}` : ''}
                </p>
              )}
              {logged.length > 0 && (
                <div data-testid="create-indicator-js-inspect-logged">
                  <p className={styles.refNote}>
                    {logged.length === 1 ? '1 bar has notes.' : `${logged.length} bars have notes.`}
                    {result.logsDropped > 0 ? ` ${result.logsDropped} more notes were not kept: a look keeps 20 a bar and 2,000 in all.` : ''}
                  </p>
                  <ul className={styles.lookLogs}>
                    {(allLogs ? logged : logged.slice(0, LOG_PAGE)).map((l) => (
                      <li key={l.index} className={styles.lookLog}>
                        <button type="button" className={styles.lookJump} data-testid="create-indicator-js-inspect-jump" data-index={l.index}
                          aria-current={l.index === at ? 'true' : undefined} onClick={() => setIndex(l.index)}>{dateOf(l.index)}</button>
                        {' '}{l.lines[0]}{l.lines.length > 1 ? ` (+${l.lines.length - 1})` : ''}
                      </li>
                    ))}
                  </ul>
                  {!allLogs && logged.length > LOG_PAGE && (
                    <button type="button" className={styles.linkBtn} data-testid="create-indicator-js-inspect-more"
                      onClick={() => setAllLogs(true)}>Show all {logged.length}</button>
                  )}
                </div>
              )}
            </>
          )}

          {result && result.ok && result.notes.map((n) => <p key={n} className={styles.replyNote} data-testid="create-indicator-js-inspect-note">{n}</p>)}
        </div>
      )}
    </details>
  )
}
