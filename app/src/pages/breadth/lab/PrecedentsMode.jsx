/**
 * Find precedents — "when else did this happen, and what followed?"
 *
 * The reader builds a condition from any measures (or starts from a preset, today's own
 * reading, or one of the ledger signals), and every session since 2008 is tested in the
 * browser. Results: the episodes (first day of each run), what the S&P did after them
 * against any day, the path lined up on day 0, and a table to pick episodes to compare.
 */
import { useEffect, useMemo, useState } from 'react'
import Input from '../../../components/ui/Input'
import Select from '../../../components/ui/Select'
import Checkbox from '../../../components/ui/Checkbox'
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { Card, sig } from '../signature/sigKit'
import { fmtDay } from '../signature/sigFormat'
import { EventStudies, SWR_OPTS } from '../analogues/AnaloguesTab'
import { EVENT_STUDIES_KEY } from '../analogues/analoguesFormat'
import { useChartChrome } from '../v2/BreadthChartsV2'
import useLabHistory from './useLabHistory'
import {
  HORIZONS, OPS, PRESETS, PRICE_KEY, MEASURE_BY_ID, alignedPaths, computeMeasures, episodes,
  evaluate, fmtMeasure, forwardReturn, indexDates, lastReading, likeTodayConditions, measureLabel, quantileOf,
  rawKeysFor, returnStats, baseRate, shareTrue, worstAfter,
} from './labMath'
import { pathOption, timelineOption } from './labCharts'
import { HorizonPick, LabChart, MeasureSelect, Signed, share } from './labUi'
import styles from './Lab.module.css'

const STORE_KEY = 'uct.breadthLab.precedents.v1'
const DEFAULT = { presetId: 'strongOversold', conditions: PRESETS[0].conditions, within: 0, gap: 20 }
const SMALL_SAMPLE = 15
const ROWS_FIRST = 12
const LIKE_TODAY_IDS = ['pct_above_50sma', 'sp_rsi14', 'vix']

function loadSaved() {
  try {
    const v = JSON.parse(localStorage.getItem(STORE_KEY) ?? 'null')
    if (v && Array.isArray(v.conditions) && v.conditions.every(c => MEASURE_BY_ID[c.measure])) {
      // a saved preset reopens as the preset is today (its thresholds can be retuned)
      const preset = PRESETS.find(p => p.id === v.presetId)
      return { ...DEFAULT, ...v, ...(preset ? { conditions: preset.conditions } : {}) }
    }
  } catch { /* fall through */ }
  return DEFAULT
}

export default function PrecedentsMode({ horizonKey, setHorizonKey, onCompare }) {
  const [study, setStudy] = useState(loadSaved)
  const [signal, setSignal] = useState(null)          // a ledger signal picked from the table: { key, label, dates }
  const { conditions, within, gap, presetId } = study

  useEffect(() => {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ conditions, within, gap, presetId })) } catch { /* private mode */ }
  }, [conditions, within, gap, presetId])

  const ids = useMemo(() => [...new Set([...conditions.map(c => c.measure), ...LIKE_TODAY_IDS])], [conditions])
  const hist = useLabHistory(rawKeysFor(ids))
  const measures = useMemo(() => computeMeasures(ids, hist.series), [ids, hist.series])
  const price = hist.series?.[PRICE_KEY] ?? null
  const n = hist.dates.length

  const events = useSWR(EVENT_STUDIES_KEY, jsonFetcher, SWR_OPTS)

  const idxs = useMemo(() => {
    if (!n) return []
    if (signal) return indexDates(hist.dates, signal.dates)
    return episodes(evaluate(conditions, measures, n, { within }), gap)
  }, [n, hist.dates, signal, conditions, measures, within, gap])

  // The table's picks belong to one result: a new set of episodes starts them over.
  const idxKey = idxs.join(',')
  const [sel, setSel] = useState({ key: '', picked: null, chosen: new Set(), all: false })
  const cur = sel.key === idxKey ? sel : { key: idxKey, picked: null, chosen: new Set(), all: false }
  const { picked, chosen, all } = cur
  const setPicked = fn => setSel({ ...cur, picked: typeof fn === 'function' ? fn(cur.picked) : fn })
  const setAll = fn => setSel({ ...cur, all: typeof fn === 'function' ? fn(cur.all) : fn })
  const setChosen = fn => setSel({ ...cur, chosen: fn(cur.chosen) })

  const horizon = HORIZONS.find(h => h.key === horizonKey) ?? HORIZONS[2]
  const stats = useMemo(() => HORIZONS.map(h => ({
    h,
    ep: returnStats(idxs.map(i => forwardReturn(price, i, h.sessions))),
    base: price ? baseRate(price, h.sessions) : null,
  })), [idxs, price])

  const aligned = useMemo(() => (price && idxs.length ? alignedPaths(price, idxs, 10, 60) : null), [price, idxs])
  const basePath = useMemo(() => {
    if (!price || !aligned) return null
    return aligned.offsets.map(k => (k <= 0 ? (k === 0 ? 0 : null) : baseRate(price, k).median))
  }, [price, aligned])

  const chrome = useChartChrome()
  const setConds = (next, extra = {}) => { setSignal(null); setStudy(s => ({ ...s, presetId: null, conditions: next, ...extra })) }
  const updateCond = (k, patch) => setConds(conditions.map((c, j) => (j === k ? { ...c, ...patch } : c)))
  const removeCond = k => setConds(conditions.filter((_, j) => j !== k))
  const addCond = () => setConds([...conditions, { measure: 'vix', op: 'above', value: 25 }])
  const applyPreset = p => { setSignal(null); setStudy(s => ({ ...s, presetId: p.id, conditions: p.conditions })) }
  const likeToday = () => {
    const conds = likeTodayConditions(measures, LIKE_TODAY_IDS)
    if (conds.length) { setSignal(null); setStudy(s => ({ ...s, presetId: 'likeToday', conditions: conds })) }
  }
  const signalChoices = (events.data?.events ?? []).filter(ev => ev.measurable_sessions > 0 && ev.dates?.length)
    .sort((x, y) => (x.occurrences ?? 0) - (y.occurrences ?? 0))
  const pickSignal = e => setSignal(prev => (prev?.key === e.key ? null : { key: e.key, label: e.label, dates: e.dates ?? [] }))

  const newestFirst = [...idxs].reverse()
  const rows = all ? newestFirst : newestFirst.slice(0, ROWS_FIRST)
  const toggleChosen = i => setChosen(prev => {
    const next = new Set(prev)
    if (next.has(i)) next.delete(i); else next.add(i)
    return next
  })
  const compareDates = () => {
    const base = chosen.size ? [...chosen] : newestFirst.slice(0, 5)
    onCompare(base.map(i => hist.dates[i]))
  }

  const ready = n > 0 && price
  return (
    <div className={styles.body} data-testid="lab-precedents">
      <Card>
        <div className={styles.builderHead}>
          <h2 className={styles.lead}>Start from</h2>
          <div className={styles.presets} role="group" aria-label="Start from">
            {PRESETS.map(p => (
              <button key={p.id} type="button" className={`${styles.preset} ${!signal && presetId === p.id ? styles.presetOn : ''}`}
                aria-pressed={!signal && presetId === p.id} onClick={() => applyPreset(p)} data-testid={`lab-preset-${p.id}`}>
                {p.label}
              </button>
            ))}
            <button type="button" className={`${styles.preset} ${!signal && presetId === 'likeToday' ? styles.presetOn : ''}`}
              aria-pressed={!signal && presetId === 'likeToday'} onClick={likeToday} disabled={!ready} data-testid="lab-preset-likeToday">
              Like today
            </button>
            {signalChoices.length > 0 && (
              <Select className={`${styles.select} ${styles.signalPick} ${signal ? styles.signalOn : ''}`} value={signal?.key ?? ''}
                aria-label="A ledger signal" data-testid="lab-signal-pick"
                onChange={e => { const ev = signalChoices.find(x => x.key === e.target.value); if (ev) pickSignal(ev); else setSignal(null) }}>
                <option value="">Ledger signal…</option>
                {signalChoices.map(ev => <option key={ev.key} value={ev.key}>{ev.label} · {ev.occurrences} times</option>)}
              </Select>
            )}
          </div>
        </div>

        {signal ? (
          <div className={styles.cond} data-testid="lab-signal-cond">
            <span className={styles.condMeta}>Every firing of</span>
            <b>{signal.label}</b>
            <span className={styles.condMeta}>· from the ledger, each counted once within its cooldown</span>
            <button type="button" className={`${styles.x} ${styles.xEnd}`} aria-label="Back to my conditions" onClick={() => setSignal(null)}>×</button>
          </div>
        ) : (
          <div className={styles.conds}>
            {conditions.map((c, k) => (
              <ConditionRow key={k} k={k} cond={c} values={measures[c.measure]} onChange={p => updateCond(k, p)}
                onRemove={conditions.length > 1 ? () => removeCond(k) : null} />
            ))}
          </div>
        )}

        {!signal && (
          <div className={styles.options}>
            <button type="button" className={styles.addBtn} onClick={addCond} disabled={conditions.length >= 4} data-testid="lab-add-cond">
              + Condition
            </button>
            {conditions.length > 1 && (
              <label>
                All true
                <Select className={styles.select} value={within} onChange={e => setStudy(s => ({ ...s, within: Number(e.target.value) }))}
                  aria-label="When the conditions must be true" data-testid="lab-within" data-reload-safe="">
                  <option value={0}>on the same day</option>
                  <option value={5}>within 5 sessions</option>
                  <option value={10}>within 10 sessions</option>
                  <option value={20}>within 20 sessions</option>
                </Select>
              </label>
            )}
            <label>
              Count a run once, then wait
              <Select className={styles.select} value={gap} onChange={e => setStudy(s => ({ ...s, gap: Number(e.target.value) }))}
                aria-label="Sessions between episodes" data-testid="lab-gap" data-reload-safe="">
                {[5, 10, 20, 40, 60].map(g => <option key={g} value={g}>{g} sessions</option>)}
              </Select>
            </label>
            <span className={styles.optionsNote}>Returns are measured on the S&amp;P 500</span>
          </div>
        )}
      </Card>

      {hist.error && <p className={styles.state} role="alert">The history could not be read right now. That is a gap in what we could read, not a market reading.</p>}
      {!ready && !hist.error && <p className={styles.state} data-testid="lab-loading">Reading every session since 2008…</p>}

      {ready && (
        <div className={styles.results}>
          <Card className={styles.areaCount}>
            <div className={styles.count}>
              <span className={styles.countBig} data-testid="lab-episode-count">{idxs.length} episode{idxs.length === 1 ? '' : 's'}</span>
              <span className={styles.countSub}>since {fmtDay(hist.dates[0])} · the first day of each run</span>
              {idxs.length > 0 && idxs.length < SMALL_SAMPLE && (
                <span className={styles.warn} data-testid="lab-small-sample">Small sample: read the spread, not just the average</span>
              )}
            </div>
            <LabChart height={150} label="The S&P 500 since 2008 with each episode marked" testId="lab-timeline"
              option={timelineOption({ dates: hist.dates, price, idxs, selected: picked }, chrome)}
              onEvents={{ click: p => { if (p.seriesType === 'scatter') setPicked(p.data.i) } }} />
          </Card>

          <Card className={styles.areaStats} title="What followed vs any day" right={<HorizonPick value={horizon.key} onChange={setHorizonKey} />}>
            <div className={styles.statGrid} data-testid="lab-stats">
              <span className={styles.statHead} />
              {HORIZONS.map(h => <span key={h.key} className={`${styles.statHead} ${h.key === horizon.key ? styles.statOn : ''}`}>{h.label}</span>)}
              <span className={styles.statLabel}>Median</span>
              {stats.map(s => <span key={s.h.key} className={s.h.key === horizon.key ? styles.statOn : ''}><Signed v={s.ep.median} /></span>)}
              <span className={styles.statLabel}>% higher</span>
              {stats.map(s => <span key={s.h.key} className={s.h.key === horizon.key ? styles.statOn : ''}>{share(s.ep.shareHigher)}</span>)}
              <span className={styles.statLabel}>Worst</span>
              {stats.map(s => <span key={s.h.key}><Signed v={s.ep.worst} /></span>)}
              <span className={styles.statLabel}>Best</span>
              {stats.map(s => <span key={s.h.key}><Signed v={s.ep.best} /></span>)}
              <span className={`${styles.statLabel} ${styles.statBase} ${styles.statRule}`}>Any day since 2008</span>
              {stats.map(s => (
                <span key={s.h.key} className={`${styles.statBase} ${styles.statRule}`}>
                  {s.base ? <><Signed v={s.base.median} /> · {share(s.base.shareHigher)}</> : '—'}
                </span>
              ))}
            </div>
          </Card>

          <Card className={styles.areaEpisodes} title="Every episode" meta="Newest first · tick to compare"
            right={(
              <button type="button" className={`${sig.btn} ${sig.btnPrimary}`} onClick={compareDates} disabled={!idxs.length} data-testid="lab-compare-episodes">
                {chosen.size ? `Compare ${chosen.size} episode${chosen.size === 1 ? '' : 's'}` : 'Compare the latest 5'}
              </button>
            )}>
            {idxs.length === 0 ? (
              <p className={styles.state} data-testid="lab-no-episodes">No session since 2008 meets all of these. Loosen a threshold or allow the conditions within a few sessions.</p>
            ) : (
              <div className={styles.tableScroll}>
                <table className={`${sig.table} ${styles.epTable}`} aria-label="Every episode" data-testid="lab-episodes">
                  <thead>
                    <tr>
                      <th scope="col" className={styles.checkCol}><span className="sr-only">Compare</span></th>
                      <th scope="col">Started</th>
                      {!signal && conditions.map((c, k) => <th key={k} scope="col" className={sig.num}>{measureLabel(c.measure)}</th>)}
                      {HORIZONS.filter(h => h.key !== 'fwd_10d').map(h => <th key={h.key} scope="col" className={sig.num}>{h.label}</th>)}
                      <th scope="col" className={sig.num}>Worst dip</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map(i => (
                      <tr key={i} className={picked === i ? styles.rowPicked : ''} data-testid={`lab-episode-${hist.dates[i]}`}>
                        <td className={styles.checkCol}><Checkbox type="checkbox" className={styles.check} checked={chosen.has(i)} onChange={() => toggleChosen(i)}
                          aria-label={`Compare ${fmtDay(hist.dates[i])}`} /></td>
                        <th scope="row">
                          <button type="button" className={styles.rowBtn} onClick={() => setPicked(p => (p === i ? null : i))}
                            title="Mark it on the timeline">{fmtDay(hist.dates[i])}</button>
                        </th>
                        {!signal && conditions.map((c, k) => <td key={k} className={sig.num}>{fmtMeasure(c.measure, measures[c.measure]?.[i])}</td>)}
                        {HORIZONS.filter(h => h.key !== 'fwd_10d').map(h => {
                          const v = forwardReturn(price, i, h.sessions)
                          return <td key={h.key} className={sig.num}>{v == null ? <span className={styles.faint}>not yet</span> : <Signed v={v} />}</td>
                        })}
                        <td className={sig.num} title="The lowest close in the 3 months after"><Signed v={worstAfter(price, i, 60)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {idxs.length > ROWS_FIRST && (
              <button type="button" className={sig.linkBtn} onClick={() => setAll(a => !a)} data-testid="lab-episodes-more">
                {all ? 'Show fewer' : `Show all ${idxs.length}`}
              </button>
            )}
          </Card>

          <Card className={styles.areaPath} title="The path, lined up on day 0" meta="Median · middle half shaded · dashed: any day">
            {aligned
              ? <LabChart height={300} label="Median S&P path after the episodes, with the middle half shaded, against any day" testId="lab-path"
                  option={pathOption({ aligned, base: basePath }, chrome)} />
              : <p className={styles.state}>No episodes to line up.</p>}
          </Card>
        </div>
      )}

      <details className={styles.more} data-testid="lab-ledger">
        <summary>Every ledger signal, and what followed</summary>
        <EventStudies data={events.data} error={events.error} isLoading={events.isLoading}
          title="Ledger signals" onPick={pickSignal} picked={signal?.key ?? null} />
      </details>
    </div>
  )
}

function ConditionRow({ k, cond, values, onChange, onRemove }) {
  const op = cond.op
  const last = lastReading(values)
  const sh = values ? shareTrue(cond, values) : null
  return (
    // data-reload-safe: every control in the row (measure, test, value, second value) is applied and saved to
    // localStorage at once (the STORE_KEY effect above), so none of them holds a quiet reload (lib/reloadHolds.js).
    <div className={styles.cond} data-testid={`lab-cond-${k}`} data-reload-safe="">
      <span className={styles.and}>{k === 0 ? 'When' : 'and'}</span>
      <MeasureSelect value={cond.measure} onChange={m => onChange({ measure: m })} label="Measure" testId={`lab-cond-measure-${k}`} />
      <Select className={styles.select} value={op} onChange={e => onChange({ op: e.target.value })} aria-label="Test" data-testid={`lab-cond-op-${k}`}>
        {OPS.map(o => <option key={o.id} value={o.id}>{o.label}</option>)}
      </Select>
      <Input type="number" className={styles.num} value={cond.value} step="any" aria-label="Value"
        onChange={e => onChange({ value: e.target.value === '' ? '' : Number(e.target.value) })} data-testid={`lab-cond-value-${k}`} />
      {op === 'between' && (
        <>
          <span className={styles.condMeta}>and</span>
          <Input type="number" className={styles.num} value={cond.value2 ?? ''} step="any" aria-label="Second value"
            onChange={e => onChange({ value2: e.target.value === '' ? '' : Number(e.target.value) })} />
        </>
      )}
      <Distribution values={values} cond={cond} />
      <span className={styles.condMeta}>
        Today {last ? fmtMeasure(cond.measure, last.v) : '—'}{sh != null ? ` · true on ${share(sh)} of days` : ''}
      </span>
      {onRemove && <button type="button" className={`${styles.x} ${styles.xEnd}`} aria-label="Remove condition" onClick={onRemove}>×</button>}
    </div>
  )
}

/** A tiny histogram of every reading, the threshold as a line, today as a dot. */
function Distribution({ values, cond }) {
  const shape = useMemo(() => {
    const v = (values ?? []).filter(x => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b)
    if (v.length < 20) return null
    const lo = quantileOf(v, 0.005)
    const hi = quantileOf(v, 0.995)
    if (!(hi > lo)) return null
    const bins = new Array(30).fill(0)
    for (const x of v) {
      const b = Math.min(29, Math.max(0, Math.floor(((x - lo) / (hi - lo)) * 30)))
      bins[b] += 1
    }
    return { lo, hi, bins, max: Math.max(...bins) }
  }, [values])
  if (!shape) return null
  const xOf = x => Math.min(150, Math.max(0, ((x - shape.lo) / (shape.hi - shape.lo)) * 150))
  const last = lastReading(values)
  const t = [Number(cond.value), cond.op === 'between' ? Number(cond.value2) : null].filter(Number.isFinite)
  return (
    <svg className={styles.dist} viewBox="0 0 150 26" aria-hidden="true">
      {shape.bins.map((c, b) => (
        <rect key={b} x={b * 5} y={24 - (c / shape.max) * 22} width={4.2} height={(c / shape.max) * 22}
          fill="currentColor" opacity={0.28} style={{ color: 'var(--text-muted)' }} />
      ))}
      {t.map((x, j) => <line key={j} x1={xOf(x)} x2={xOf(x)} y1={0} y2={26} stroke="var(--text-bright)" strokeWidth={1.4} />)}
      {last && <circle cx={xOf(last.v)} cy={24} r={2.6} fill="var(--br-up, #3fbf7f)" />}
    </svg>
  )
}
