// app/src/components/chart/builder/inspect/DrawRulePanel.jsx
//
// ⭐⭐ G2 (2026-11-30) — DRAW WHAT YOU MEAN, THE PANEL (`drawRule.js` holds the method).
//
// The member picks bars of the chart this builder was opened over and marks each "this is a setup" or "not this one"
// (H5's own marks, kept on the definition). On "Propose a rule" the panel shows the rule, its conditions in words,
// and the ENGINE'S counts on this chart: the setups it catches, every one it misses (with H6's reason), the "not this
// one" bars it fires on, and every other bar it fires on. Refining is a press: mark a listed bar "not this one" or
// "this one too", or set a condition's measure aside; the proposal is re-made and re-checked.
// ⛔ Closed until opened: nothing is computed before. ⛔ Nothing is applied without "Use this rule".
import { useMemo, useState } from 'react'
import { useMarkCompute } from './markCompute'
import { barDate } from './expectations'
import { proposeRule, measureColumns, drawMarks, summaryLine, DRAW_STATE, EXTRA_LISTED, DRAW_MEASURES } from './drawRule'

const S = {
  box: { display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px', background: '#1a1b1f', borderRadius: 9 },
  hint: { fontSize: 11.5, color: '#93939a', margin: 0 },
  row: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', fontSize: 12, color: '#ededed' },
  list: { listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, color: '#ededed' },
  src: { fontFamily: 'monospace', fontSize: 11.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word', color: '#f8f7f3', margin: 0 },
  why: { margin: 0, paddingLeft: 12, listStyle: 'none', fontSize: 11.5, color: '#a9a59b', whiteSpace: 'pre' },
  refusal: { fontSize: 12, color: '#e8665a', margin: 0 },
  ok: { fontSize: 12, color: '#3fbf9a', margin: 0, fontWeight: 600 },
}

/**
 * @param {object} props
 * @param {object[]} props.bars        the chart's bars, oldest first
 * @param {string|null} props.sym
 * @param {string|null} props.tf
 * @param {object[]} props.marks        H5 marks
 * @param {string} props.output         the output the marks name (plot 1)
 * @param {(index: number, expect: boolean) => void} props.onMark
 * @param {(mark: object) => void} props.onRemoveMark
 * @param {(proposal: {source: string}) => void} props.onApply
 * @param {boolean} [props.replaces]    the editor already holds a formula the rule would replace
 */
export default function DrawRulePanel({ bars, sym, tf, marks, output = 'value', onMark, onRemoveMark, onApply,
  replaces = false, defaultOpen = false }) {
  const rows = useMemo(() => (Array.isArray(bars) ? bars : []), [bars])
  const [open, setOpen] = useState(!!defaultOpen)
  const [at, setAt] = useState(null)
  const [dateText, setDateText] = useState('')
  const [dateMiss, setDateMiss] = useState(false)
  const [asked, setAsked] = useState(false)
  const [exclude, setExclude] = useState([])
  const [applied, setApplied] = useState(null)
  const compute = useMarkCompute(open)
  const ctx = useMemo(() => ({ tf, symbol: { ticker: sym } }), [tf, sym])
  const columns = useMemo(() => (asked && typeof compute === 'function' && rows.length && sym && tf
    ? measureColumns(rows, compute, ctx) : null), [asked, compute, rows, ctx, sym, tf])
  const proposal = useMemo(() => (asked
    ? proposeRule({ bars: rows, marks, symbol: sym, tf, output, compute, exclude, columns })
    : null), [asked, rows, marks, sym, tf, output, compute, exclude, columns])
  const mine = useMemo(() => drawMarks(marks, { bars: rows, symbol: sym, tf, output }), [marks, rows, sym, tf, output])

  const newest = rows.length - 1
  const pick = at === null ? newest : Math.min(at, newest)
  const canMark = typeof onMark === 'function' && !!sym && !!tf && rows.length > 0
  const findByDate = () => {
    const want = dateText.trim()
    if (!want) return
    let hit = -1
    for (let i = rows.length - 1; i >= 0; i--) if (barDate(rows[i].t).startsWith(want)) { hit = i; break }
    setDateMiss(hit < 0)
    if (hit >= 0) setAt(hit)
  }
  const markHere = (index, expect) => { setApplied(null); onMark(index, expect) }
  const markedAt = (index) => {
    const bar = rows[index]
    return bar ? (marks || []).find((m) => m && m.symbol === sym && m.tf === tf && m.output === output
      && String(m.t) === String(bar.t)) || null : null
  }
  const pickedMark = rows.length ? markedAt(pick) : null

  return (
    <details data-testid="draw-rule" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>Draw what you mean: mark the bars, get the rule</summary>
      {open ? (
        <div style={S.box}>
          {!canMark ? (
            <p style={S.refusal} data-testid="draw-cannot-mark">
              {rows.length ? 'Marks are kept by symbol and timeframe, and this chart names no symbol or timeframe.'
                : 'This chart holds no bars to mark.'}
            </p>
          ) : (
            <>
              <p style={S.hint}>Pick a bar of this chart and say whether it is a setup you mean. Mark two or more; marking bars that are NOT setups helps too.</p>
              <div style={S.row} role="group" aria-label="Pick a bar">
                <input type="range" min={0} max={newest} value={pick} aria-label="Which bar" data-testid="draw-range"
                  onChange={(e) => setAt(Number(e.target.value))} />
                <input type="text" value={dateText} placeholder="or a date, e.g. 2026-03-05" aria-label="Bar date"
                  data-testid="draw-date" onChange={(e) => { setDateText(e.target.value); setDateMiss(false) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') findByDate() }} />
                <button type="button" data-testid="draw-date-go" onClick={findByDate}>Show</button>
                {dateMiss ? <span data-testid="draw-date-miss">This chart does not hold a bar on {dateText.trim()}.</span> : null}
              </div>
              <div style={S.row} role="group" aria-label="Mark this bar">
                <span data-testid="draw-picked">{barDate(rows[pick].t)} · close {rows[pick].c}</span>
                <button type="button" data-testid="draw-mark-setup" aria-pressed={!!pickedMark && pickedMark.expect === true}
                  onClick={() => markHere(pick, true)}>This is a setup</button>
                <button type="button" data-testid="draw-mark-not" aria-pressed={!!pickedMark && pickedMark.expect === false}
                  onClick={() => markHere(pick, false)}>Not this one</button>
              </div>
              <ul style={S.list} data-testid="draw-marks">
                {[...mine.setups, ...mine.notThese].map(({ mark }) => (
                  <li key={`${mark.t}|${mark.expect}`} data-testid="draw-mark-row" data-expect={String(mark.expect)}>
                    {barDate(mark.t)}: {mark.expect ? 'a setup' : 'not this one'}{' '}
                    {onRemoveMark ? <button type="button" aria-label={`Remove the mark on ${barDate(mark.t)}`}
                      onClick={() => { setApplied(null); onRemoveMark(mark) }}>Remove</button> : null}
                  </li>
                ))}
                {mine.leftOut.map(({ mark, reason }) => (
                  <li key={`out|${mark.symbol}|${mark.tf}|${mark.t}`} data-testid="draw-mark-left-out">
                    {barDate(mark.t)}: not used here, {reason}.
                  </li>
                ))}
              </ul>
              <div style={S.row}>
                <button type="button" data-testid="draw-propose" onClick={() => { setAsked(true); setApplied(null) }}>
                  {asked ? 'Propose again' : 'Propose a rule'}
                </button>
              </div>
            </>
          )}
          {proposal && proposal.state === DRAW_STATE.LOADING ? <p style={S.hint} data-testid="draw-loading">{proposal.message}</p> : null}
          {proposal && proposal.state === DRAW_STATE.REFUSED ? (
            <p style={S.refusal} data-testid="draw-refusal" data-code={proposal.code}>{proposal.message}</p>
          ) : null}
          {proposal && proposal.state === DRAW_STATE.PROPOSAL ? (
            <Proposal p={proposal} onMark={canMark ? markHere : null} replaces={replaces} applied={applied}
              onSetAside={(id) => setExclude((x) => (x.includes(id) ? x : [...x, id]))}
              onRestore={() => setExclude([])}
              onApply={typeof onApply === 'function' ? () => { onApply({ source: proposal.source }); setApplied(proposal.source) } : null} />
          ) : null}
        </div>
      ) : null}
    </details>
  )
}

function Proposal({ p, onMark, onSetAside, onRestore, onApply, replaces, applied }) {
  const c = p.check
  const extraShown = c.extra.slice(0, EXTRA_LISTED)
  const labelOf = (id) => (DRAW_MEASURES.find((m) => m.id === id) || {}).label || id
  return (
    <section data-testid="draw-proposal" aria-label="The proposed rule">
      {c.exact ? <p style={S.ok} data-testid="draw-exact">On this chart it fires on exactly the bars you marked as setups, checked by the engine.</p> : null}
      <p style={S.hint} data-testid="draw-summary">{summaryLine(p)} Counted by the engine on this chart&apos;s bars.</p>
      <ul style={S.list} data-testid="draw-clauses">
        {p.clauses.map((cl, k) => (
          <li key={`${cl.id}${cl.op}`} data-testid="draw-clause">
            {p.words[k]}{' '}
            <button type="button" data-testid="draw-set-aside" onClick={() => onSetAside(cl.id)}>Don&apos;t use this measure</button>
          </li>
        ))}
      </ul>
      {p.exclude.length ? (
        <p style={S.hint} data-testid="draw-set-aside-list">Set aside: {p.exclude.map(labelOf).join('; ')}.{' '}
          <button type="button" onClick={onRestore}>Use them again</button></p>
      ) : null}
      <p style={S.src} data-testid="draw-source">{p.source}</p>
      {c.misses.length ? (
        <>
          <p style={S.hint}>Setups it misses:</p>
          <ul style={S.list} data-testid="draw-misses">
            {c.misses.map((m) => (
              <li key={m.index} data-testid="draw-miss">{m.date}: {m.reason}.
                {m.lines.length ? <ul style={S.why}>{m.lines.map((l, k) => <li key={k}>{l}</li>)}</ul> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {c.wrongNots.length ? (
        <>
          <p style={S.hint}>&quot;Not this one&quot; bars it still fires on:</p>
          <ul style={S.list} data-testid="draw-wrong-nots">
            {c.wrongNots.map((m) => <li key={m.index} data-testid="draw-wrong-not">{m.date}</li>)}
          </ul>
        </>
      ) : null}
      {c.extra.length ? (
        <>
          <p style={S.hint}>Other bars it fires on (newest first){c.extra.length > extraShown.length ? `, ${extraShown.length} of ${c.extra.length} listed` : ''}:</p>
          <ul style={S.list} data-testid="draw-extra">
            {extraShown.map((x) => (
              <li key={x.index} data-testid="draw-extra-row">{x.date}{' '}
                {onMark ? (
                  <>
                    <button type="button" data-testid="draw-extra-not" onClick={() => onMark(x.index, false)}>Not this one</button>{' '}
                    <button type="button" data-testid="draw-extra-setup" onClick={() => onMark(x.index, true)}>This one too</button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {onApply ? (
        <div style={S.row}>
          <button type="button" data-testid="draw-apply" onClick={onApply}>Use this rule</button>
          {replaces ? <span style={S.hint}>It replaces the formula in the editor.</span> : null}
          {applied === p.source ? <span style={S.hint} data-testid="draw-applied">In the editor. Your marks keep checking it on every change.</span> : null}
        </div>
      ) : null}
    </section>
  )
}
