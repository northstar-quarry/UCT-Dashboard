// ETF: a security's ETF exposure (wave 7, lane D).
//
//   NVDA ETF   the leveraged and inverse ETFs built on NVDA (and, if NVDA were an ETF, its holdings)
//   SMH ETF    what SMH holds, top weights first
//   NVDL ETF   NVDL is a leveraged ETF on NVDA: the whole NVDA family, NVDL marked
//
// ⭐ NO NEW ROUTE. Three reads the app already serves: `GET /api/etf/holdings/{sym}` (any member;
// the chart's View Holdings list, api/routers/etf.py), `GET /api/single-stock-etfs/{sym}` (paid; the
// chart's Leverage / Inverse pill) and `GET /api/etf/symbols` (the chart's own is-it-an-ETF gate).
// EtfHoldingsResults.jsx is NOT embedded: it mounts the whole Watchlists page inside the /charts
// workspace contexts, which a terminal panel does not have.
//
// D5 (2026-11-28): the look-through, `GET /api/etf/exposure/{sym}` (paid; etfExposureModel.js): for a
// stock, which ETFs hold it; for an ETF, its weight by sector and by country. DARK behind the server's
// ETF_EXPOSURE_ENABLED: until it is on the route answers `off` and the panel says what it said before.
//
// ⛔ HONEST GAPS. With the look-through off there is no route that lists which index ETFs hold a stock, so
// this panel says so rather than implying none do; "not on our data plan" is said as such, never "none". The holdings route answers an empty list both for a non-ETF and when
// its vendor is down, so an ETF with no holdings is an error with Retry, never "holds nothing".
import { useId, useMemo, useState } from 'react'
import useSWR from 'swr'
import jsonFetcher from '../../../utils/jsonFetcher'
import { useMarketRead } from './marketRead'
import {
  EXPOSURE_COMPUTING_POLL_MS, EXPOSURE_SOURCE, HELD_BY_SHOWN, WEIGHTS_SHOWN, cutWords, exposureUrl, heldByView,
  percentText, stateWords, weightsView,
} from './etfExposureModel'
import { PanelSkeleton, PanelState, PanelSymbol, useInTerminalPanel, usePanelFreshness, usePanelSymbolRows, panelAsOf } from '../../../components/terminal'
import { PanelColumns, PanelTableHead, usePanelTable } from '../../../components/terminal/PanelTable'
import { formatCompactTerminal, formatNumberMax, formatTimeEt } from '../../../lib/presentation/presentationPrimitives'
import styles from './myNamesPanel.module.css'

export const holdingsUrl = (sym) => `/api/etf/holdings/${encodeURIComponent(sym)}`
export const familyUrl = (sym) => `/api/single-stock-etfs/${encodeURIComponent(sym)}`
export const ETF_SYMBOLS_URL = '/api/etf/symbols'
/** Holdings shown; the rest are counted, never silently dropped. */
export const HOLDINGS_SHOWN = 25

const stamped = (url) => jsonFetcher(url).then((d) => ({ body: d, receivedAt: new Date().toISOString() }))
const SWR_OPTS = { revalidateOnFocus: false, dedupingInterval: 10 * 60 * 1000 }

/** Pure: the single-stock ETF family as rows, long first, each with its side. */
export function familyRows(family) {
  const side = (list, dir) => (Array.isArray(list) ? list : [])
    .filter((r) => r && r.ticker)
    .map((r) => ({ ticker: String(r.ticker).toUpperCase(), name: r.name || '', factor: r.factor, vol: r.avg_dollar_vol, dir }))
  return [...side(family?.long, 'Long'), ...side(family?.short, 'Short')]
}

const factorText = (f) => (Number.isFinite(Number(f)) && f !== null ? `${formatNumberMax(Number(f), { maxDecimals: 2, absent: '' })}x` : 'n/a')
const weightText = (w) => (Number.isFinite(Number(w)) && w !== null ? `${formatNumberMax(Number(w), { maxDecimals: 2, absent: '' })}%` : 'n/a')

const finiteOr = (v) => (v !== null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null)

/** Customization pass 1: the two tables' columns (components/terminal/PanelTable). Each keeps its
 *  own hidden columns (keys `f.` and `h.`); the panel keeps one sort, the table last sorted (the
 *  other shows its own order). The holdings shown are the top 25 by weight and stay that set; a
 *  header click sorts them. */
export const ETF_FAMILY_COLUMNS = Object.freeze([
  { key: 'f.ticker', label: 'ETF', type: 'text', sort: (r) => r.ticker, required: true },
  { key: 'f.dir', label: 'Side', type: 'text', sort: (r) => r.dir },
  { key: 'f.factor', label: 'Factor', sort: (r) => finiteOr(r.factor) },
  { key: 'f.vol', label: 'Avg $ volume', sort: (r) => finiteOr(r.vol), thClass: styles.phoneHide },
  { key: 'f.name', label: 'Name', type: 'text', sort: (r) => r.name || null, thClass: styles.phoneHide },
])
export const ETF_HOLDING_COLUMNS = Object.freeze([
  { key: 'h.sym', label: 'Symbol', type: 'text', sort: (h) => h.sym, required: true },
  { key: 'h.weight', label: 'Weight', sort: (h) => finiteOr(h.weight) },
  { key: 'h.name', label: 'Name', type: 'text', sort: (h) => h.name || null, thClass: styles.phoneHide },
  { key: 'h.sector', label: 'Sector', type: 'text', sort: (h) => h.sector || null, thClass: styles.phoneHide },
])

/** One look-through read; it asks again while the server says `computing` (no loop of its own: SWR's
 *  refreshInterval, which keeps the app's visibility rule). A null `url` asks for nothing. */
function useExposureRead(url, toView) {
  const [computing, setComputing] = useState(false)
  const read = useMarketRead(url, { refreshInterval: computing ? EXPOSURE_COMPUTING_POLL_MS : 0 })
  const view = useMemo(() => toView(read.body, read.error, read.loading), [read.body, read.error, read.loading, toView])
  if ((view.state === 'computing') !== computing) setComputing(view.state === 'computing')
  return { read, view }
}

function StateLine({ words, onRetry, testId }) {
  const cls = words.kind === 'muted' ? styles.muted : styles.note
  return (
    <p className={cls} role="status" data-testid={testId}>
      {words.text}
      {words.retry ? <> <button type="button" className={styles.chip} onClick={onRetry}>Retry</button></> : null}
    </p>
  )
}

const readAtWords = (iso) => (iso ? ` Read ${formatTimeEt(iso, { zoneSuffix: 'ET', absent: '' })}.` : '')

function WeightsTable({ leg, label, testId }) {
  return (
    <div className={styles.tableBox}>
      <table className={styles.table} data-testid={testId} aria-label={`Weight by ${label.toLowerCase()}`}>
        <thead><tr><th scope="col">{label}</th><th scope="col">Weight</th></tr></thead>
        <tbody>
          {leg.rows.slice(0, WEIGHTS_SHOWN).map((r) => (
            <tr key={r.name}><td className={styles.wrapCell}>{r.name}</td><td>{percentText(r.weight)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function familyNote(err) {
  if (err?.status === 402) return 'The leveraged and inverse ETF list is part of the paid plan.'
  if (err?.timedOut) return 'The leveraged and inverse ETF list did not answer within 30 seconds.'
  return 'The leveraged and inverse ETF list could not be read just now.'
}

export default function EtfPanel({ sym }) {
  const s = String(sym || '').trim().toUpperCase()
  const inPanel = useInTerminalPanel()
  // Two ETF panels can be open at once, so the section headings carry per-instance ids.
  const hid = useId()
  const holdings = useSWR(s ? holdingsUrl(s) : null, stamped, SWR_OPTS)
  const family = useSWR(s ? familyUrl(s) : null, stamped, SWR_OPTS)
  const etfs = useSWR(s ? ETF_SYMBOLS_URL : null, jsonFetcher, { revalidateOnFocus: false, dedupingInterval: 60 * 60 * 1000 })

  const held = useMemo(() => (Array.isArray(holdings.data?.body?.holdings) ? holdings.data.body.holdings : [])
    .filter((h) => h && h.sym), [holdings.data])
  const famTable = usePanelTable({ columns: ETF_FAMILY_COLUMNS })
  const heldTable = usePanelTable({ columns: ETF_HOLDING_COLUMNS })
  const fam = useMemo(() => famTable.apply(familyRows(family.data?.body)), [family.data, famTable.apply])
  const underlying = String(family.data?.body?.underlying || '').toUpperCase() || null
  const knownEtf = Array.isArray(etfs.data?.symbols) ? etfs.data.symbols.includes(s) : null
  const isEtf = held.length > 0 || knownEtf === true
  const shown = useMemo(() => heldTable.apply(held.slice(0, HOLDINGS_SHOWN)), [held, heldTable.apply])
  // D5: which ETFs hold a stock (asked once it is known not to be a fund), or an ETF's weights
  const holdingsSettled = holdings.data !== undefined || holdings.error !== undefined
  const etfKnown = holdingsSettled && (etfs.data !== undefined || etfs.error !== undefined || held.length > 0)
  const heldBy = useExposureRead(s && etfKnown && !isEtf ? exposureUrl(s, 'held_by') : null, heldByView)
  const weights = useExposureRead(s && held.length > 0 ? exposureUrl(s, 'weights') : null, weightsView)
  const heldByRows = heldBy.view.state === 'ok' && heldBy.view.leg.state === 'ok' ? heldBy.view.leg.rows.slice(0, HELD_BY_SHOWN) : []

  usePanelSymbolRows([...fam.map((r) => r.ticker), ...shown.map((h) => h.sym), ...heldByRows.map((r) => r.etf)], `ETF exposure of ${s}`)
  const asOf = holdings.data?.receivedAt || family.data?.receivedAt || null
  usePanelFreshness(asOf && (held.length || fam.length)
    ? panelAsOf('FMP ETF holdings, UCT single-stock ETF map', asOf)
    : null)

  if (!s) {
    return (
      <PanelState kind="input" title="ETF needs a ticker.">
        Type one first, e.g. <kbd>NVDA ETF</kbd> or <kbd>SMH ETF</kbd>
      </PanelState>
    )
  }
  const settled = (q) => q.data !== undefined || q.error !== undefined
  if (!settled(holdings) || !settled(family)) {
    return <PanelSkeleton label={`Reading ETF exposure for ${s}`} testId="terminal-etf-loading" />
  }
  const retryAll = () => { holdings.mutate(); family.mutate(); etfs.mutate() }
  const retry = <button type="button" className={styles.chip} onClick={retryAll}>Retry</button>
  if (holdings.error && family.error && family.error?.status !== 402) {
    return (
      <PanelState kind="error" testId="terminal-etf-error" title={`Could not read ETF exposure for ${s} just now.`} action={retry}>
        That is not the same as having none. Retry, or run {s} ETF again.
      </PanelState>
    )
  }

  const leveragedEtf = underlying && underlying !== s
  const familyEmpty = !family.error && fam.length === 0
  const holdingsMissing = isEtf && held.length === 0

  return (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-etf">
      <section aria-labelledby={`${hid}-family`}>
        <h3 id={`${hid}-family`} className={styles.lede}>
          {leveragedEtf ? `${s} is a leveraged ETF on ${underlying}. The ${underlying} family:` : `Single-stock leveraged and inverse ETFs on ${s}`}
        </h3>
        {family.error ? (
          <p className={styles.note} role="status" data-testid="terminal-etf-family-error">{familyNote(family.error)}</p>
        ) : familyEmpty ? (
          <p className={styles.muted} data-testid="terminal-etf-family-empty">
            {isEtf
              ? `${s} is a fund. This list covers leveraged ETFs on single stocks, so index products are not in it.`
              : `No single-stock leveraged or inverse ETFs track ${s}.`}
          </p>
        ) : (
          <div className={styles.tableBox}>
            <PanelColumns table={famTable} testId="terminal-etf-family-columns" />
            <table className={styles.table} data-testid="terminal-etf-family" aria-label={`Leveraged and inverse ETFs on ${leveragedEtf ? underlying : s}`}>
              <PanelTableHead table={famTable} testId="terminal-etf-family" />
              <tbody>
                {fam.map((r, i) => (
                  <tr key={r.ticker} data-testid={`terminal-etf-family-row-${r.ticker}`} aria-current={r.ticker === s ? 'true' : undefined}>
                    <td><span className={styles.rowNum} aria-hidden="true">{i + 1}</span><PanelSymbol sym={r.ticker} className={styles.sym} />{r.ticker === s ? <span className={styles.lede}> (this one)</span> : null}</td>
                    {famTable.shows('f.dir') && <td>{r.dir}</td>}
                    {famTable.shows('f.factor') && <td>{factorText(r.factor)}</td>}
                    {famTable.shows('f.vol') && <td className={styles.phoneHide}>{formatCompactTerminal(Number.isFinite(Number(r.vol)) && r.vol !== null ? Number(r.vol) : NaN, { money: true, absent: 'n/a' })}</td>}
                    {famTable.shows('f.name') && <td className={`${styles.phoneHide} ${styles.wrapCell}`}>{r.name || 'n/a'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby={`${hid}-holdings`}>
        <h3 id={`${hid}-holdings`} className={styles.lede}>{isEtf ? `What ${s} holds` : `Index ETFs that hold ${s}`}</h3>
        {holdings.error || holdingsMissing ? (
          <PanelState kind="error" compact testId="terminal-etf-holdings-error" action={retry}
            title={`Could not read the holdings of ${s} just now.`}>
            The holdings source may be down. That is not the same as holding nothing.
          </PanelState>
        ) : !isEtf ? (
          heldBy.view.state === 'off' ? (
            <p className={styles.muted} data-testid="terminal-etf-no-reverse">
              We do not have a list of which index ETFs hold {s} yet. Run an ETF ticker, e.g. <kbd>SMH ETF</kbd>, to see its holdings.
            </p>
          ) : heldBy.view.state !== 'ok' || heldBy.view.leg.state !== 'ok' ? (
            <StateLine testId="terminal-etf-heldby-state" onRetry={heldBy.read.retry}
              words={stateWords(heldBy.view.state === 'ok' ? heldBy.view.leg.state : heldBy.view.state, `Which ETFs hold ${s}`)} />
          ) : (
            <>
              <div className={styles.tableBox}>
                <table className={styles.table} data-testid="terminal-etf-heldby" aria-label={`ETFs that hold ${s}`}>
                  <thead>
                    <tr><th scope="col">ETF</th><th scope="col">{`Weight of ${s}`}</th><th scope="col" className={styles.phoneHide}>Value held</th></tr>
                  </thead>
                  <tbody>
                    {heldByRows.map((r, i) => (
                      <tr key={r.etf} data-testid={`terminal-etf-heldby-${r.etf}`}>
                        <td className={styles.wrapCell}>
                          <span className={styles.rowNum} aria-hidden="true">{fam.length + i + 1}</span><PanelSymbol sym={r.etf} className={styles.sym} />
                          {r.name ? <><br /><span className={styles.muted}>{r.name}</span></> : null}
                        </td>
                        <td>{percentText(r.weight)}</td>
                        <td className={styles.phoneHide}>{formatCompactTerminal(r.value === null ? NaN : r.value, { money: true, absent: 'n/a' })}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className={styles.muted} data-testid="terminal-etf-heldby-method">
                {`${cutWords(heldBy.view.leg, HELD_BY_SHOWN, 'funds')} From ${EXPOSURE_SOURCE}: the US-listed ETFs that report holding ${s}, with its weight in each fund.${readAtWords(heldBy.view.readAt)}`.trim()}
              </p>
            </>
          )
        ) : (
          <div className={styles.tableBox}>
            <PanelColumns table={heldTable} testId="terminal-etf-holdings-columns" />
            <table className={styles.table} data-testid="terminal-etf-holdings" aria-label={`Holdings of ${s}`}>
              <PanelTableHead table={heldTable} testId="terminal-etf-holdings" />
              <tbody>
                {shown.map((h, i) => (
                  <tr key={h.sym} data-testid={`terminal-etf-holding-${h.sym}`}>
                    <td><span className={styles.rowNum} aria-hidden="true">{fam.length + i + 1}</span><PanelSymbol sym={h.sym} className={styles.sym} /></td>
                    {heldTable.shows('h.weight') && <td>{weightText(h.weight)}</td>}
                    {heldTable.shows('h.name') && <td className={`${styles.phoneHide} ${styles.wrapCell}`}>{h.name || 'n/a'}</td>}
                    {heldTable.shows('h.sector') && <td className={styles.phoneHide}>{h.sector || 'n/a'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {held.length > HOLDINGS_SHOWN ? (
          <p className={styles.muted} data-testid="terminal-etf-more">Showing the top {HOLDINGS_SHOWN} of {held.length} holdings by weight{heldTable.sort ? ', sorted here by the column header you picked' : ''}.</p>
        ) : null}
      </section>

      {held.length > 0 && weights.view.state !== 'off' ? (
        <section aria-labelledby={`${hid}-weights`} data-testid="terminal-etf-weights">
          <h3 id={`${hid}-weights`} className={styles.lede}>{`${s} by sector and by country`}</h3>
          {weights.view.state !== 'ok' ? (
            <StateLine testId="terminal-etf-weights-state" onRetry={weights.read.retry}
              words={stateWords(weights.view.state, `The sector and country weights of ${s}`)} />
          ) : (
            <>
              {[['sectors', 'Sector', 'sectors'], ['countries', 'Country', 'countries']].map(([key, label, noun]) => {
                const leg = weights.view[key]
                const note = cutWords(leg, WEIGHTS_SHOWN, noun)
                return leg.state === 'ok' ? (
                  <div key={key}>
                    <WeightsTable leg={leg} label={label} testId={`terminal-etf-weights-${key}`} />
                    {note ? <p className={styles.muted}>{note}</p> : null}
                  </div>
                ) : (
                  <StateLine key={key} testId={`terminal-etf-weights-${key}-state`} onRetry={weights.read.retry}
                    words={stateWords(leg.state, `The ${label.toLowerCase()} weights of ${s}`)} />
                )
              })}
              <p className={styles.muted} data-testid="terminal-etf-weights-method">{`From ${EXPOSURE_SOURCE}.${readAtWords(weights.view.readAt)}`}</p>
            </>
          )}
        </section>
      ) : null}

      <p className={styles.muted} data-testid="terminal-etf-method">
        Holdings from FMP (US-listed names only); the leveraged and inverse list is the one the chart&apos;s Leverage pill uses.
        Click a symbol, or type its row number, to load it.
        {asOf ? ` Read at ${formatTimeEt(asOf, { zoneSuffix: 'ET', absent: '' })}.` : ''}
      </p>
    </div>
  )
}
