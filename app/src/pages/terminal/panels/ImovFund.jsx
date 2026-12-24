// IMOV on an index fund or ETF (`SPY IMOV`): which holdings moved it today, by their weight in the fund.
// The arithmetic and its limits are in imovFundModel.js. Today only: a week's return would need each
// holding's weight a week ago, which nobody publishes.
import { useEffect, useMemo } from 'react'
import useMobileSWR from '../../../hooks/useMobileSWR'
import useMarketOpen from '../../../hooks/useMarketOpen'
import jsonFetcher from '../../../utils/jsonFetcher'
import { sessionModel } from '../../../components/dashboard/sessionModel'
import { PanelSkeleton, PanelState, useInTerminalPanel, usePanelFreshness } from '../../../components/terminal'
import { formatNumber, formatPercent } from '../../../lib/presentation/presentationPrimitives'
import { DEFAULT_WINDOW, TOP_N, splitRead } from './imovModel'
import { MIN_WEIGHT, PRICE_POLL_MS, fetchQuotes, fundHoldings, fundHoldingsUrl, fundRead } from './imovFundModel'
import { canRetry, failureText } from './marketRead'
import ContribTable from './imovTable'
import { formatPts, tone } from './imovFormat'
import styles from './imovPanel.module.css'

const count = (n) => formatNumber(n, { decimals: 0 })
const HOLDINGS_OPTS = { revalidateOnFocus: false, dedupingInterval: 10 * 60 * 1000 }
const QUOTE_OPTS = { refreshInterval: PRICE_POLL_MS, marketHoursOnly: true, keepPreviousData: true, revalidateOnFocus: false }
const stampedQuotes = (key) => fetchQuotes(key.slice(key.indexOf(':') + 1)).then((quotes) => ({ quotes, at: new Date().toISOString() }))

/** `fallback` shows when the fund has no list of stocks; `quiet` shows it on a failed read as well
 *  (the symbol may be no fund at all). `themes`: chips for the UCT themes this fund stands in for. */
export default function ImovFund({ sym, win = DEFAULT_WINDOW, onRun, onRows, themes = null, fallback, quiet = false }) {
  const inPanel = useInTerminalPanel()
  const market = useMarketOpen()
  const held = useMobileSWR(fundHoldingsUrl(sym), jsonFetcher, HOLDINGS_OPTS)
  const fund = useMemo(() => fundHoldings(held.data), [held.data])
  const enough = fund.count > 0 && fund.weight >= MIN_WEIGHT
  const quotes = useMobileSWR(enough ? `imov-fund:${[sym, ...fund.list.map((h) => h.sym)].join(',')}` : null, stampedQuotes, QUOTE_OPTS)

  const read = useMemo(() => (enough && quotes.data ? fundRead(sym, fund.list, quotes.data.quotes) : null), [enough, quotes.data, sym, fund])
  const split = useMemo(() => (read ? splitRead(read) : null), [read])
  const cmds = useMemo(() => (split ? [...split.contributors, ...split.detractors].map((r) => `$${r.sym}`) : []), [split])
  useEffect(() => { onRows?.(cmds) }, [onRows, cmds])
  const closed = !market.isOpen && !market.isPremarket && !market.isExtended
  usePanelFreshness(read
    ? { source: 'FMP fund weights, Massive prices', freshnessClass: closed ? 'end_of_day' : 'real_time', asOf: quotes.data.at, sessionState: sessionModel(market) }
    : null)

  const load = (s) => onRun?.(`$${s}`, { keepFunction: true })
  const failed = (err, what, retry) => (
    <PanelState kind={canRetry(err) ? 'error' : 'locked'} title={failureText(err, what)} testId="terminal-imov-fund-error"
      action={canRetry(err) ? <button type="button" className={styles.chip} onClick={() => retry()}>Retry</button> : null}>
      {canRetry(err) ? 'Retry, or run IMOV again.' : null}
    </PanelState>
  )
  if (!held.data && held.error) return quiet ? fallback : failed(held.error, 'Fund holdings', held.mutate)
  if (!held.data) return <PanelSkeleton label={`Loading ${sym} holdings`} testId="terminal-imov-loading" />
  if (!fund.count) return fallback
  if (!enough) {
    return (
      <PanelState kind="empty" title={`${sym} cannot be broken down by its stocks.`} testId="terminal-imov-fund-partial" action={themes}>
        The stocks UCT has prices for are {formatPercent(fund.weight, { decimals: 0 })} of the fund. The rest is swaps, cash or shares listed
        abroad, so the list would not explain the move.
      </PanelState>
    )
  }
  if (!quotes.data && quotes.error) return failed(quotes.error, 'Prices', quotes.mutate)
  if (!read) return <PanelSkeleton label={`Loading prices for ${sym} holdings`} testId="terminal-imov-loading" />
  if (!read.rows.length || read.move == null) {
    return <PanelState kind="empty" title={`No price change for ${sym} yet today.`} testId="terminal-imov-fund-empty">This fills in once the market has prices.</PanelState>
  }

  const up = split.contributors.reduce((s, r) => s + r.contrib, 0)
  const down = split.detractors.reduce((s, r) => s + r.contrib, 0)
  return (
    <div className={`${styles.wrap} ${inPanel ? styles.inPanel : ''}`} data-testid="terminal-imov-fund">
      <p className={styles.lede} data-testid="terminal-imov-total">
        <strong>{sym}</strong> today: <span className={tone(read.move)}>{formatPercent(read.move, { decimals: 2, signed: true })}</span>.
        {' '}{count(read.rows.filter((r) => r.ret > 0).length)} of its {count(read.rows.length)} priced holdings are up.
      </p>
      {win !== DEFAULT_WINDOW && <p className={styles.muted}>A fund is shown for today only. {win} works for a UCT theme.</p>}
      <div className={styles.split}>
        <ContribTable title={`Driving it up (top ${TOP_N})`} rows={split.contributors} start={0} onLoad={load} testId="terminal-imov-up" />
        <ContribTable title={`Holding it back (top ${TOP_N})`} rows={split.detractors} start={split.contributors.length} onLoad={load} testId="terminal-imov-down" />
      </div>
      <p className={styles.reconcile} data-testid="terminal-imov-reconcile">
        {formatPts(up)} from the top contributors, {formatPts(down)} from the top detractors, {formatPts(read.move - up - down)} from everything
        else = <strong className={tone(read.move)}>{formatPercent(read.move, { decimals: 2, signed: true })}</strong>, the fund&apos;s own move.
      </p>
      {themes && <p className={styles.muted}>{themes}</p>}
      <p className={styles.muted} data-testid="terminal-imov-method">
        Contribution = the stock&apos;s return today × its weight in the fund. The holdings priced here are {formatPercent(read.weight, { decimals: 0 })} of
        {' '}{sym}. Weights are the fund&apos;s last published ones, so small differences land in &ldquo;everything else&rdquo;. Click a row, or
        type its number, to load it into the linked panels.
      </p>
    </div>
  )
}
