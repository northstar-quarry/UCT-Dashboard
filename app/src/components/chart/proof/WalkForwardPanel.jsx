// app/src/components/chart/proof/WalkForwardPanel.jsx
//
// ⭐⭐ G9 — "Search for a better setting, tested out of sample", inside the G8 panel (same lazy chunk, same places:
// the legend's About page and the Create Indicator dock). Closed until opened; nothing is made or computed until the
// member presses Search, and Cancel stops it before the next combination. The rules are `walkForward.js`; this file
// only shows them. Keep is the G8/H12 Keep path (one step of the draft, Undo takes it back).
//
// ⛔ The verdict sentence leads, every rate is printed beside its base rate (`rateText`), and a period with too few
// signals reads "too few", never a number.
import { useEffect, useRef, useState } from 'react'
import { proofOf } from '../engine/proofBadges'
import { loadMarkCompute } from '../builder/inspect/markCompute'
import { rateText, HORIZONS } from './backtestBaseRate'
import { parseGridValues, runSearch, ordinal, MAX_COMBOS, FOLDS, HORIZON, SEARCH, VERDICT, FOLD_STATUS } from './walkForward'
import { FIT_BOX, FIT_TABLE, FIT_CELL } from './phoneFit'

const S = {
  box: { marginTop: 8, padding: '6px 8px', borderRadius: 6, background: 'rgba(255,255,255,0.03)', ...FIT_BOX },
  summary: { cursor: 'pointer', fontWeight: 600 },
  note: { margin: '4px 0', opacity: 0.85 },
  warn: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-warning, #f0b429)', background: 'rgba(240, 180, 41, 0.10)' },
  good: { margin: '4px 0', padding: '4px 6px', borderLeft: '2px solid var(--color-success, #3ecf8e)', background: 'rgba(62, 207, 142, 0.08)' },
  form: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', margin: '6px 0' },
  input: { flex: '1 1 110px', minWidth: 0, padding: '3px 6px', fontSize: 11.5, background: 'rgba(0,0,0,0.25)', color: 'inherit', border: '1px solid rgba(255,255,255,0.15)', borderRadius: 4 },
  button: { padding: '3px 10px', fontSize: 11.5, borderRadius: 4, border: '1px solid rgba(201,168,76,0.6)', background: 'transparent', color: 'inherit', cursor: 'pointer' },
  table: { width: '100%', borderCollapse: 'collapse', marginTop: 6, fontSize: 11, ...FIT_TABLE },
  th: { textAlign: 'left', fontWeight: 600, padding: '2px 4px', borderBottom: '1px solid rgba(255,255,255,0.1)', ...FIT_CELL },
  td: { padding: '2px 4px', verticalAlign: 'top', borderBottom: '1px solid rgba(255,255,255,0.05)', ...FIT_CELL },
}

function Cell({ cell, rank, of }) {
  if (cell.status === FOLD_STATUS.TOO_FEW) return <span data-wf-cell="too-few">{cell.reason}</span>
  return (
    <span data-wf-cell="ok">
      {rateText('rose', cell.signal, cell.base)}; {ordinal(rank)} of {of}
    </span>
  )
}

/**
 * @param {object} props
 * @param {object} props.state the authoring state (the indicator as it is now)
 * @param {object[]} props.settings `settingsOf(state.working)`
 * @param {Function} props.readBars `() => bars`, read at Search
 * @param {Function} [props.compute] `computeHeadless` (tests); loaded on demand otherwise
 * @param {Function} [props.onKeep] `(row, compared) => {ok, message}` (the dock only)
 */
export default function WalkForwardPanel({ state, settings, readBars, compute = null, tf = null, sym = null, onKeep = null, busy = false }) {
  const [open, setOpen] = useState(false)
  const [firstId, setFirstId] = useState('')
  const [secondId, setSecondId] = useState('')
  const [firstText, setFirstText] = useState('')
  const [secondText, setSecondText] = useState('')
  const [horizon, setHorizon] = useState(HORIZON)
  const [problem, setProblem] = useState(null)
  const [run, setRun] = useState(null)
  const [kept, setKept] = useState(null)
  const token = useRef(0)
  useEffect(() => () => { token.current += 1 }, [])

  const first = settings.find((s) => s.id === firstId) || (settings.length === 1 ? settings[0] : null)
  const second = settings.find((s) => s.id === secondId && (!first || s.id !== first.id)) || null

  const search = () => {
    setKept(null)
    if (!first) { setProblem('Pick the setting to search.'); return }
    const picks = []
    for (const [setting, text] of [[first, firstText], [second, secondText]]) {
      if (!setting) continue
      const parsed = parseGridValues(text)
      if (parsed.refusal) { setProblem(`${setting.caption}: ${parsed.refusal}`); return }
      picks.push({ setting, values: parsed.values })
    }
    setProblem(null)
    const id = (token.current += 1)
    const bars = (readBars && readBars()) || []
    setRun({ state: 'running', done: 0, total: 0 })
    Promise.resolve(compute || loadMarkCompute()).then((fn) => runSearch({
      state, picks, bars, compute: fn, proofOf, horizon,
      ctx: { ...(tf ? { tf } : {}), ...(sym ? { symbol: { ticker: sym } } : {}) },
      gateCtx: { ...(tf ? { tf } : {}), ...(sym ? { symbol: sym } : {}) },
      isCancelled: () => token.current !== id,
      onProgress: (done, total) => { if (token.current === id) setRun({ state: 'running', done, total }) },
    })).then((out) => {
      if (token.current !== id) return
      if (out.status === SEARCH.CANCELLED) setRun({ state: 'cancelled' })
      else setRun({ state: 'done', out })
    }).catch(() => { if (token.current === id) setRun({ state: 'failed' }) })
  }
  const cancel = () => { token.current += 1; setRun({ state: 'cancelled' }) }

  const keep = (row, total) => {
    const out = onKeep ? onKeep(row, [`${total} settings tested walk-forward`]) : null
    if (out && out.ok) { setRun(null); setKept(out.message || null); setProblem(null) }
    else setProblem((out && out.message) || 'That setting could not be kept.')
  }

  const running = run && run.state === 'running'
  const out = run && run.state === 'done' ? run.out : null
  const result = out && out.status === SEARCH.DONE ? out.result : null
  const rowsById = result ? new Map(out.rows.map((r) => [r.id, r])) : null
  const verdictStyle = result && result.verdict.kind === VERDICT.HELD ? S.good : S.warn

  return (
    <details style={S.box} data-walk-forward="" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary style={S.summary}>Search for a better setting, tested out of sample</summary>
      {!open ? null : (
        <>
          <p style={S.note}>
            Up to {MAX_COMBOS} combinations of one or two settings. The chart's history is split into {FOLDS} periods in
            order: a setting is picked on one period and scored on the next, which it has not seen.
          </p>
          <form style={S.form} onSubmit={(e) => { e.preventDefault(); if (!running) search() }}>
            {settings.length > 1 ? (
              <select aria-label="First setting to search" value={firstId} style={S.input} onChange={(e) => setFirstId(e.target.value)}>
                <option value="">Pick a setting</option>
                {settings.map((s) => <option key={s.id} value={s.id}>{s.caption} ({s.role} {s.value})</option>)}
              </select>
            ) : <span>{settings[0].caption} ({settings[0].role} {settings[0].value})</span>}
            <input type="text" aria-label="Values for the first setting" placeholder="10 to 50 step 10" value={firstText}
              style={S.input} autoComplete="off" spellCheck={false} onChange={(e) => setFirstText(e.target.value)} />
          </form>
          {settings.length > 1 ? (
            <div style={S.form}>
              <select aria-label="Second setting to search" value={secondId} style={S.input} onChange={(e) => setSecondId(e.target.value)}>
                <option value="">No second setting</option>
                {settings.filter((s) => !first || s.id !== first.id).map((s) => <option key={s.id} value={s.id}>{s.caption} ({s.role} {s.value})</option>)}
              </select>
              {second ? (
                <input type="text" aria-label="Values for the second setting" placeholder="1, 2, 3" value={secondText}
                  style={S.input} autoComplete="off" spellCheck={false} onChange={(e) => setSecondText(e.target.value)} />
              ) : null}
            </div>
          ) : null}
          <div style={S.form}>
            <label>
              Scored{' '}
              <select aria-label="Bars after each signal" value={horizon} onChange={(e) => setHorizon(Number(e.target.value))}>
                {HORIZONS.map((h) => <option key={h} value={h}>{h}</option>)}
              </select>{' '}bars after each signal
            </label>
            {running
              ? <button type="button" style={S.button} onClick={cancel}>Cancel</button>
              : <button type="button" style={S.button} disabled={busy} onClick={search}>Search</button>}
          </div>
          {problem ? <p style={S.warn} role="alert" data-wf-problem="">{problem}</p> : null}
          {kept ? <p style={S.note} role="status" data-wf-kept="">{kept}</p> : null}
          {running ? <p style={S.note} data-wf-running="">Testing {run.done} of {run.total || '...'} settings on this chart's bars...</p> : null}
          {run && run.state === 'cancelled' ? <p style={S.note} data-wf-cancelled="">Search cancelled. Nothing was kept.</p> : null}
          {run && run.state === 'failed' ? <p style={S.note} data-wf-refused="">Not computed here: the check could not be loaded.</p> : null}
          {out && out.status === SEARCH.REFUSED ? <p style={S.warn} data-wf-refused="">Not searched: {out.reason}</p> : null}
          {out && out.status === SEARCH.WITHHELD ? <p style={S.warn} data-wf-withheld="">{out.why}</p> : null}
          {result ? (
            <div data-wf-result="" data-wf-verdict={result.verdict.kind}>
              <p style={verdictStyle} data-wf-sentence="">{result.verdict.sentence}</p>
              {out.trust !== 'trusted' ? <p style={S.warn}>{out.why}</p> : null}
              {result.verdict.lines.map((l) => <p key={l} style={S.note} data-wf-step="">{l}</p>)}
              <table style={S.table} aria-label="Walk-forward: each setting's result in each fold">
                <thead>
                  <tr>
                    <th style={S.th} scope="col">Setting</th>
                    {result.folds.map((f) => <th key={f.index} style={S.th} scope="col">{f.label}</th>)}
                    {onKeep ? <th style={S.th} scope="col" aria-label="Keep" /> : null}
                  </tr>
                </thead>
                <tbody>
                  {result.combos.map((c) => {
                    const row = rowsById.get(c.id)
                    return (
                      <tr key={c.id} data-wf-combo={c.id} data-wf-held={result.verdict.heldId === c.id ? 'yes' : undefined}>
                        <td style={S.td}>{c.label}{result.verdict.heldId === c.id ? ' (held up)' : ''}</td>
                        {c.perFold.map((cell, f) => <td key={f} style={S.td}><Cell cell={cell} rank={c.ranks[f]} of={c.rankOf[f]} /></td>)}
                        {onKeep ? (
                          <td style={S.td}>
                            {row && row.status === 'ready' ? (
                              <button type="button" style={S.button} disabled={busy} data-wf-keep={c.id}
                                onClick={() => keep(row, result.combos.length)}>Keep</button>
                            ) : null}
                          </td>
                        ) : null}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              {out.rows.filter((r) => r.status === 'refused').map((r) => (
                <p key={r.id} style={S.note} data-wf-not-tried="">Not tried: {r.label}. {r.reason}</p>
              ))}
              <p style={S.note}>
                Each cell reads only that period's bars: the share of signals that rose {result.horizon} bars later, beside
                the same measure on every bar, then its rank among the settings with at least {result.minSignals} signals there.
              </p>
            </div>
          ) : null}
        </>
      )}
    </details>
  )
}
