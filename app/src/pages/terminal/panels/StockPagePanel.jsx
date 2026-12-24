// PAGE: one stock on one page, `NVDA PAGE` (2026-12-23, the redesign's second page). Price, the chart, what stands out for and against it,
// its ratings, value and quality, analysts, owners and options, what changed this week, and its peers.
//
// ⭐ NO NEW NUMBER AND NO NEW ROUTE: the stock's Screener row, the peer list PEER reads, the week SINCE reads, and the chart GP draws.
// A FUND has no margins, analysts or insiders, so it gets what it holds instead (the read ETF makes); a bank gets a bank's measures.
// ⛔ The row is the Screener's (rebuilt each morning, prices refreshed through the day); the big price is the live one. Both are said.
// ⛔ "What stands out" is fixed sentences over stored numbers (stockPageModel.js), never written by an AI and never advice.
import { useEffect, useMemo, useRef } from 'react'
import useSWR from 'swr'
import { PanelCommand, PanelSkeleton, PanelState, WatchMark, panelAsOf, usePanelFreshness } from '../../../components/terminal'
import { headlineKey } from '../../../components/terminal/SecurityHeadline'
import { snapshotFetcher } from '../../../components/terminal/headlineSnapshot'
import useLivePrices from '../../../hooks/useLivePrices'
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import { canRetry, failureKind, failureText, useEtDay, useMarketRead } from './marketRead'
import { holdingsUrl } from './EtfPanel'
import { peerSyms, peersUrl } from './PeerPanel'
import { readSince, sinceUrl } from './sinceModel'
import { dayText } from './ratesModel'
import ChartPanel from './ChartPanel'
import { FUND_SECTIONS, PAGE_CODE, PEERS_SHOWN, SECTIONS, fundHolds, isFund, marketRows, num, ratingRows, rowUrl, rowsUrl, standsOut, valueRows, whatItIs, withReportDate } from './stockPageModel'
import { Card, Facts, Pct, Quiet, StockName, cardWait, pct, tone } from './pageKit'
import styles from './pages.module.css'

/** The chart on this page. The wheel over it moves the PAGE: the chart is most of the first screen, and it would take every turn of
 *  the wheel to zoom, so a member could not get past it. Ctrl or Cmd with the wheel zooms the chart, a sideways wheel moves it, and
 *  GP (the card's link) is the chart with the wheel its own. */
function PageChart({ sym }) {
  const ref = useRef(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return undefined
    // kept from the chart, never prevented: the browser's own scroll is what moves the page
    const keep = (e) => { if (!e.ctrlKey && !e.metaKey && Math.abs(e.deltaY) >= Math.abs(e.deltaX)) e.stopPropagation() }
    el.addEventListener('wheel', keep, { capture: true, passive: true })
    return () => el.removeEventListener('wheel', keep, { capture: true })
  }, [])
  return <div className={styles.chart} ref={ref}><ChartPanel sym={sym} /></div>
}

function Stands({ row }) {
  const facts = standsOut(row)
  return (
    <Card title="What stands out" cmd={isFund(row) ? null : `${row.ticker} GRADE`} more="Grade this stock" testId="terminal-page-stands">
      {facts.length ? (
        <ul className={styles.say}>
          {facts.map((f) => <li key={f.text} className={f.good ? undefined : styles.against}><span className="sr-only">{f.good ? 'For: ' : 'Against: '}</span>{f.text}</li>)}
        </ul>
      ) : <Quiet>Nothing in its numbers is far from ordinary.</Quiet>}
    </Card>
  )
}

function Ratings({ row }) {
  const rows = ratingRows(row)
  return (
    <Card title="Ratings" note="Out of 99" cmd={isFund(row) ? null : `${row.ticker} RTG`} more="How it is rated" testId="terminal-page-ratings">
      {rows.length ? (
        <ul className={styles.bars}>
          {rows.map((r) => <li key={r.name}><span className={styles.barName}>{r.name}</span><span className={styles.scale} aria-hidden="true"><i style={{ width: `${Math.min(100, (r.v / 99) * 100)}%` }} /></span><span className={styles.barValue}>{r.v}</span></li>)}
        </ul>
      ) : <Quiet>This one is not rated.</Quiet>}
    </Card>
  )
}

function Holds({ sym }) {
  const read = useMarketRead(holdingsUrl(sym))
  const held = useMemo(() => fundHolds(read.body), [read.body])
  return (
    <Card title="What it holds" note={held ? `${formatNumber(held.count, { decimals: 0 })} holdings` : null} cmd={`${sym} ETF`} more="All holdings and sectors" testId="terminal-page-holds">
      {cardWait(read, 'What it holds') || (held ? (
        <>
          <ul className={styles.bars}>
            {held.top.map((h) => <li key={h.sym}><span className={styles.barName}><StockName sym={h.sym} /></span><span className={styles.scale} aria-hidden="true"><i style={{ width: `${Math.min(100, (h.w / held.top[0].w) * 100)}%` }} /></span><span className={styles.barValue}>{formatNumber(h.w, { decimals: 1 })}%</span></li>)}
          </ul>
          {held.count > 10 ? <p className={styles.quiet}>{`The ten largest are ${formatNumber(held.share, { decimals: 0 })}% of the fund.`}</p> : null}
        </>
      ) : <Quiet>{`No stock holdings are on hand for ${sym}. Funds that hold metals, futures or coins list none.`}</Quiet>)}
    </Card>
  )
}

function Week({ sym }) {
  const read = useMarketRead(sinceUrl([sym], 'week'))
  const ok = read.body?.status === 'ok'
  const view = useMemo(() => (ok ? readSince(read.body) : null), [ok, read.body])
  const list = view?.changed[0]?.changes || []
  return (
    <Card title="What changed this week" size="last" cmd={`SINCE ${sym} WEEK`} more="Other periods" testId="terminal-page-week"
      note={ok ? `${dayText(read.body.from, { short: true })} to ${dayText(read.body.to, { short: true })}` : null}>
      {cardWait({ ...read, body: ok ? read.body : null, error: read.error || (read.body && !ok ? {} : null) }, 'What changed')
        || (list.length ? <ul className={styles.list}>{list.map((c) => <li key={c.text} style={{ display: 'block' }}>{c.text}</li>)}</ul>
          : <Quiet>{view.absent.length ? `${sym} is not in the daily record for both days.` : 'Nothing worth telling: no line crossed, no rating changed, no report.'}</Quiet>)}
    </Card>
  )
}

function Peers({ sym, row }) {
  const peers = useMarketRead(peersUrl(sym))
  const names = useMemo(() => peerSyms(peers.body, sym).slice(0, PEERS_SHOWN), [peers.body, sym])
  const rows = useMarketRead(rowsUrl(names))
  const { prices } = useLivePrices(names)
  const got = rows.body?.rows || {}
  const fund = isFund(row)
  const lines = [{ sym, r: row, self: true }, ...names.filter((s) => got[s]).map((s) => ({ sym: s, r: got[s].row }))]
  const cell = (v, d = 1) => formatNumber(num(v), { decimals: d, absent: 'n/a' })
  return (
    <Card title="Against its peers" size="wide" cmd={`${sym} PEER`} more="All peers and longer returns" testId="terminal-page-peers">
      {cardWait(peers, 'Peers') || (!names.length ? <Quiet>No peers are known for {sym}.</Quiet> : cardWait(rows, 'The peers’ numbers')) || (
        <div className={styles.tableBox} data-fold="550">
          <table className={styles.table} aria-label={`${sym} and its peers`}>
            <thead><tr><th scope="col">Stock</th><th scope="col">Price</th><th scope="col">Day</th><th scope="col">Month</th><th scope="col" className={styles.phoneHide}>RS rank</th>{fund ? null : <><th scope="col" className={styles.phoneHide}>Forward P/E</th><th scope="col" className={styles.phoneHide}>Sales growth</th></>}</tr></thead>
            <tbody>
              {lines.map(({ sym: s, r, self }) => (
                <tr key={s} aria-current={self ? 'true' : undefined}>
                  <td>{self ? <b>{s}</b> : <StockName sym={s} name={r.company} />}</td>
                  <td>{cell(prices[s]?.price ?? r.price, 2)}</td>
                  <td><Pct v={num(prices[s]?.change_pct) ?? num(r.chg_pct_1d)} /></td>
                  <td><Pct v={num(r.chg_pct_1m)} decimals={1} /></td>
                  <td className={styles.phoneHide}>{cell(r.rs_rank, 0)}</td>
                  {fund ? null : (
                    <>
                      <td className={styles.phoneHide}>{num(r.pe_fwd) !== null && r.pe_fwd <= 0 ? 'loss' : cell(r.pe_fwd)}</td>
                      <td className={`${styles.phoneHide} ${tone(num(r.rev_growth)) || ''}`}>{pct(num(r.rev_growth), 0)}</td>
                    </>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  )
}

function Page({ sym }) {
  const read = useMarketRead(rowUrl(sym), { refreshInterval: 5 * 60 * 1000 })
  const { prices } = useLivePrices([sym])
  // Only this stock's own row is drawn (the last stock's is kept while the next one loads).
  const stored = read.body?.ticker === sym && read.body.row ? read.body.row : null
  const { data: strip } = useSWR(headlineKey(sym), snapshotFetcher, { dedupingInterval: 5 * 60 * 1000, revalidateOnFocus: false })
  const today = useEtDay()
  const row = stored && !isFund(stored) ? withReportDate(stored, String(strip?.[sym]?.next_earnings || '').slice(0, 10), today) : stored
  usePanelFreshness(row ? panelAsOf('UCT Screener', row.snapshot_date) : null)
  if (!row && read.error?.status === 404) {
    return (
      <PanelState kind="empty" role="status" testId="terminal-page-missing" title={`UCT holds no page of numbers for ${sym}.`}>
        It covers US stocks and funds. Its chart may still be there: <PanelCommand cmd={`${sym} GP`} label="Open the chart">open the chart</PanelCommand>.
      </PanelState>
    )
  }
  if (!row && read.error) {
    return <PanelState kind={failureKind(read.error)} testId="terminal-page-error" title={failureText(read.error, `The ${sym} page`)}
      action={canRetry(read.error) ? <button type="button" className={styles.retry} onClick={read.retry}>Retry</button> : null} />
  }
  if (!row) return <PanelSkeleton label={`Loading the ${sym} page`} testId="terminal-page-loading" />
  const live = prices[sym]
  const price = num(live?.price) ?? num(row.price)
  return (
    <div className={`uct-sig ${styles.page}`} data-testid="terminal-page">
      <div className={styles.inner}>
        <div className={styles.head}>
          <div>
            <h2 className={styles.title}>{row.company || sym} <WatchMark sym={sym} /></h2>
            <p className={styles.sub} data-testid="terminal-page-what">{whatItIs(sym, row)}</p>
          </div>
          <p className={styles.price} style={{ margin: 0 }} data-testid="terminal-page-price">{price === null ? 'No price' : `$${formatNumber(price, { decimals: 2 })}`} <Pct v={num(live?.change_pct) ?? num(row.chg_pct_1d)} /></p>
        </div>
        {read.body.stale ? <p className={styles.sub} role="status">Its daily prices stopped arriving, so the numbers below may be old.</p> : null}
        <ul className={styles.sections} aria-label={`More on ${sym}`}>
          {(isFund(row) ? FUND_SECTIONS : SECTIONS).map(([name, code]) => <li key={code}><PanelCommand cmd={`${sym} ${code}`} label={name} className={styles.section}>{name}</PanelCommand></li>)}
        </ul>
        <div className={styles.grid}>
          <Card title="Price" size="wide" note="Daily" cmd={`${sym} GP`} more="Open the chart" testId="terminal-page-chart"><PageChart sym={sym} /></Card>
          <Stands row={row} />
          <Ratings row={row} />
          {isFund(row) ? <Holds sym={sym} /> : <Card title="Value and quality" cmd={`${sym} FUND`} more="Over the years" testId="terminal-page-value"><Facts rows={valueRows(row)} /></Card>}
          {isFund(row) ? (
            <Card title="Options and short interest" cmd={`${sym} OMON`} more="Its options" testId="terminal-page-market">
              {marketRows(row).length ? <Facts rows={marketRows(row)} /> : <Quiet>None on hand for this fund.</Quiet>}
            </Card>
          ) : <Card title="Analysts, owners, options" cmd={`${sym} OWN`} more="Who owns it" testId="terminal-page-market"><Facts rows={marketRows(row)} /></Card>}
          <Week sym={sym} />
          <Peers sym={sym} row={row} />
        </div>
      </div>
    </div>
  )
}

export default function StockPagePanel({ sym }) {
  const s = String(sym || '').trim().toUpperCase()
  if (!s) return <PanelState kind="input" title={`${PAGE_CODE} needs a ticker.`}>Type one first, e.g. <kbd>NVDA {PAGE_CODE}</kbd></PanelState>
  return <Page key={s} sym={s} />
}
