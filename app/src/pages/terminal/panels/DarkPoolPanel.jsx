// DP: dark pool prints. `NVDA DP` one stock (its prints and the levels they bunched at); bare `DP`
// the whole market, one row per stock.
//
//   DP           the last full session        DP 5D   the last five sessions        DP TODAY   today so far
//
// ⭐ NO NEW ROUTE: the reads the Dark Pool page makes (darkPoolModel.js names each, with its gate and
// its held / computing shape). The page stays one click away ("Open the full page") for the
// pattern lists, the charts and the record board.
//
// ⛔ WHAT THIS PANEL NEVER DOES
//   * It never shows a market cap (the page's is Yahoo-backed; no Yahoo read is added here).
//   * It never draws a failed read as "no prints", and never an empty list as "no dark pool
//     trading": only large prints are recorded.
//   * The two per-stock reads fail apart: one failing never blanks the other.
//   * It never calls a print buying or selling: a print's side is not known. Where the biggest
//     print sat against the average print price is said as that, in words.
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  PanelCommand, PanelSkeleton, PanelState, PanelSymbol, panelAsOf, useInTerminalPanel, usePanelFreshness, usePanelSymbolRows,
} from '../../../components/terminal'
import { PanelColumns, PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import { formatCompactTerminal, formatCurrency, formatNumber, formatTimeEt } from '../../../lib/presentation/presentationPrimitives'
import useMarketOpen from '../../../hooks/useMarketOpen'
import { WARMING_TITLE, canRetry, failureKind, failureText, useMarketRead } from './marketRead'
import { usePanelWriteBack } from './commandWriteBack'
import {
  DP_CODE, DP_SOURCE, DP_TICKER_DAYS, DP_TICKER_LIMIT, DP_VIEWS, DP_WHAT, DP_ZONE_DAYS, DP_ZONE_LIMIT, dpCommandArgs, dpMarketUrl, dpPageHref,
  dpPrintsUrl, dpZonesUrl, marketRead, normDpView, printsRead, sideWords, zonesRead,
} from './darkPoolModel'
import styles from './marketPanels.module.css'

export {
  DEFAULT_DP_VIEW, DP_CODE, DP_SOURCE, DP_TICKER_DAYS, DP_TICKER_LIMIT, DP_VIEWS, DP_VIEW_ARG_WORDS, DP_WHAT, DP_ZONE_DAYS, DP_ZONE_LIMIT,
  dpCommandArgs, dpMarketUrl, dpPageHref, dpPrintsUrl, dpZonesUrl, marketRead, mdyToIso, normDpView, parseDpView, printsRead, sideWords,
  zonesRead,
} from './darkPoolModel'

export const COMPUTING_POLL_MS = 5 * 1000
/** A finished session changes once a night (the nightly ingest); today's preview every few minutes. */
export const HELD_POLL_MS = 30 * 60 * 1000
export const TODAY_POLL_MS = 2 * 60 * 1000
export const PAGE_ROWS = 50
export const MAX_ROWS = 250
const NA = 'n/a'
const money = (v) => formatCompactTerminal(v, { money: true, absent: NA })
const price = (v) => formatCurrency(v, { decimals: 2, grouping: true, absent: NA })
const count = (n) => formatNumber(n, { decimals: 0 })
const clock = (iso) => (iso ? formatTimeEt(iso, { zoneSuffix: 'ET', absent: '' }) : '')
const plural = (n, one, many) => (n === 1 ? one : many)
const FLOOR = 'Only large off-exchange prints are recorded (the server keeps prints of about $4 million and up by default).'

function FullPage({ sym }) {
  return (
    <Link className={styles.linkBtn} to={dpPageHref(sym)} data-testid="terminal-dp-full">
      Open the full page (Dark Pool)
    </Link>
  )
}

function Failed({ read, what, testId, retryHint }) {
  const err = read.body ? null : read.error
  const locked = err ? !canRetry(err) : false
  return (
    <PanelState kind={err ? failureKind(err) : 'error'} testId={testId} compact={!!retryHint}
      title={err ? failureText(err, what) : `${what} came back in a form this panel cannot read.`}
      action={locked ? null : <button type="button" className={styles.chip} onClick={read.retry}>Retry</button>}>
      {locked ? null : 'That is not the same as no prints.'}
    </PanelState>
  )
}

// ── one stock ──────────────────────────────────────────────────────────────────────────────────

export const PRINT_COLUMNS = Object.freeze([
  { key: 'day', label: 'Day', type: 'text', firstDir: 'desc', sort: (r) => r.day, required: true },
  { key: 'price', label: 'Price', sort: (r) => r.price },
  { key: 'size', label: 'Size', sort: (r) => r.notional, title: 'The print in dollars, and in shares' },
  { key: 'pct', label: 'Of average volume', sort: (r) => r.pctAvgVol, phoneHide: true,
    title: 'The print as a percent of the stock\'s average daily volume over 30 days, as the data vendor gave it' },
])

function TickerBody({ sym: s }) {
  const inPanel = useInTerminalPanel()
  const prints = useMarketRead(dpPrintsUrl(s), { refreshInterval: HELD_POLL_MS })
  const zones = useMarketRead(dpZonesUrl(s), { refreshInterval: HELD_POLL_MS })
  const pv = useMemo(() => printsRead(prints.body), [prints.body])
  const zv = useMemo(() => zonesRead(zones.body), [zones.body])
  const table = usePanelTable({ columns: PRINT_COLUMNS })
  const okPrints = !prints.loading && !!prints.body && pv.state === 'ok'
  usePanelFreshness(okPrints && pv.newest ? panelAsOf(DP_SOURCE, pv.newest) : null)
  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-dp" data-state={state} data-sym={s} data-scope="ticker">{body}</div>
  )
  if (prints.loading && zones.loading) return <PanelSkeleton label={`Loading dark pool prints for ${s}`} testId="terminal-dp-loading" />
  if (!okPrints && !(zones.body && zv.state === 'ok')) {
    return wrap('error', <Failed read={prints.loading ? zones : prints} what={`${DP_WHAT} for ${s}`} testId="terminal-dp-error" />)
  }
  const shown = table.apply(pv.rows)
  return wrap('ok', (
    <>
      <p className={styles.lede} data-testid="terminal-dp-scope">
        {s}: large off-exchange prints over the last {DP_TICKER_DAYS} sessions on record, newest first.
      </p>
      <p className={styles.caption}>Prints</p>
      {prints.loading ? <PanelSkeleton label={`Loading the prints for ${s}`} testId="terminal-dp-prints-loading" />
        : !okPrints ? <Failed read={prints} what={`The prints for ${s}`} testId="terminal-dp-prints-error" retryHint />
          : pv.rows.length ? (
            <>
              <div className={styles.toolbar} role="toolbar" aria-label="Dark pool prints controls">
                <span className={styles.muted} data-testid="terminal-dp-prints-total">
                  {count(pv.rows.length)} {plural(pv.rows.length, 'print', 'prints')}{pv.total != null ? `, ${money(pv.total)} in all` : ''}.
                  {pv.capped ? ` The newest ${count(DP_TICKER_LIMIT)} are listed; older ones are on the full page.` : ''}
                </span>
                <PanelColumns table={table} testId="terminal-dp-columns" />
              </div>
              <div className={styles.tableBox}>
                <table className={styles.table} data-testid="terminal-dp-prints"
                  aria-label={`Dark pool prints for ${s}, ${table.sort ? `sorted by ${table.sort.key}` : 'newest first'}`}>
                  <PanelTableHead testId="terminal-dp" table={table} />
                  <tbody>
                    {shown.map((r) => (
                      <tr key={r.key} data-testid="terminal-dp-print" data-day={r.day || undefined}>
                        <td>{r.dayText || 'date not given'}{r.latest ? <><br /><span className={styles.muted}>newest</span></> : null}</td>
                        {table.shows('price') && <td>{price(r.price)}</td>}
                        {table.shows('size') && <td>{money(r.notional)}<br /><span className={styles.muted}>{r.shares == null ? 'shares not given' : `${count(r.shares)} shares`}</span></td>}
                        {table.shows('pct') && <td className={styles.phoneHide}>{r.pctAvgVol == null ? 'not given' : `${formatNumber(r.pctAvgVol, { decimals: 0 })}%`}</td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          ) : (
            <PanelState kind="empty" compact role="status" testId="terminal-dp-no-prints" title={`No large dark pool print of ${s} is on record in the last ${DP_TICKER_DAYS} sessions.`}>
              {FLOOR} Smaller off-exchange trades happen and are not kept.
            </PanelState>
          )}
      <p className={styles.caption}>Where prints bunched (last {DP_ZONE_DAYS} sessions)</p>
      {zones.loading ? <PanelSkeleton label={`Loading the dark pool levels for ${s}`} testId="terminal-dp-zones-loading" />
        : zv.state !== 'ok' || !zones.body ? <Failed read={zones} what={`The dark pool levels for ${s}`} testId="terminal-dp-zones-error" retryHint />
          : zv.rows.length ? (
            <div className={styles.tableBox}>
              <table className={styles.table} data-testid="terminal-dp-zones" aria-label={`Dark pool levels for ${s}, biggest first`}>
                <thead>
                  <tr>
                    <th scope="col">Level</th>
                    <th scope="col" title="Every print in the band added up">Prints</th>
                    <th scope="col" className={styles.phoneHide}>Newest print</th>
                  </tr>
                </thead>
                <tbody>
                  {zv.rows.map((z) => (
                    <tr key={z.key} data-testid="terminal-dp-zone">
                      <td>{price(z.price)}<br /><span className={styles.muted}>{z.lo != null && z.hi != null ? `${price(z.lo)} to ${price(z.hi)}` : 'band not given'}</span></td>
                      <td>{money(z.notional)}<br /><span className={styles.muted}>{z.prints == null ? '' : `${count(z.prints)} ${plural(z.prints, 'print', 'prints')}`}</span></td>
                      <td className={styles.phoneHide}>{z.lastText || 'not given'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <PanelState kind="empty" compact role="status" testId="terminal-dp-no-zones" title={`No level: no large print of ${s} in the last ${DP_ZONE_DAYS} sessions.`} />
          )}
      <p className={styles.muted} data-testid="terminal-dp-method">
        Prints are trades reported off the exchanges, read from the consolidated tape through Massive and stored by UCT
        after each session. {FLOOR} A print does not say who bought or sold, or which way. A level is a band of 2% either
        side of a price, with every print in it added up; the {count(DP_ZONE_LIMIT)} biggest are listed.
        {prints.receivedAt && clock(prints.receivedAt) ? ` Read at ${clock(prints.receivedAt)}.` : ''}
      </p>
      <p className={styles.muted} data-testid="terminal-dp-links">
        <FullPage sym={s} />{' '}
        Also for {s}:{' '}
        <PanelCommand cmd={`${s} LVL`} label={`Key levels (LVL) for ${s}`}>Key levels (LVL)</PanelCommand>,{' '}
        <PanelCommand cmd={`${s} GEX`} label={`Gamma exposure (GEX) for ${s}`}>Gamma exposure (GEX)</PanelCommand>
      </p>
    </>
  ))
}

// ── the whole market ───────────────────────────────────────────────────────────────────────────

export const MARKET_COLUMNS = Object.freeze([
  { key: 'sym', label: 'Symbol', type: 'text', sort: (r) => r.sym, required: true, title: 'Click a symbol to load it into the linked panels' },
  { key: 'total', label: 'Total', sort: (r) => r.total, title: 'Every recorded print added up, and how many' },
  { key: 'big', label: 'Biggest print', sort: (r) => r.bigNotional, title: 'The largest single print, its price and day' },
  { key: 'avg', label: 'Average print price', sort: (r) => r.vwap, phoneHide: true,
    title: 'The dollar-weighted average price of the prints, and the price of the latest one' },
])

function MarketBody({ code, view: viewProp }) {
  const inPanel = useInTerminalPanel()
  const writeBack = usePanelWriteBack()
  const { isOpen } = useMarketOpen()
  const [view, setView] = useState(() => normDpView(viewProp))
  const [limit, setLimit] = useState(PAGE_ROWS)
  const [pace, setPace] = useState(HELD_POLL_MS)
  const read = useMarketRead(dpMarketUrl(view), { refreshInterval: pace })
  const mv = useMemo(() => marketRead(read.body, view), [read.body, view])
  const table = usePanelTable({ columns: MARKET_COLUMNS })
  const wantPace = mv.state === 'computing' ? COMPUTING_POLL_MS : view === 'today' ? (isOpen ? TODAY_POLL_MS : 0) : HELD_POLL_MS
  if (wantPace !== pace) setPace(wantPace)
  const ok = !read.loading && !!read.body && mv.state === 'ok'
  const sorted = useMemo(() => (ok ? table.apply(mv.rows) : []), [ok, mv.rows, table.apply])
  const shown = sorted.slice(0, limit)
  usePanelFreshness(ok && mv.newest ? panelAsOf(DP_SOURCE, mv.newest) : null)
  usePanelSymbolRows(ok ? shown.map((r) => r.sym) : [], 'the dark pool list', { total: sorted.length })

  const pick = (next) => {
    if (next === view) return
    setView(next)
    setLimit(PAGE_ROWS)
    writeBack(dpCommandArgs({ view: next }))
  }
  const wrap = (state, body) => (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-dp" data-state={state} data-scope="market" data-view={view}>{body}</div>
  )
  const chips = (
    <div className={styles.group} role="group" aria-label="Which sessions">
      {Object.entries(DP_VIEWS).map(([key, v]) => (
        <button key={key} type="button" className={styles.chip} aria-pressed={key === view} onClick={() => pick(key)}
          data-testid={`terminal-dp-view-${key}`}>{v.chip}</button>
      ))}
    </div>
  )
  if (read.loading) return <PanelSkeleton label="Loading the dark pool prints" testId="terminal-dp-loading" />
  if (!read.body || mv.state === 'failed') {
    return wrap('error', (
      <>
        <div className={styles.toolbar} role="toolbar" aria-label="Dark pool controls">{chips}</div>
        <Failed read={read} what={DP_WHAT} testId="terminal-dp-error" />
      </>
    ))
  }
  if (mv.state === 'computing') {
    return wrap('computing', (
      <>
        <div className={styles.toolbar} role="toolbar" aria-label="Dark pool controls">{chips}</div>
        <PanelState kind="empty" role="status" title={WARMING_TITLE} testId="terminal-dp-computing">
          The server is adding up {DP_VIEWS[view].words}; the first read after new prints land can take a minute or two.
          This panel asks again every 5 seconds and fills in on its own. That is not the same as no prints.
        </PanelState>
      </>
    ))
  }
  const capped = shown.length < sorted.length
  return wrap('ok', (
    <>
      {read.error ? <p className={styles.note} role="status" data-testid="terminal-dp-stale-read">{failureText(read.error, DP_WHAT)} Showing the last read.</p> : null}
      <div className={styles.toolbar} role="toolbar" aria-label="Dark pool controls">
        {chips}
        <PanelColumns table={table} testId="terminal-dp-columns" />
      </div>
      <p className={styles.lede} data-testid="terminal-dp-scope">
        {DP_VIEWS[view].chip}{mv.range ? ` (${mv.range})` : ''}: {count(mv.rows.length)} {plural(mv.rows.length, 'stock', 'stocks')}
        {mv.totalNotional != null ? `, ${money(mv.totalNotional)} of large prints in all` : ''}, biggest total first.
      </p>
      {view === 'today' ? (
        <p className={styles.note} role="status" data-testid="terminal-dp-today-note">
          {isOpen ? 'Today so far is a preview, read every few minutes during the session for the most active names only.'
            : 'The market is closed. Today so far holds only what the preview read during the session; the full session is stored in the evening.'}
          {mv.lastPrint ? ` Newest print stamp: ${mv.lastPrint}.` : ''}
        </p>
      ) : null}
      {shown.length ? (
        <div className={styles.tableBox}>
          <table className={styles.table} data-testid="terminal-dp-table"
            aria-label={`Dark pool prints, ${DP_VIEWS[view].words}, ${shown.length} of ${sorted.length}`}>
            <PanelTableHead testId="terminal-dp" table={table} />
            <tbody>
              {shown.map((r, i) => (
                <tr key={r.key} data-testid="terminal-dp-row" data-sym={r.sym}>
                  <td>
                    <span className={styles.rowNum} aria-hidden="true">{i + 1}</span>
                    <PanelSymbol sym={r.sym} className={styles.sym} />
                    {r.sector || r.fund ? <><br /><span className={styles.muted}>{r.fund ? 'fund' : r.sector}</span></> : null}
                  </td>
                  {table.shows('total') && <td>{money(r.total)}<br /><span className={styles.muted}>{r.prints == null ? '' : `${count(r.prints)} ${plural(r.prints, 'print', 'prints')}`}</span></td>}
                  {table.shows('big') && (
                    <td>
                      {money(r.bigNotional)}{r.bigPrice != null ? ` at ${price(r.bigPrice)}` : ''}
                      <br />
                      <span className={styles.muted}>{[r.bigDate, r.side ? sideWords(r.side) : null].filter(Boolean).join(', ') || 'day not given'}</span>
                    </td>
                  )}
                  {table.shows('avg') && <td className={styles.phoneHide}>{price(r.vwap)}<br /><span className={styles.muted}>latest {price(r.last)}</span></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <PanelState kind="empty" compact role="status" testId="terminal-dp-empty"
          title={view === 'today' ? 'No large print is on record today yet.' : `No large print is on record for ${DP_VIEWS[view].words}.`}
          action={<button type="button" className={styles.chip} onClick={read.retry}>Check again</button>}>
          {FLOOR} {view === 'today' ? 'Before the open, or with the session preview switched off, this list is empty.' : 'That is what is stored, not a failed read.'}
        </PanelState>
      )}
      {capped ? (
        <div className={styles.toolbar}>
          {shown.length < MAX_ROWS ? (
            <button type="button" className={styles.chip} data-testid="terminal-dp-more" onClick={() => setLimit((n) => Math.min(MAX_ROWS, n + PAGE_ROWS))}>
              Show {count(Math.min(PAGE_ROWS, MAX_ROWS - shown.length, sorted.length - shown.length))} more
            </button>
          ) : null}
          <span className={styles.muted} data-testid="terminal-dp-cut">
            Showing the first {count(shown.length)} of {count(sorted.length)}.
            {shown.length >= MAX_ROWS ? ` This panel draws ${count(MAX_ROWS)} at most; the rest are on the full page.` : ''}
          </span>
        </div>
      ) : null}
      <p className={styles.muted} data-testid="terminal-dp-method">
        Prints are trades reported off the exchanges, read from the consolidated tape through Massive and stored by UCT.
        {' '}{FLOOR} A print does not say who bought or sold, or which way; &quot;at or above the average print
        price&quot; only says where the biggest one sat. No market cap is shown here. Click a symbol to load it into
        the linked panels, or type {code === DP_CODE ? 'NVDA DP' : `NVDA ${code}`} for one stock&apos;s prints and levels.
        {read.receivedAt && clock(read.receivedAt) ? ` Read at ${clock(read.receivedAt)}.` : ''}
      </p>
      <p className={styles.muted}><FullPage sym={null} /></p>
    </>
  ))
}

export default function DarkPoolPanel({ sym, view }) {
  const code = useInTerminalPanel()?.code || DP_CODE
  const s = String(sym || '').trim().toUpperCase()
  if (s) return <TickerBody key={s} sym={s} />
  return <MarketBody code={code} view={view} />
}
