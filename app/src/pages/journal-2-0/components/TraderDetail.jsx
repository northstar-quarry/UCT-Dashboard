/**
 * One trader of the community: the figures of the whole record, what they hold now and the closed trades. It reads the trades and
 * the community's positions itself: the list of traders does not need them.
 */
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import useJ2CommunityTrades from '../hooks/useJ2CommunityTrades'
import useJ2CommunityPositions from '../hooks/useJ2CommunityPositions'
import useRealtimePrices from '../../../hooks/useRealtimePrices'
import UIcon from '../../../components/ui/UIcon'
import Waiting from '../board/Waiting'
import LoadFailed from './LoadFailed'
import { Figure, NoFigure, Signed } from './pageParts'
import { averageR, factorWords, heldWords, winRateWords, FACTOR_HINT } from './traderWords'
import { plural, rText } from './analytics/partWords'
import { BoardPartContext } from '../lib/tabHotkey'
import { todayET } from '../lib/calendar'
import { dateWord, money, percent, summaryStats } from '../../../lib/journal-2-0'
import p from './pageParts.module.css'
import s from './Traders.module.css'

const price = (n) => (n == null ? '—' : money(Number(n)))   // privacy: price
const share = (n) => percent(n, { signed: true, dp: 2 })
const tone = (n) => (n > 0 ? s.pos : n < 0 ? s.neg : undefined)
const line = (...parts) => parts.filter(Boolean).join(' · ')

/** Days since a position was opened, by the exchange's calendar. */
const daysOpen = (day) => (day ? Math.max(0, Math.round((Date.parse(todayET()) - Date.parse(String(day).slice(0, 10))) / 86_400_000)) : null)
const openShare = ({ side, entryPrice }, now) => (now == null || !Number.isFinite(now) ? null : ((now - entryPrice) / entryPrice) * (side === 'Short' ? -1 : 1))

/** What the trader wrote: two lines of it, all of it on a press. */
function Notes({ text }) {
  const [all, setAll] = useState(false)
  if (!text) return null
  const long = text.length > 110
  return (
    <>
      <span className={long && !all ? s.short : undefined}>{text}</span>
      {long && <button type="button" className={s.more} aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Less' : 'More'}</button>}
    </>
  )
}

function Positions({ list }) {
  const { prices } = useRealtimePrices(useMemo(() => list.map((x) => x.symbol), [list]))
  const setups = list.some((x) => x.setup)
  const noted = list.some((x) => x.notes)
  return (
    <div className={s.rows}>
      <table className={s.table} aria-label="Open positions">
        <thead>
          <tr>
            <th scope="col">Symbol</th>
            <th scope="col" data-spare="">Side</th>
            {setups && <th scope="col" data-spare="">Setup</th>}
            <th scope="col" data-spare="">Entry date</th>
            <th scope="col" data-spare="" data-number="">Entry</th>
            <th scope="col" data-spare="" data-number="">Stop</th>
            <th scope="col" data-spare="" data-number="">Price</th>
            <th scope="col" data-number="">P&amp;L %</th>
            {noted && <th scope="col" data-spare="">Notes</th>}
          </tr>
        </thead>
        <tbody>
          {list.map((x) => {
            const even = x.raiseToBreakeven && x.breakevenStop != null
            const now = prices[x.symbol]?.price
            const made = openShare(x, now)
            const held = daysOpen(x.entryDate)
            return (
              <tr key={x.id}>
                <td>
                  <span className={s.symbol}>{x.symbol}</span>
                  <span className={s.under}>{line(x.side, x.setup, dateWord(x.entryDate))}</span>
                  <span className={s.under}>Stop {/* privacy: price */ price(even ? x.breakevenStop : x.stopPrice)}{even && ', at breakeven'}</span>
                  {x.notes && <span className={s.under}><Notes text={x.notes} /></span>}
                </td>
                <td data-spare="">{x.side}</td>
                {setups && <td data-spare="">{x.setup || <span className={s.dim}>—</span>}</td>}
                <td data-spare="">{dateWord(x.entryDate)}{held > 0 && <span className={s.beside}>{plural(held, 'day')}</span>}</td>
                <td data-spare="" data-number="">{/* privacy: price */ price(x.entryPrice)}</td>
                <td data-spare="" data-number="">{even && <span className={s.before}>breakeven</span>}{/* privacy: price */ price(even ? x.breakevenStop : x.stopPrice)}</td>
                <td data-spare="" data-number="">{/* privacy: price */ price(now)}</td>
                <td data-number="">
                  <span className={tone(made)}>{made == null ? '—' : share(made)}</span>
                  <span className={s.under}>{/* privacy: price */ price(x.entryPrice)} to {price(now)}</span>
                </td>
                {noted && <td data-spare="" className={s.notes}><Notes text={x.notes} /></td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function Closed({ list }) {
  const setups = list.some((t) => t.setup)
  const noted = list.some((t) => t.notes)
  // The sign says win or loss. Only a trade inside the trader's breakeven range needs the word.
  const said = list.some((t) => t.result === 'BE')
  return (
    <div className={s.rows}>
      <table className={s.table} aria-label="Closed trades">
        <thead>
          <tr>
            <th scope="col">Symbol</th>
            <th scope="col" data-spare="">Side</th>
            {setups && <th scope="col" data-spare="">Setup</th>}
            <th scope="col" data-spare="">Entry date</th>
            <th scope="col" data-spare="" data-number="">Entry</th>
            <th scope="col" data-spare="">Exit date</th>
            <th scope="col" data-spare="" data-number="">Exit</th>
            <th scope="col" data-spare="" data-number="">Held</th>
            <th scope="col" data-number="">P&amp;L %</th>
            <th scope="col" data-spare="" data-number="">R</th>
            {said && <th scope="col" data-spare="">Result</th>}
            {noted && <th scope="col" data-spare="">Notes</th>}
          </tr>
        </thead>
        <tbody>
          {list.map((t) => {
            const even = t.result === 'BE' && 'Breakeven'
            return (
              <tr key={t.id}>
                <td>
                  <span className={s.symbol}>{t.symbol}</span>
                  <span className={s.under}>{line(t.side, t.setup, even)}</span>
                  <span className={s.under}>{dateWord(t.entryDate)} to {dateWord(t.exitDate)}</span>
                  {t.notes && <span className={s.under}><Notes text={t.notes} /></span>}
                </td>
                <td data-spare="">{t.side}</td>
                {setups && <td data-spare="">{t.setup || <span className={s.dim}>—</span>}</td>}
                <td data-spare="">{dateWord(t.entryDate)}</td>
                <td data-spare="" data-number="">{/* privacy: price */ price(t.entryPrice)}</td>
                <td data-spare="">{dateWord(t.exitDate)}</td>
                <td data-spare="" data-number="">{/* privacy: price */ price(t.exitPrice)}</td>
                <td data-spare="" data-number="">{heldWords(t.holdDays)}</td>
                <td data-number="">
                  <span className={tone(t.pnlPercent)}>{share(t.pnlPercent)}</span>
                  <span className={s.under}>{t.rMultiple == null ? '' : rText(t.rMultiple)}</span>
                </td>
                <td data-spare="" data-number="">{rText(t.rMultiple)}</td>
                {said && <td data-spare="">{even || t.result}</td>}
                {noted && <td data-spare="" className={s.notes}><Notes text={t.notes} /></td>}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export default function TraderDetail({ trader, onBack }) {
  const onBoard = useContext(BoardPartContext)
  const trades = useJ2CommunityTrades(trader.traderId)
  const positions = useJ2CommunityPositions()
  const heading = useRef(null)
  // The list is gone from under the pointer or the keyboard: the page begins at its name.
  useEffect(() => { heading.current?.focus() }, [])

  const closed = trades.trades
  const held = useMemo(() => positions.positions.filter((x) => x.traderId === trader.traderId), [positions.positions, trader.traderId])
  const latest = useMemo(() => summaryStats(closed.map((t) => ({ ...t, pnlDollar: 0 }))), [closed])
  const { tradeCount: n, firstTradeDate: first, lastTradeDate: end } = trader
  const cut = closed.length > 0 && closed.length < n
  const waits = trades.isLoading && !closed.length
  const unread = trades.error && !closed.length
  const missing = waits ? 'Not loaded yet' : 'The trades did not load'
  const [rate, count] = winRateWords(trader).split(/ (?=\()/)   // the count stands small beside the percent

  return (
    <div className={s.wrap} data-board={onBoard || undefined}>
      <button type="button" className={s.back} onClick={onBack} aria-label="Back to all traders"><UIcon name="chevronLeft" size={14} gold={false} />All traders</button>
      <div className={s.head}>
        <h2 ref={heading} className={s.title} tabIndex={-1}>{trader.trader}</h2>
        {trader.isMe && <span className={s.you}>You</span>}
        <span className={s.facts}>{plural(n, 'trade')}{first === end ? ` on ${dateWord(end)}` : ` since ${dateWord(first)}, the latest on ${dateWord(end)}`}</span>
      </div>

      <section className={s.card} aria-label="Figures">
        <div className={p.figures}>
          <Figure name="Win rate">{rate}{count && <span className={s.beside}>{count}</span>}</Figure>
          <Figure name="Average R"><Signed n={trader.avgRMultiple}>{averageR(trader)}</Signed></Figure>
          <Figure name="Profit factor (%)" title={FACTOR_HINT}>{factorWords(trader)}</Figure>
          <Figure name="Average hold">{heldWords(trader.avgHoldDays)}</Figure>
          {(waits || unread || closed.length > 0) && (
            <>
              <Figure name="Average win">{latest.avgWinPercent == null ? <NoFigure why={closed.length ? 'No winning trade' : missing} /> : <Signed n={latest.avgWinPercent}>{share(latest.avgWinPercent)}</Signed>}</Figure>
              <Figure name="Average loss">{latest.avgLossPercent == null ? <NoFigure why={closed.length ? 'No losing trade' : missing} /> : <Signed n={latest.avgLossPercent}>{share(latest.avgLossPercent)}</Signed>}</Figure>
              <Figure name="Longest streaks">{closed.length ? `${plural(latest.maxConsecWins, 'win')}, ${plural(latest.maxConsecLosses, 'loss', 'losses')}` : <NoFigure why={missing} />}</Figure>
            </>
          )}
        </div>
        {cut && <p className={s.quiet}>Average win, average loss and streaks are from the latest {plural(closed.length, 'trade')}.</p>}
      </section>

      <section className={s.card}>
        <h3 className={s.name}>Open positions{!positions.isLoading && !positions.error && <span>{held.length || 'None now'}</span>}</h3>
        <LoadFailed what="the open positions" error={positions.error} onRetry={positions.refresh} stale={held.length > 0} />
        {positions.isLoading && !held.length && <Waiting kind="table" />}
        {held.length > 0 && <Positions list={held} />}
      </section>

      <section className={s.card}>
        <h3 className={s.name}>Closed trades{closed.length > 0 && <span>{cut ? `latest ${closed.length} of ${n.toLocaleString('en-US')}` : closed.length}</span>}</h3>
        <LoadFailed what="the closed trades" error={trades.error} onRetry={trades.refresh} stale={closed.length > 0} />
        {waits && <Waiting kind="table" />}
        {!waits && !unread && !closed.length && <p className={s.none}>No closed trades are shared now.</p>}
        {closed.length > 0 && <Closed list={closed} />}
      </section>
    </div>
  )
}
