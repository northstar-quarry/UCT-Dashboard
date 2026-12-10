// app/src/components/chart/builder/inspect/JsInspectBar.jsx
//
// ⭐ (2026-12-09) INSPECT A BAR FOR A JAVASCRIPT INDICATOR (`compute.kind === 'script'`, the QuickJS sandbox lane).
// Every output the script declares, with its value on one bar.
//
// ⛔ ONE RUN, WHEN THE MEMBER OPENS IT. The chart's own run is memoised inside the engine (`engine/scriptColumns.js`)
// under a key this reader cannot rebuild, so the script is run once here through the sandbox's own door
// (`engine/jsLane/jsSandbox.js::runScript`) on the SAME bars the chart computes on (`engineChart.bars`): an output
// with a look-back (a 50-bar average) needs the bars before the visible ones, so a run on fewer bars would print a
// value the chart does not draw. Moving to another bar only reads the columns already computed.
// ⛔ `bar.state` is ONE object the script keeps across bars, and the sandbox returns only its outputs, so its keys are
// not listed per bar (said in the limits line, not hidden).
import { useEffect, useMemo, useState } from 'react'
import { loadSandbox, runScript, ScriptLaneError, MAX_BARS } from '../../engine/jsLane/jsSandbox.js'
import { valueText } from './barInspection'
import { jsBarRows } from './jsBarRows'
import { barWhen } from './InspectBar'
import styles from './InspectBar.module.css'

const INTRADAY = new Set(['1', '5', '15', '30', '60'])

/**
 * @param {object} props
 * @param {string} props.source              the JavaScript indicator
 * @param {object[]} props.bars              the chart's bars, `{t, o, h, l, c, v}`, oldest first
 * @param {string|null} [props.tf]
 * @param {{index: number, n: number}|null} [props.clickedBar]  a bar clicked on the chart (`DockInsight`)
 * @param {Function} [props.load]            the sandbox loader (tests)
 */
export default function JsInspectBar({ source, bars, tf = null, clickedBar = null, load = loadSandbox }) {
  const list = Array.isArray(bars) ? bars : []
  // the sandbox reads at most MAX_BARS: the newest ones, as the chart's own check does (`jsScriptAnswer.checkJs`)
  const offset = Math.max(0, list.length - MAX_BARS)
  const [index, setIndex] = useState(null)             // null: the latest bar
  const [run, setRun] = useState({ status: 'reading', meta: null, columns: null, error: null })
  const [dateText, setDateText] = useState('')
  const [dateMiss, setDateMiss] = useState(false)
  const at = index === null ? list.length - 1 : Math.max(0, Math.min(list.length - 1, index))

  useEffect(() => {
    if (!list.length) return undefined
    let live = true
    setRun({ status: 'reading', meta: null, columns: null, error: null })
    Promise.resolve()
      .then(() => load())
      .then((Q) => {
        const r = runScript(Q, source, { bars: offset ? list.slice(offset) : list, data: {} })
        if (live) setRun({ status: 'done', meta: r.meta, columns: r.columns, error: null })
      })
      .catch((e) => {
        const error = e instanceof ScriptLaneError ? e.message : String((e && e.message) || e)
        if (live) setRun({ status: 'done', meta: null, columns: null, error })
      })
    return () => { live = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `list`/`offset` are `bars` made safe; `load` is the caller's stable door
  }, [source, bars])

  // a bar clicked on the chart becomes the bar read here (adjusted while rendering, not in an effect)
  const [seenClick, setSeenClick] = useState(null)
  if (clickedBar !== seenClick) {
    setSeenClick(clickedBar)
    if (clickedBar && Number.isInteger(clickedBar.index)) { setIndex(clickedBar.index); setDateMiss(false) }
  }

  const rows = useMemo(() => (run.meta ? jsBarRows(run.meta, run.columns, at - offset) : []), [run, at, offset])
  const intraday = INTRADAY.has(String(tf))
  const dateOf = (i) => barWhen(list[i], intraday)
  const findByDate = () => {
    const want = dateText.trim()
    if (!want) return
    let hit = -1
    for (let i = list.length - 1; i >= 0; i -= 1) if (String(list[i].t ?? '').startsWith(want)) { hit = i; break }
    setDateMiss(hit < 0)
    if (hit >= 0) setIndex(hit)
  }

  if (!list.length) return <p className={styles.note} data-testid="js-inspect-nobars">There are no bars loaded to read.</p>
  return (
    <section className={styles.inspect} data-testid="js-inspect" aria-label="Inspect a bar">
      <div className={styles.body}>
        <div className={styles.picker}>
          <button type="button" className={styles.step} aria-label="Earlier bar" disabled={at <= 0}
            data-testid="js-inspect-prev" onClick={() => setIndex(at - 1)}>◀</button>
          <input type="range" className={styles.range} min={0} max={list.length - 1} value={at}
            aria-label="Which bar" data-testid="js-inspect-range" onChange={(e) => setIndex(Number(e.target.value))} />
          <button type="button" className={styles.step} aria-label="Later bar" disabled={at >= list.length - 1}
            data-testid="js-inspect-next" onClick={() => setIndex(at + 1)}>▶</button>
          <span className={styles.when} data-testid="js-inspect-when" aria-live="polite">
            {dateOf(at)}{at === list.length - 1 ? ' (latest)' : ''}
          </span>
        </div>
        <div className={styles.picker} role="group" aria-label="Pick a bar by its date">
          <input type="text" className={styles.compareInput} value={dateText} placeholder="e.g. 2026-03-05" aria-label="Bar date"
            data-testid="js-inspect-date" onChange={(e) => { setDateText(e.target.value); setDateMiss(false) }}
            onKeyDown={(e) => { if (e.key === 'Enter') findByDate() }} />
          <button type="button" className={styles.step} style={{ width: 'auto', padding: '0 8px' }} data-testid="js-inspect-date-go"
            onClick={findByDate}>Show</button>
          {dateMiss ? <span className={styles.note} role="status" data-testid="js-inspect-date-miss">This chart does not hold a bar on {dateText.trim()}.</span> : null}
        </div>

        {run.status === 'reading' ? <p className={styles.note} role="status" data-testid="js-inspect-reading">Running the script on this chart…</p> : null}
        {run.error ? <p className={styles.note} role="alert" data-testid="js-inspect-refused">{run.error}</p> : null}
        {run.meta && rows.length === 0 ? (
          <p className={styles.note} data-testid="js-inspect-none">This script declares no outputs, so there is nothing to read on a bar.</p>
        ) : null}
        {run.meta && rows.length > 0 ? (
          at < offset ? (
            <p className={styles.note} data-testid="js-inspect-before">A script reads the newest {MAX_BARS} bars; this bar is older than those.</p>
          ) : (
            <ul className={styles.rows} data-testid="js-inspect-rows">
              {rows.map((r) => (
                <li key={r.key} className={styles.row} data-testid="js-inspect-row" data-key={r.key}>
                  <span className={styles.name}>{r.label}</span>
                  <span className={styles.lineText}>{r.kind}</span>
                  {r.kind === 'hline'
                    ? <span className={styles.value} data-testid="js-inspect-value">{r.level === null ? 'a level' : `level ${valueText(r.level)}`}</span>
                    : <span className={styles.value} data-testid="js-inspect-value">{r.value === null ? 'no value' : valueText(r.value)}</span>}
                </li>
              ))}
            </ul>
          )
        ) : null}
        {run.meta ? (
          <p className={styles.limits} data-testid="js-inspect-limits">
            Run with the script&rsquo;s default settings. A yes/no output reads 1 for yes and 0 for no.
            Values kept in <code>bar.state</code> are not listed: the script keeps one copy across bars, not one per bar.
          </p>
        ) : null}
      </div>
    </section>
  )
}
