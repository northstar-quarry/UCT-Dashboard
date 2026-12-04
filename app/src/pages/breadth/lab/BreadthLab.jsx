/**
 * Breadth Lab — the Charts tab, with the Analogues tab folded in (owner 2026-12-02).
 *
 *   Chart            the chart (Charts V2), full width (today's readings live on the Today tab)
 *   Find precedents  conditions → every episode since 2008 and what followed
 *   Regime map       every session on two measures + "Most similar to today"
 *   Compare          today next to past periods, every measure on day 0
 *
 * The mode rides in `?mode=` (so an old `?tab=analogues` link can land on the regime map),
 * written with replace so switching modes does not stack history.
 */
import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { useInRouterContext, useSearchParams } from 'react-router-dom'
import { mergeParams } from '../../calendar/useEarningsModalRoute'
import BreadthChartsV2 from '../v2/BreadthChartsV2'
import PrecedentsMode from './PrecedentsMode'
import RegimeMode from './RegimeMode'
import CompareMode, { MAX_PERIODS } from './CompareMode'
import styles from './Lab.module.css'

export const LAB_MODES = Object.freeze([
  { value: 'chart', label: 'Chart' },
  { value: 'precedents', label: 'Find precedents' },
  { value: 'regimes', label: 'Regime map' },
  { value: 'compare', label: 'Compare' },
])
const MODE_IDS = new Set(LAB_MODES.map(m => m.value))
const COMPARE_KEY = 'uct.breadthLab.compare.v1'

function loadCompare() {
  try {
    const v = JSON.parse(localStorage.getItem(COMPARE_KEY) ?? '[]')
    return Array.isArray(v) ? v.filter(d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d)).slice(0, MAX_PERIODS) : []
  } catch { return [] }
}

/** Outside a router (headless renders, pop-outs) the mode is plain state; inside, it rides in `?mode=`. */
export default function BreadthLab(props) {
  return useInRouterContext() ? <RoutedLab {...props} /> : <LocalLab {...props} />
}

function RoutedLab(props) {
  const [params, setParams] = useSearchParams()
  const asked = params.get('mode')
  const mode = MODE_IDS.has(asked) ? asked : 'chart'
  const setMode = useCallback(m => {
    setParams(prev => mergeParams(prev, { mode: m === 'chart' ? null : m }), { replace: true })
  }, [setParams])
  return <Lab {...props} mode={mode} setMode={setMode} />
}

function LocalLab(props) {
  const [mode, setMode] = useState('chart')
  return <Lab {...props} mode={mode} setMode={setMode} />
}

function Lab({ live, mode, setMode, headerSlot = null }) {
  const [horizonKey, setHorizonKey] = useState('fwd_20d')
  const [compareDates, setCompareDatesRaw] = useState(loadCompare)
  const setCompareDates = useCallback(ds => {
    const next = [...new Set(ds)].sort().slice(-MAX_PERIODS)
    setCompareDatesRaw(next)
    try { localStorage.setItem(COMPARE_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  }, [])
  const toCompare = useCallback(ds => { setCompareDates(ds); setMode('compare') }, [setCompareDates, setMode])

  return (
    <div className={styles.lab} data-testid="breadth-lab">
      {/* The modes live in the tab bar's right side (a portal); with no slot (tests, a bare mount) they sit in place. */}
      {headerSlot ? createPortal(<ModeSwitch mode={mode} setMode={setMode} />, headerSlot)
        : <div className={styles.modeBar}><ModeSwitch mode={mode} setMode={setMode} /></div>}

      {mode === 'chart' && (
        <div className={styles.chartRow}><div className={styles.chartMain}><BreadthChartsV2 /></div></div>
      )}
      {mode === 'precedents' && (
        <PrecedentsMode horizonKey={horizonKey} setHorizonKey={setHorizonKey} onCompare={toCompare} />
      )}
      {mode === 'regimes' && (
        <RegimeMode horizonKey={horizonKey} setHorizonKey={setHorizonKey} onCompare={toCompare} live={live} />
      )}
      {mode === 'compare' && <CompareMode dates={compareDates} setDates={setCompareDates} />}
    </div>
  )
}

/** Chart · Find precedents · Regime map · Compare — a pill switch, so it never reads as a second row of page tabs. */
function ModeSwitch({ mode, setMode }) {
  return (
    <div className={styles.modeSwitch} role="tablist" aria-label="Charts mode" data-testid="lab-modes">
      {LAB_MODES.map(m => (
        <button key={m.value} type="button" role="tab" aria-selected={mode === m.value}
          className={styles.modeBtn} onClick={() => { if (mode !== m.value) setMode(m.value) }} data-testid={`lab-mode-${m.value}`}>
          {m.label}
        </button>
      ))}
    </div>
  )
}
