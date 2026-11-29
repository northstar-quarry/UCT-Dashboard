// A scan on a PAST DAY (owner 11-28: "go back to Nov 28, 2024 and see what this scan produced").
// The server rebuilds that day's rows from history (screener/asof_scan.py) as a background job:
// this view starts it, shows its progress, then lists the stocks in the same watchlist table —
// every value as of that day's close, plus what happened next (1 week / 1 month / 3 months /
// 6 months later, and since then). A criterion with no history is never answered with today's
// value: the scan says which one and why.
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import Watchlists from '../../Watchlists'
import { ChartsSymContext } from '../ChartsSymContext'
import { useWorkspace } from '../WorkspaceContext'
import { WL_COLS_LS } from '../../watchlist/watchlistTemplates'
import { historyCriteriaColumns, historyDefaultCols, scanColumnsFor, specKey } from './scanColumns'
import { fmtDay } from './scanLibrary'
import styles from './HistoryScanResults.module.css'

const POLL_MS = 1500

async function post(spec, date) {
  const r = await fetch('/api/screener/asof', {
    method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ spec, date }),
  })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(body?.detail || 'The past-day scan could not start.')
  return body
}
async function poll(job) {
  const r = await fetch(`/api/screener/asof/${job}`, { credentials: 'include' })
  if (!r.ok) throw new Error('The past-day scan was lost. Try again.')
  return r.json()
}

/** The job's state for (spec, date): {state, done, total, result, error}. */
function useAsOfRun(spec, date) {
  const [st, setSt] = useState({ state: 'starting' })
  const key = `${specKey(spec)}|${date}`
  const live = useRef(key)
  useEffect(() => {
    live.current = key
    let timer = null
    const set = (v) => { if (live.current === key) setSt(v) }
    const step = async (job) => {
      try {
        const s = await poll(job)
        set(s)
        if (s.state === 'queued' || s.state === 'running') timer = setTimeout(() => step(job), POLL_MS)
      } catch (e) { set({ state: 'error', error: e.message }) }
    }
    set({ state: 'starting' })
    post(spec, date).then((s) => {
      set(s)
      if (s.state === 'queued' || s.state === 'running') timer = setTimeout(() => step(s.job), POLL_MS)
    }).catch((e) => set({ state: 'error', error: e.message }))
    return () => { clearTimeout(timer); live.current = null }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return st
}

const hashOf = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; return h.toString(36) }

export default function HistoryScanResults({ scanKey, scanName, spec, date, metaByKey, color, settingsOverride = null, onSettingsPersist = null, onExit, titleBefore = null, titleAfter = null, onCount = null, onToday }) {
  const { groupSyms, setGroupSym, groupTfs, activeWatchlistRef } = useWorkspace() || {}
  const widgetId = useId()
  const setSym = useCallback((s) => { if (color) setGroupSym?.(color, s) }, [color, setGroupSym])
  const scopedSymContext = useMemo(
    () => ({ sym: color ? groupSyms?.[color] : null, setSym, tf: color ? groupTfs?.[color] : undefined }),
    [groupSyms, groupTfs, color, setSym],
  )
  const run = useAsOfRun(spec, date)
  const result = run.state === 'done' ? run.result : null
  const rows = useMemo(() => result?.rows || [], [result])
  const symbols = useMemo(() => rows.map((r) => String(r.ticker).toUpperCase()), [rows])
  const crit = useMemo(() => historyCriteriaColumns(spec, metaByKey || {}), [spec, metaByKey])
  const scanColumns = useMemo(() => scanColumnsFor(crit, rows), [crit, rows])
  const defaultColCfg = useMemo(() => historyDefaultCols(spec, crit), [spec, crit])
  useEffect(() => { onCount?.(result && !result.refused ? symbols.length : null) }, [result, symbols.length, onCount])

  // ── the banner under the title: which day this is, and the honest notes ──
  let banner
  if (result) {
    banner = (
      <div className={styles.banner} role="status">
        <div className={styles.bannerTop}>
          <span className={styles.day}>As of {fmtDay(result.session, true)} close</span>
          {result.market_closed && <span className={styles.note}>· market closed {fmtDay(result.requested)}, showing the trading day before</span>}
          <span className={styles.grow} />
          <button type="button" className={styles.today} onClick={onToday}>Back to today</button>
        </div>
        {!result.refused && (
          <div className={styles.sub}>
            {result.total.toLocaleString()} of {result.universe.toLocaleString()} stocks matched{result.total > rows.length ? ` (first ${rows.length} shown)` : ''}. {result.source === 'backfill' ? 'Fundamentals as SEC filings had made them public by that close. ' : ''}Sector, industry and type are today's. Only stocks still listed today are included.
          </div>
        )}
      </div>
    )
  }

  let body = null
  if (run.state === 'error') {
    body = (
      <div className={styles.center}>
        <div className={styles.centerTitle}>This date isn't available</div>
        <div className={styles.centerHint}>{run.error || 'Try again.'}</div>
        <button type="button" className={styles.today} onClick={onToday}>Back to today</button>
      </div>
    )
  } else if (!result) {
    body = (
      <div className={styles.center} aria-live="polite">
        <div className={styles.centerHint}>Loading {fmtDay(date)}…</div>
      </div>
    )
  } else if (result.refused?.length) {
    body = (
      <div className={styles.center}>
        <div className={styles.centerTitle}>This scan can't go back in time yet</div>
        <ul className={styles.refused}>
          {result.refused.map((r) => <li key={r.key}><b>{r.label}</b>: {r.reason}.</li>)}
        </ul>
        <div className={styles.centerHint}>Past dates cover price, volume and chart criteria, RS ratings and the main fundamentals (EPS and sales growth, margins, market cap). These criteria have no history; copy the scan without them to check it on a past date.</div>
        <button type="button" className={styles.today} onClick={onToday}>Back to today</button>
      </div>
    )
  }

  const scanFooter = result && !result.refused ? (
    <div className={styles.footer}>
      <span>{symbols.length} {symbols.length === 1 ? 'stock' : 'stocks'} on {fmtDay(result.session)}</span>
      <span className={styles.footFaint}>· values at that day's close · “later” columns measured from that close</span>
    </div>
  ) : null

  return (
    <ChartsSymContext.Provider value={scopedSymContext}>
      <div className={styles.wrap}>
        {body ? (
          <>
            <div className={styles.head}>{titleBefore}<span className={styles.headTitle}>{scanName || 'Scan'}</span>{titleAfter}</div>
            {banner}
            {body}
          </>
        ) : (
          <Watchlists
            key={`${scanKey}|${date}|${specKey(spec)}`}
            embedded
            pickList="__scan__"
            scanSymbols={symbols}
            pickName={scanName || 'Scan'}
            onExitPick={onExit}
            pickTitleBefore={titleBefore}
            pickTitleAfter={titleAfter}
            pickSubHeader={banner}
            settingsOverride={settingsOverride}
            onSettingsPersist={onSettingsPersist}
            activeRef={activeWatchlistRef}
            widgetKey={widgetId}
            listView={{ type: 'scanner', color, key: `${scanKey}@${date}` }}
            colStorageKey={`${WL_COLS_LS}.scanner.${scanKey}.${hashOf(specKey(spec))}.past`}
            scanEmptyText="No stocks met every criterion that day."
            defaultColCfg={defaultColCfg}
            scanColumns={scanColumns}
            scanFooter={scanFooter}
          />
        )}
      </div>
    </ChartsSymContext.Provider>
  )
}
