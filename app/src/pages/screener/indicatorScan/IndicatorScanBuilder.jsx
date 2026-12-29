// app/src/pages/screener/indicatorScan/IndicatorScanBuilder.jsx
//
// ⭐ (2026-12-12, plan item 4 UI) "SCAN WITH MY INDICATOR": pick one of my indicators, set it as I chart it, ask a
// question of its outputs, run it over symbols I choose, read the hits, misses and refusals by name, save it.
//
// The server answers ONE condition per run (`POST /scans/run`, a job on one worker thread, polled): several
// conditions are several runs, one after another, combined here with AND / OR (`scanConditions.combineRuns`), where
// a refusal is never read as a "no". A saved scan (`POST /scans`) holds every condition and its AND / OR, and the
// nightly run joins them per symbol by the same rule (`indicator_scan.combine`).
import { useEffect, useMemo, useRef, useState } from 'react'
import ConditionRow from './ConditionRow'
import ScanResults from './ScanResults'
import ScanSettingsForm from './ScanSettingsForm'
import { scanDefinition } from './builderModel'
import {
  newCondition, conditionProblem, toTest, describeCondition, combineRuns, changedSettings, fromTest,
  OP_AND, OP_OR, MAX_CONDITIONS, MAX_RUN_SYMBOLS, gateTitle,
} from './scanConditions'
import { runConditions, saveScan } from './indicatorScanApi'
import { parseSymbols } from './builderModel'
import styles from './IndicatorScan.module.css'
import Input from '../../../components/ui/Input'
import Radio from '../../../components/ui/Radio'
import Select from '../../../components/ui/Select'

function defaultUniverseKind(resultSymbols, lists) {
  if (resultSymbols && resultSymbols.length) return 'results'
  if (lists && lists.length) return 'list'
  return 'symbols'
}

/**
 * @param {object} props
 * @param {{defId: string, name: string, outputs: {key: string, label: string}[], definition: object|null}[]} props.indicators
 * @param {'loading'|'error'|'ready'} props.status
 * @param {string} [props.error]
 * @param {Function} [props.onRetry]
 * @param {string[]} [props.resultSymbols] the screener's loaded rows, in order
 * @param {{value: string, label: string}[]} [props.lists] the member's lists (`wl:<id>` / `flagged` / `tag:<colour>`)
 * @param {Function} [props.onSaved] `(scan) => void`
 * @param {Function} [props.onShowSaved] opens the saved scans
 * @param {Function} [props.onAddColumn] `({kind: 'value'|'condition', ...}) => {ok, why?}`; absent: no column door
 * @param {object} [props.initial] a saved scan to open (`{def_id, output, test, params, conditions?, op?}`)
 * @param {object} [props.api] `{fetcher, sleep, intervalMs, timeoutMs}` (tests)
 */
export default function IndicatorScanBuilder({
  indicators, status, error, onRetry, resultSymbols = [], lists = [], onSaved, onShowSaved, onAddColumn,
  initial = null, api = {},
}) {
  const [defId, setDefId] = useState(initial ? initial.def_id : '')
  const [values, setValues] = useState(initial && initial.params ? { ...initial.params } : {})
  const [conds, setConds] = useState(() => {
    if (!initial) return []
    const saved = Array.isArray(initial.conditions) && initial.conditions.length
      ? initial.conditions : [{ output: initial.output, test: initial.test }]
    return saved.map((c) => fromTest(c.output, c.test))
  })
  const [op, setOp] = useState(initial && initial.op === OP_OR ? OP_OR : OP_AND)
  const [uKind, setUKind] = useState(() => defaultUniverseKind(resultSymbols, lists))
  const [pickedList, setListId] = useState('')
  // the lists can arrive after the builder opens: the first one is chosen until the member picks
  const listId = pickedList || (lists[0] ? lists[0].value : '')
  const [typed, setTyped] = useState('')
  const [asked, setAsked] = useState(false)
  const [run, setRun] = useState({ phase: 'idle' })
  const [saveName, setSaveName] = useState('')
  const [save, setSave] = useState({ phase: 'idle' })
  const [colMsg, setColMsg] = useState(null)
  const [valueCol, setValueCol] = useState('')
  const alive = useRef(true)
  const resultsShown = useRef(false)
  // (2026-12-29) SET ON MOUNT, not only cleared on unmount. The dev build mounts every component twice (StrictMode:
  // mount, unmount, mount on the SAME instance), so a flag that is only ever cleared stayed false for good: every run
  // was "cancelled" before its first poll and the builder sat on "Running…" with nothing to say.
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const indicator = useMemo(() => indicators.find((i) => i.defId === defId) || null, [indicators, defId])
  const def = useMemo(() => scanDefinition(indicator && indicator.definition), [indicator])
  const outputs = indicator ? indicator.outputs : []
  // the value column's output: the member's pick, else the first output (an opened saved scan's list may load late)
  const valueColKey = valueCol || (outputs[0] ? outputs[0].key : '')
  const labelOf = (k) => (outputs.find((o) => o.key === k) || { label: k }).label

  // a newly picked indicator starts with one condition on its first output, at its defaults
  const pick = (id) => {
    setDefId(id)
    const ind = indicators.find((i) => i.defId === id)
    const first = ind && ind.outputs[0] ? ind.outputs[0].key : ''
    setValues({})
    setConds(id ? [newCondition(first)] : [])
    setRun({ phase: 'idle' })
    setSave({ phase: 'idle' })
    setColMsg(null)
    setValueCol(first)
    setAsked(false)
  }

  useEffect(() => {
    if (run.phase === 'done' && !resultsShown.current) {
      resultsShown.current = true
      const h = typeof document !== 'undefined' && document.getElementById('indicator-scan-results-h')
      if (h && h.focus) h.focus()
    }
    if (run.phase !== 'done') resultsShown.current = false
  }, [run.phase])

  const params = useMemo(() => changedSettings(def, values), [def, values])
  const universe = useMemo(() => {
    if (uKind === 'list') return { kind: 'list', listId }
    if (uKind === 'results') return { kind: 'symbols', symbols: resultSymbols.slice(0, MAX_RUN_SYMBOLS) }
    return { kind: 'symbols', symbols: parseSymbols(typed) }
  }, [uKind, listId, resultSymbols, typed])
  const universeProblem = (() => {
    if (uKind === 'list') return listId ? null : 'Choose one of your lists.'
    if (!universe.symbols.length) return uKind === 'results' ? 'The screener has no loaded rows to scan.' : 'Type at least one symbol.'
    if (uKind === 'symbols' && universe.symbols.length > MAX_RUN_SYMBOLS) {
      return `A run takes at most ${MAX_RUN_SYMBOLS} symbols; you typed ${universe.symbols.length}.`
    }
    return null
  })()
  const condProblems = conds.map(conditionProblem)
  const ready = !!indicator && conds.length > 0 && condProblems.every((p) => !p) && !universeProblem
  const running = run.phase === 'running'

  const doRun = async () => {
    setAsked(true)
    if (!ready || running) return
    const items = conds.map((c) => ({ defId, output: c.output, test: toTest(c), params }))
    const labels = conds.map((c) => describeCondition(c, labelOf))
    const reads = conds.map((c) => ({ label: labelOf(c.output), kind: c.kind }))
    setRun({ phase: 'running', i: 0, n: items.length })
    const got = await runConditions(items, universe, {
      ...api,
      cancelled: () => !alive.current,
      onProgress: (i, n) => { if (alive.current) setRun({ phase: 'running', i, n }) },
    })
    if (!alive.current) return
    if (!got.ok) {
      setRun({ phase: 'refused', index: got.index, gate: got.gate, why: got.why, labels })
      return
    }
    const rec = got.runs[0] && got.runs[0].universe
    const uLabel = uKind === 'results' ? 'the screener results'
      : (rec && rec.label) || (uKind === 'list' ? (lists.find((l) => l.value === listId) || {}).label : 'the symbols you typed')
    setRun({ phase: 'done', combined: combineRuns(got.runs.map((r) => r.result), op), labels, reads, universeLabel: uLabel || null })
  }

  const doSave = async () => {
    setAsked(true)
    if (!conds.length || condProblems.some(Boolean)) return
    setSave({ phase: 'saving' })
    const got = await saveScan({ defId, conditions: conds.map((c) => ({ output: c.output, test: toTest(c) })), op,
      params, name: saveName }, { fetcher: api.fetcher })
    if (!alive.current) return
    if (!got.ok) { setSave({ phase: 'refused', gate: got.gate, why: got.why }); return }
    setSave({ phase: 'saved' })
    if (onSaved) onSaved(got.scan)
  }

  const addColumn = (spec) => {
    const got = onAddColumn(spec)
    setColMsg(got && got.ok ? { ok: true, text: got.text || 'Added to the screener columns.' } : { ok: false, text: (got && got.why) || 'The column could not be added.' })
  }

  if (status === 'loading') {
    return <p className={styles.muted} role="status" data-testid="scan-builder-loading">Loading your indicators…</p>
  }
  if (status === 'error') {
    return (
      <div className={styles.error} role="alert" data-testid="scan-builder-error">
        <span>Your indicators could not be loaded. {error}</span>
        {onRetry && <button type="button" className={styles.btn} onClick={onRetry}>Retry</button>}
      </div>
    )
  }
  if (!indicators.length) {
    return (
      <div className={styles.empty} data-testid="scan-builder-empty">
        <p>You have no saved indicators yet.</p>
        <p className={styles.muted}>Make one on a chart (Indicators, then Create indicator) or install one from the library, then come back to scan with it.</p>
      </div>
    )
  }

  return (
    <div className={styles.builder} data-testid="scan-builder">
      <section className={styles.section} aria-labelledby="isb-indicator-h">
        <h3 id="isb-indicator-h" className={styles.h3}>1. Indicator</h3>
        <label className={styles.field}>
          <span className={styles.fieldLabel}>My indicator</span>
          <Select className={styles.select} value={defId} onChange={(e) => pick(e.target.value)}
            data-testid="scan-indicator-select">
            <option value="">Choose an indicator…</option>
            {indicators.map((i) => <option key={i.defId} value={i.defId}>{i.name}</option>)}
          </Select>
        </label>
        {initial && !indicator && <p className={styles.problem} role="alert">The indicator of this saved scan is not one of your indicators any more.</p>}
      </section>

      {indicator && (
        <>
          <details className={styles.section} open={Object.keys(params).length > 0 || undefined}>
            <summary className={styles.summaryToggle}>
              2. Settings{Object.keys(params).length ? ` · ${Object.keys(params).length} changed` : ' · defaults'}
            </summary>
            {def ? <ScanSettingsForm def={def} values={values} onChange={setValues} />
              : <p className={styles.muted}>This indicator&apos;s settings could not be read; it runs at its defaults.</p>}
            {Object.keys(params).length > 0 && (
              <button type="button" className={styles.linkBtn} onClick={() => setValues({})}>Reset to defaults</button>
            )}
          </details>

          <section className={styles.section} aria-labelledby="isb-conditions-h">
            <h3 id="isb-conditions-h" className={styles.h3}>3. Conditions</h3>
            {conds.length > 1 && (
              <div role="radiogroup" aria-label="Combine the conditions" className={styles.segment}>
                {[[OP_AND, 'All conditions (AND)'], [OP_OR, 'Any condition (OR)']].map(([v, l]) => (
                  <label key={v} className={`${styles.segBtn} ${op === v ? styles.segOn : ''}`}>
                    <Radio name="isb-op" value={v} checked={op === v} onChange={() => setOp(v)} className={styles.srOnly} />
                    {l}
                  </label>
                ))}
              </div>
            )}
            {conds.map((c, i) => (
              <ConditionRow key={c.id} cond={c} index={i} outputs={outputs} showProblem={asked}
                onChange={(next) => setConds((cs) => cs.map((x) => (x.id === c.id ? next : x)))}
                onRemove={conds.length > 1 ? () => setConds((cs) => cs.filter((x) => x.id !== c.id)) : undefined} />
            ))}
            {conds.length < MAX_CONDITIONS && (
              <button type="button" className={styles.btn} data-testid="scan-add-condition"
                onClick={() => setConds((cs) => [...cs, newCondition(outputs[0] ? outputs[0].key : '')])}>
                Add a condition
              </button>
            )}
          </section>

          <section className={styles.section} aria-labelledby="isb-universe-h">
            <h3 id="isb-universe-h" className={styles.h3}>4. Symbols</h3>
            <div role="radiogroup" aria-label="Which symbols to scan" className={styles.segment}>
              {[['results', `Screener results${resultSymbols.length ? ` (${Math.min(resultSymbols.length, MAX_RUN_SYMBOLS)})` : ''}`],
                ['list', 'One of my lists'], ['symbols', 'Symbols I type']].map(([v, l]) => (
                <label key={v} className={`${styles.segBtn} ${uKind === v ? styles.segOn : ''}`}>
                  <Radio name="isb-universe" value={v} checked={uKind === v} onChange={() => setUKind(v)} className={styles.srOnly} />
                  {l}
                </label>
              ))}
            </div>
            {uKind === 'results' && resultSymbols.length > MAX_RUN_SYMBOLS && (
              <p className={styles.muted}>The first {MAX_RUN_SYMBOLS} loaded rows are scanned (a run takes at most {MAX_RUN_SYMBOLS}).</p>
            )}
            {uKind === 'list' && (lists.length ? (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>List</span>
                <Select className={styles.select} value={listId} onChange={(e) => setListId(e.target.value)}>
                  {lists.map((l) => <option key={l.value} value={l.value}>{l.label}</option>)}
                </Select>
              </label>
            ) : <p className={styles.muted}>You have no lists yet. Make a watchlist on Charts, or type symbols.</p>)}
            {uKind === 'symbols' && (
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Symbols (up to {MAX_RUN_SYMBOLS})</span>
                <textarea className={styles.textarea} rows={3} value={typed} placeholder="NVDA, AAPL, MSFT"
                  onChange={(e) => setTyped(e.target.value)} data-testid="scan-symbols-input" />
              </label>
            )}
            {asked && universeProblem && <p className={styles.problem} role="alert">{universeProblem}</p>}
          </section>

          <div className={styles.runBar}>
            <button type="button" className={`${styles.btn} ${styles.primary}`} onClick={doRun} disabled={running}
              data-testid="scan-run">
              {running ? 'Running…' : 'Run now'}
            </button>
            <p className={styles.muted} role="status" aria-live="polite" data-testid="scan-run-status">
              {running ? (run.n > 1 ? `Running condition ${run.i + 1} of ${run.n}…` : 'Running…') : ''}
            </p>
          </div>

          {run.phase === 'refused' && (
            <div className={styles.error} role="alert" data-testid="scan-run-refused">
              <p className={styles.refusalHead}>
                <b>{gateTitle(run.gate)}</b>{run.gate ? <> <code className={styles.code}>{run.gate}</code></> : null}
                {run.labels && run.labels.length > 1 && Number.isInteger(run.index) ? <> · condition {run.index + 1}: {run.labels[run.index]}</> : null}
              </p>
              <p className={styles.refusalWhy}>{run.why}</p>
              <button type="button" className={styles.btn} onClick={doRun}>Try again</button>
            </div>
          )}
          {run.phase === 'done' && (
            <ScanResults combined={run.combined} conditionLabels={run.labels} reads={run.reads} universeLabel={run.universeLabel} />
          )}

          <section className={styles.section} aria-labelledby="isb-save-h">
            <h3 id="isb-save-h" className={styles.h3}>Save</h3>
            {conds.length > 1 && (
              <p className={styles.muted} data-testid="scan-save-joined">
                Saved with all {conds.length} conditions, joined by {op === OP_OR ? 'OR' : 'AND'}.
              </p>
            )}
            <div className={styles.saveRow}>
              <label className={styles.field}>
                <span className={styles.fieldLabel}>Name (optional)</span>
                <Input type="text" className={styles.input} maxLength={80} value={saveName}
                  onChange={(e) => setSaveName(e.target.value)}
                  placeholder={conds.map((c) => describeCondition(c, labelOf)).join(op === OP_OR ? ' OR ' : ' AND ')} />
              </label>
              <button type="button" className={styles.btn} onClick={doSave} disabled={save.phase === 'saving'} data-testid="scan-save">
                {save.phase === 'saving' ? 'Saving…' : 'Save scan'}
              </button>
            </div>
            {save.phase === 'saved' && (
              <p className={styles.ok} role="status">
                Saved. It runs every night at 03:10 ET over the whole universe.
                {onShowSaved && <> <button type="button" className={styles.linkBtn} onClick={onShowSaved}>See saved scans</button></>}
              </p>
            )}
            {save.phase === 'refused' && (
              <div className={styles.error} role="alert" data-testid="scan-save-refused">
                <p className={styles.refusalHead}><b>{gateTitle(save.gate)}</b>{save.gate ? <> <code className={styles.code}>{save.gate}</code></> : null}</p>
                <p className={styles.refusalWhy}>{save.why}</p>
              </div>
            )}
          </section>

          {onAddColumn && (
            <section className={styles.section} aria-labelledby="isb-columns-h">
              <h3 id="isb-columns-h" className={styles.h3}>Screener columns</h3>
              <p className={styles.muted}>Show this indicator in the screener table at these settings, on the newest closed bar.</p>
              <div className={styles.saveRow}>
                <label className={styles.field}>
                  <span className={styles.fieldLabel}>Output</span>
                  <Select className={styles.select} value={valueColKey} onChange={(e) => setValueCol(e.target.value)}>
                    {outputs.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}
                  </Select>
                </label>
                <button type="button" className={styles.btn} data-testid="scan-add-value-column" disabled={!valueColKey}
                  onClick={() => addColumn({ kind: 'value', defId, output: valueColKey, params, label: labelOf(valueColKey) })}>
                  Add value column
                </button>
              </div>
              <ul className={styles.colList}>
                {conds.map((c, i) => (
                  <li key={c.id}>
                    <button type="button" className={styles.btn} disabled={!!condProblems[i]}
                      data-testid="scan-add-condition-column"
                      onClick={() => addColumn({ kind: 'condition', defId, output: c.output, test: toTest(c), params,
                        label: `${indicator.name}: ${describeCondition(c, labelOf)}` })}>
                      Add yes/no column: {describeCondition(c, labelOf)}
                    </button>
                  </li>
                ))}
              </ul>
              {colMsg && <p className={colMsg.ok ? styles.ok : styles.problem} role={colMsg.ok ? 'status' : 'alert'}>{colMsg.text}</p>}
            </section>
          )}
        </>
      )}
    </div>
  )
}
