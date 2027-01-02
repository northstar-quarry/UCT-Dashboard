// A scan on a PAST DAY (owner 11-28: "go back to Nov 28, 2024 and see what this scan produced").
// The server rebuilds that day's rows from history (screener/asof_scan.py) as a background job:
// this view starts it, shows its progress, then lists the stocks in the same watchlist table —
// every value as of that day's close, plus what happened next (1 week / 1 month / 3 months /
// 6 months after entry, and since entry). ⛔ The entry is the NEXT session's close, never the
// screened day's: that day's rows are published the next morning (asof_scan.entry_session); the
// banner's count line says so on hover. A criterion with no history is never answered with today's
// value: the scan says which one and why.
import { useCallback, useEffect, useId, useMemo, useRef, useState, useLayoutEffect } from 'react'
import Watchlists from '../../Watchlists'
import { ChartsSymContext } from '../ChartsSymContext'
import { useWorkspace } from '../WorkspaceContext'
import { useListSymContext } from '../listSymTracker'
import { WL_COLS_LS } from '../../watchlist/watchlistTemplates'
import { historyCriteriaColumns, historyDefaultCols, scanColumnsFor, specKey } from './scanColumns'
import { fmtDay } from './scanLibrary'
import { FooterShotButton } from '../share/WidgetShotButton'
import styles from './HistoryScanResults.module.css'

const POLL_MS = 1500
// ⛔ asof_scan.STATICS_NOTE, word for word: on a past day these columns are TODAY's, and the result says so
// where the member reads it (the server's receipt carries the same sentence in `notes`).
const STATICS_NOTE = "Sector, industry, theme, type, exchange, country, IPO date and company name are today's classification, not that day's."
// ⛔ asof_scan.ENTRY_RULE: a result without it was measured from the screened day's own close (look-ahead, the
// pre-2026-12-02 server), so it is never shown; the member is asked to run it again instead.
const ENTRY_RULE = 'next_session_close'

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

/** 'YYYY-MM-DD' for a session given as 'YYYY-MM-DD…' or YYYYMMDD (the replay cutoff's form). */
const isoDay = (v) => {
  const t = String(v ?? '').replace(/-/g, '').slice(0, 8)
  return /^\d{8}$/.test(t) ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : null
}
/** "Wednesday, October 21, 2020": the banner spells the screened day out in full. */
const fmtLongDay = (v) => {
  const d = isoDay(v)
  if (!d) return ''
  const [y, m, dd] = d.split('-').map(Number)
  return new Date(y, m - 1, dd).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

const _addDays = (iso, n) => { const d = new Date(`${iso}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10) }
const _isWeekend = (iso) => { const wd = new Date(`${iso}T12:00:00Z`).getUTCDay(); return wd === 0 || wd === 6 }
/** The weekday before / after 'YYYY-MM-DD'. */
const prevWeekday = (iso) => { let d = _addDays(iso, -1); while (_isWeekend(d)) d = _addDays(d, -1); return d }
const nextWeekday = (iso) => { let d = _addDays(iso, 1); while (_isWeekend(d)) d = _addDays(d, 1); return d }
/** Yesterday on the member's calendar (the newest day the date picker offers). */
const yesterdayIso = () => { const d = new Date(); return _addDays(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, -1) }

const hashOf = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; return h.toString(36) }

export default function HistoryScanResults({ scanKey, scanName, spec, date, metaByKey, color, settingsOverride = null, onSettingsPersist = null, onExit, titleBefore = null, titleAfter = null, bare = false, onCount = null, onToday, onDate = null, earliest = null }) {
  const ws = useWorkspace() || {}
  const { setGroupSym, groupTfs, activeWatchlistRef, replayCutoff, replayOrigin, exitReplay, startReplayAt } = ws
  const widgetId = useId()
  const run = useAsOfRun(spec, date)
  const stale = run.state === 'done' && !run.result?.refused?.length && run.result?.entry_rule !== ENTRY_RULE
  const result = run.state === 'done' && !stale ? run.result : null
  const rows = useMemo(() => result?.rows || [], [result])
  const symbols = useMemo(() => rows.map((r) => String(r.ticker).toUpperCase()), [rows])
  const crit = useMemo(() => historyCriteriaColumns(spec, metaByKey || {}), [spec, metaByKey])
  const scanColumns = useMemo(() => scanColumnsFor(crit, rows), [crit, rows])
  const defaultColCfg = useMemo(() => historyDefaultCols(spec, crit), [spec, crit])
  useEffect(() => { onCount?.(result && !result.refused ? symbols.length : null, result?.total ?? null) }, [result, symbols.length, onCount])

  // ── the banner under the title: what this is, which day, how many matched (owner 12-03: "a lot simpler").
  // The fine print (SEC timing, today's classification, still-listed universe, the next-session entry) stays one
  // hover away on the count line instead of a paragraph above the table.
  // ⭐ "Replay this day" (owner 12-03): the workspace's replay cutoff set to the screened day, so every linked chart
  // stops at that close while the member walks the list. Back to today ends a replay this banner started.
  const day = result ? isoDay(result.session) : null
  // (owner 12-09) while a replay is on, every stock picked from this list opens at the SCANNED day: steps taken on the
  // last ticker (Nov 15 → Nov 27) don't carry to the next one, and after the scanner moves to another day the next pick
  // replays from that new day, not the old one. No replay on → a pick only changes the ticker, as before.
  // The replay is read through a ref so setSym stays stable while the step bar plays (no table re-render per candle).
  const replayNow = useRef(null)
  // Set as the result is drawn (a layout effect), not after: a pick in the instant between the two only changed the
  // ticker (the replay test lane caught it, 2026-12-12).
  useLayoutEffect(() => { replayNow.current = { day, cutoff: replayCutoff, origin: replayOrigin, startReplayAt } })
  const pickSym = useCallback((c, s) => {
    setGroupSym?.(c, s)
    const { day: d, cutoff, origin, startReplayAt: restart } = replayNow.current || {}
    if (d && cutoff && (cutoff !== d || (origin ?? cutoff) !== d)) restart?.(d)
  }, [setGroupSym])
  // ⭐ (2026-12-26, listSymTracker.useListSymContext) the list follows its colour's symbol through a store: this widget
  // never renders for a switch, its own row's publish reaches the list at once and any other switch after the charts' paint
  const scopedSymContext = useListSymContext(ws, color, pickSym, color ? groupTfs?.[color] : undefined)
  // (owner 12-08) the scanner STAYS on its own day while the charts step: the chip reads "Replaying" for as long as the
  // replay that STARTED at this day is on (its origin), wherever the step bar has moved the charts since; it ends that
  // replay. A replay started at another day (Tools → Replay) leaves the chip off, as before.
  const replayingDay = !!day && !!replayCutoff && (replayOrigin ?? replayCutoff) === day
  const toggleReplay = useCallback(() => {
    if (!day) return
    if (replayingDay) exitReplay?.()
    else startReplayAt?.(day)
  }, [day, replayingDay, exitReplay, startReplayAt])
  // (owner 12-09) ‹ › walk the scan one trading day at a time. Back = the weekday before the screened session (a holiday
  // there shows the day before it, as any picked date does); forward = the weekday after the REQUESTED day, so a holiday
  // that showed the day before is stepped past, not repeated. Bounded by the earliest archived day and yesterday. A replay
  // this scan started follows the walk: it restarts at each new screened day once that day's result is in.
  const prevDay = day ? prevWeekday(day) : null
  const nextDay = day ? nextWeekday([day, isoDay(date) || day].sort()[1]) : null
  const canPrev = !!onDate && !!prevDay && (!earliest || prevDay >= earliest)
  const canNext = !!onDate && !!nextDay && nextDay <= yesterdayIso()
  const followReplayRef = useRef(false)
  const walkDay = useCallback((to) => {
    if (!to) return
    followReplayRef.current = replayingDay
    onDate?.(to)
  }, [replayingDay, onDate])
  useEffect(() => {
    if (!day || !followReplayRef.current) return
    followReplayRef.current = false
    if (replayCutoff && (replayOrigin ?? replayCutoff) !== day) startReplayAt?.(day)
  }, [day]) // eslint-disable-line react-hooks/exhaustive-deps -- once per new screened day
  const goToday = useCallback(() => {
    if (replayingDay) exitReplay?.()
    onToday?.()
  }, [replayingDay, exitReplay, onToday])
  let banner
  if (result) {
    const notes = [
      result.entry ? `"After entry" columns are measured from ${fmtDay(result.entry, true)}'s close (the screened day's rows publish the next morning).` : null,
      result.source === 'backfill' ? 'Fundamentals as SEC filings had made them public by that close; no price ratios or per-share figures for companies that report in another currency.' : null,
      STATICS_NOTE,
      'Only stocks still listed today are included.',
      result.covers, // which stocks a rebuilt day holds, in the server's words
    ].filter(Boolean).join(' ')
    // Option A, "quiet line" (owner 12-03): no card, one row on the widget's own canvas: the day in full, the count
    // (fine print on hover), two soft buttons. Every colour comes from the widget theme; no gold (UCT Signature §2b).
    // What stands behind the day is one sentence of pieces held together by no-break spaces: in a narrow list the
    // stylesheet lets whole pieces go, from the end, so no word and no number is ever cut. The day says all of it on hover.
    const held = (text) => text.replaceAll(' ', '\u00a0')
    const count = result.refused ? null
      : `${held(` · ${result.total.toLocaleString()} of ${result.universe.toLocaleString()}`)} stocks matched${result.total > rows.length ? ` ${held(`(first ${rows.length.toLocaleString()} shown)`)}` : ''}`
    const closed = result.market_closed ? [held(` · market closed ${fmtDay(result.requested)}`), held(', showing the day before')] : null
    const said = `${count || ''}${closed ? closed.join('') : ''}`.replaceAll('\u00a0', ' ').replace(' · ', '')
    const inFull = said ? `${said}. ${count ? notes : ''}`.trim() : undefined
    banner = (
      <div className={styles.banner} role="status">
        <div className={styles.line}>
          {onDate && (
            <span className={styles.dayNav}>
              <button type="button" className={styles.dayStep} onClick={() => walkDay(prevDay)} disabled={!canPrev}
                aria-label="Previous trading day" title={canPrev ? `Scan ${fmtDay(prevDay)}` : 'No earlier day'}>‹</button>
              <button type="button" className={styles.dayStep} onClick={() => walkDay(nextDay)} disabled={!canNext}
                aria-label="Next trading day" title={canNext ? `Scan ${fmtDay(nextDay)}` : 'No later day yet'}>›</button>
            </span>
          )}
          <span className={styles.day} title={inFull}>{fmtLongDay(result.session)}</span>
          <span className={styles.rest}>
            {count && <><wbr /><span className={styles.count} title={notes}>{count}</span></>}
            {closed && <><wbr /><span className={styles.count}>{closed[0]}<wbr />{closed[1]}</span></>}
          </span>
        </div>
        <span className={styles.actions}>
          {startReplayAt && (
            <button type="button" className={`${styles.soft}${replayingDay ? ' ' + styles.softOn : ''}`} onClick={toggleReplay}
              aria-pressed={replayingDay} title={replayingDay ? 'Show the linked charts up to today again' : `Stop the linked charts at ${fmtDay(day)}'s close`}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2.5 1.5v7l6-3.5z" fill={replayingDay ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /></svg>
              {replayingDay ? 'Replaying' : 'Replay this day'}
            </button>
          )}
          <button type="button" className={styles.soft} onClick={goToday}>Back to today</button>
        </span>
      </div>
    )
  }

  let body = null
  if (run.state === 'error' || stale) {
    body = (
      <div className={styles.center}>
        <div className={styles.centerTitle}>This date isn't available</div>
        <div className={styles.centerHint}>{stale ? 'This result was measured the old way. Reload the page to run it again.' : (run.error || 'Try again.')}</div>
        <button type="button" className={styles.soft} onClick={goToday}>Back to today</button>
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
        <button type="button" className={styles.soft} onClick={goToday}>Back to today</button>
      </div>
    )
  }

  const scanFooter = result && !result.refused ? (
    <div className={styles.footer} data-chrome="footer">
      <span className={styles.footText}>{symbols.length.toLocaleString()} {symbols.length === 1 ? 'stock' : 'stocks'} · {fmtDay(result.session)}</span>
      <FooterShotButton />
    </div>
  ) : null

  return (
    <ChartsSymContext.Provider value={scopedSymContext}>
      <div className={styles.wrap}>
        {body ? (
          <>
            {/* `bare`: the host names the scan itself (a Screener list has it in its title row) */}
            {!bare && <div className={styles.head}>{titleBefore}<span className={styles.headTitle}>{scanName || 'Scan'}</span>{titleAfter}</div>}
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
