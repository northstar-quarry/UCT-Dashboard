/**
 * The report: a page of paper, white in every theme, to read, to print or to save as a PDF. The account, the time and the
 * parts it holds are in its address (GenerateReportModal.jsx).
 *
 *   - Nothing is drawn before the results were read; a read that failed says so, with Try again.
 *   - Printing gives every page and only the paper: the app's frame is as high as the window and hides the rest, so while
 *     the paper is open everything it stands in is marked for the print rule that opens it up (ReportPage.module.css).
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import useSWR from 'swr'
import { dateWord, money } from '../../../lib/journal-2-0'
import { formatETFull } from '../../../utils/timeAgo'
import Waiting from '../board/Waiting'
import useJ2Accounts from '../hooks/useJ2Accounts'
import { fmtSignedDollar, fmtSignedPct, tradeDay } from '../lib/calendar'
import { dayInOnePiece, optionClosedToRow } from '../lib/optionCalcs'
import { REPORT_PARTS, REPORT_PERIODS } from '../lib/reportParts'
import { WORDING } from '../lib/sampleSize'
import { closedLast, netOf, RESULTS } from '../lib/tradeLog'
import LoadFailed from './LoadFailed'
import WrappedDoor from './WrappedDoor'
import PaperLine from './analytics/PaperLine'
import { factorText, hourWord, noTimeText, plural, rateText, rText, sentence, tooFew, toneOf, weekdayWord, whole } from './analytics/partWords'
import { Figure, Figures } from './analytics/parts'
import p from './analytics/parts.module.css'
import s from './ReportPage.module.css'

const fetcher = (url) => fetch(url, { credentials: 'include' }).then((r) => {
  if (!r.ok) throw new Error(`${r.status}`)
  return r.json()
})
const READ = { revalidateOnFocus: false }   // the paper does not change under the reader
const long = (day) => dateWord(day, 0)      // a day with its year, whatever year it is
const pct = (v) => `${Math.round(v * 100)}%`

export default function ReportPage() {
  const [search] = useSearchParams()
  const [from, to, accountId] = ['from', 'to', 'account_id'].map((k) => search.get(k))
  const parts = search.has('sections') ? search.get('sections').split(',') : REPORT_PARTS.map(([key]) => key)
  const inAccount = accountId ? { account_id: accountId } : {}
  const results = useSWR(`/api/j2/analytics?${new URLSearchParams({ ...inAccount, ...(from && { date_from: from }), ...(to && { date_to: to }) })}`, fetcher, READ)
  // The trades themselves stand in two lists: shares, and the option trades that are over. The sums hold both.
  const shares = useSWR(`/api/j2/trades?${new URLSearchParams(inAccount)}`, fetcher, READ)
  const options = useSWR(`/api/j2/options?${new URLSearchParams(inAccount)}`, fetcher, READ)
  const { accounts } = useJ2Accounts()

  const trades = useMemo(() => [...(shares.data?.trades ?? []), ...(options.data?.strategies ?? []).filter((s) => s.status !== 'open').map(optionClosedToRow)]
    .map((t) => ({ ...t, day: tradeDay(t.exitDate) || '' }))
    .filter((t) => t.day && (!from || t.day >= from) && (!to || t.day <= to))
    .sort((a, b) => closedLast(b, a)), [shares.data, options.data, from, to])
  const log = {
    error: (!shares.data && shares.error) || (!options.data && options.error) || null,
    waiting: (!shares.data && !shares.error) || (!options.data && !options.error),
    again: () => { shares.mutate(); options.mutate() },
  }

  if (!results.data) {
    return (
      <div className={s.before}>
        {results.error ? <LoadFailed what="your report" error={results.error} onRetry={() => results.mutate()} /> : <Waiting kind="table" n={8} />}
      </div>
    )
  }
  const account = accountId ? accounts.find((a) => a.id === accountId)?.name : 'All accounts'
  // An address without a period holds every trade. (Until 2026-12-30 it said "This month" above them.)
  const period = REPORT_PERIODS.find(([key]) => key === (search.get('period') || (from || to ? null : 'all')))?.[1]
  return (
    <Paper accountId={accountId} about={[account, period, from && to && `${long(from)} to ${long(to)}`].filter(Boolean)}>
      {results.data.tradeCount === 0
        ? <p className={s.none}>No trades in this period.</p>
        : <Parts a={results.data} parts={parts} trades={trades} log={log} />}
    </Paper>
  )
}

/** The sheet: what it is about, what is in it, and above it, on screen only, what can be done with it. */
function Paper({ accountId, about, children }) {
  const sheet = useRef(null)
  const go = useNavigate()
  const [made] = useState(() => formatETFull(Date.now()))
  useEffect(() => {
    const path = []
    for (let el = sheet.current.parentElement; el; el = el.parentElement) { el.setAttribute('data-print-path', ''); path.push(el) }
    return () => path.forEach((el) => el.removeAttribute('data-print-path'))
  }, [])
  // The name of the tab is the name a browser gives the PDF.
  const name = ['Trading report', ...about].join(', ')
  useEffect(() => {
    const was = document.title
    document.title = name
    return () => { document.title = was }
  }, [name])
  // A browser closes only a tab that a page opened; in any other one this leads back to the Journal.
  const close = () => { window.close(); setTimeout(() => { if (!window.closed) go('/journal') }, 200) }
  return (
    <div ref={sheet} className={s.wrap}>
      <div className={s.bar}>
        <WrappedDoor accountId={accountId} />
        <button type="button" className={p.btn} data-main="" onClick={() => window.print()}>Print or save as PDF</button>
        <button type="button" className={p.btn} onClick={close}>Close</button>
      </div>
      <header className={s.header}>
        <h1>Trading report</h1>
        <p>{about.map((words) => <span key={words}>{words}</span>)}</p>
      </header>
      {children}
      <footer className={s.footer}>{`Made in the UCT Journal on ${made}`}</footer>
    </div>
  )
}

function Section({ name, hint, children }) {
  return (
    <section className={s.section}>
      <h2>{name}{hint && <small>{hint}</small>}</h2>
      {children}
    </section>
  )
}

/** Rows on paper. `columns`: `[name, cell(row), { text?, money?, sign?(row), result?, top?, low? }]`; one that is not `text`
 *  stands at the right. More than four do not fit a phone: there a row is its name (with the `top` ones beside it) and its
 *  `result`, and the rest in small words under them, the `low` ones last and without their column's name. */
function Table({ columns, rows, keyOf }) {
  const alone = !columns.some(([, , o]) => o?.top)
  const place = (o, i) => (o.result ? 'result' : o.low ? 'low' : i > 0 && !o.top ? undefined : alone ? 'name' : 'top')
  return (
    <div className={s.scroll}>
      <table className={s.table} data-wide={columns.length > 4 || undefined}>
        <thead><tr>{columns.map(([name, , o = {}]) => <th key={name} scope="col" className={o.text ? undefined : s.right}>{name}</th>)}</tr></thead>
        <tbody>
          {rows.map((r) => (
            <tr key={keyOf(r)}>
              {columns.map(([name, cell, o = {}], i) => {
                const said = cell(r)
                return <td key={name} className={o.text ? undefined : s.right} data-label={name} data-place={place(o, i)} data-unknown={said === '—' || undefined} data-tone={toneOf(o.sign?.(r))}><span data-private={o.money || undefined}>{said}</span></td>
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const PNL = (of) => ['P&L', (r) => fmtSignedDollar(of(r)), { money: true, sign: of, result: true }]   // privacy: a money column (Table)
const TRADES = ['Trades', (r) => r.tradeCount.toLocaleString('en-US')]
const FEW = sentence(WORDING.too_few)
/** A win rate with its count. The results give the share alone; the count is that of the trades themselves, where it agrees. */
const RATE = (trades, isIn) => ['Win rate', (r) => {
  if (r.winRate == null) return '—'
  const of = (result) => trades.filter((t) => isIn(t, r) && t.result === result).length
  const [won, lost] = [of('Win'), of('Loss')]
  return Math.abs(won / (won + lost) - r.winRate) < 0.005 ? rateText(r.winRate, won + lost, won) : pct(r.winRate)
}]
/** Setups or symbols. Which of them stand on too few trades to judge is said once where all of them do. */
function Groups({ title, name, of, rows, trades, columns = [] }) {
  const allFew = rows.every((r) => tooFew(r.tradeCount))
  const counted = trades.filter((t) => !t.analyticsExcluded)
  return (
    <Section name={title} hint={allFew ? FEW : null}>
      <Table rows={rows} keyOf={of} columns={[
        [name, (r) => <>{of(r)}{!allFew && tooFew(r.tradeCount) && <small>{FEW}</small>}</>, { text: true }],
        TRADES, RATE(counted, (t, r) => of(t) === of(r)), ...columns, PNL((r) => r.totalPnl),
      ]} />
    </Section>
  )
}

function Parts({ a, parts, trades, log }) {
  const { kpis, curve } = a.equity
  const { long: bought, short: sold } = a.distribution.longVsShort
  const net = (bought?.totalPnl ?? 0) + (sold?.totalPnl ?? 0)
  const score = a.edgeScore?.score
  const c = a.edgeScore?.components || {}      // null when every trade broke even: there is no win rate to speak of
  const decided = a.risk?.decisiveCount ?? 0
  const uncounted = trades.filter((t) => t.analyticsExcluded).length

  // The equity curve and the results of each day are one list of days.
  const [asCurve, asDays] = [parts.includes('equity'), parts.includes('daily')]
  const days = useMemo(() => {
    const byDay = new Map()
    const at = (day) => byDay.get(day) || byDay.set(day, { day }).get(day)
    if (asCurve) curve.forEach((d) => Object.assign(at(d.date), { balance: d.equity, drawdown: d.drawdown }))
    if (asDays) a.performance.byDay.forEach((d) => Object.assign(at(d.date), { pnl: d.pnl }))
    return [...byDay.values()].sort((x, y) => x.day.localeCompare(y.day))
  }, [a, curve, asCurve, asDays])
  const hours = a.performance.hourly.filter((h) => h.tradeCount > 0)
  const noTime = a.tradeCount - hours.reduce((n, h) => n + h.tradeCount, 0)
  const quantity = trades.some((t) => t.isOption) ? 'Quantity' : 'Shares'      // an option trade's are contracts
  const { bySetup = [], bySymbol = [] } = a.attribution

  return (
    <>
      {parts.includes('summary') && (
        <Section name="Summary">
          <Figures>
            <Figure label="Net P&L" value={fmtSignedDollar(net)} sign={net} money lead />
            <Figure label="Trades" value={a.tradeCount.toLocaleString('en-US')} />
            <Figure label="Win rate" value={rateText(c.winRate, decided, Math.round((c.winRate ?? 0) * decided))} />
            <Figure label="Peak P&L" value={fmtSignedDollar(kpis.peakPnl)} sign={kpis.peakPnl} money />
            <Figure label="Max drawdown" value={fmtSignedDollar(kpis.maxDrawdown)} sign={kpis.maxDrawdown} money note={fmtSignedPct(kpis.maxDrawdownPct, 1)} />
          </Figures>
          {score != null && <p className={s.note}>{`Edge score ${score.toFixed(3)}: win rate ${pct(c.winRate)} × profit factor ${factorText(c.profitFactor)} × R consistency ${pct(c.rConsistency)}.`}</p>}
        </Section>
      )}
      {asCurve && curve.length > 1 && <Section name="Equity curve"><PaperLine label="Balance" points={curve.map((d) => ({ day: d.date, value: d.equity }))} /></Section>}
      {parts.includes('dow') && (
        <Section name="By weekday">
          <Table rows={a.performance.dayOfWeek} keyOf={(d) => d.day} columns={[['Day', (d) => weekdayWord(d.day), { text: true }], TRADES, PNL((d) => d.pnl)]} />
        </Section>
      )}
      {parts.includes('hourly') && hours.length > 0 && (
        <Section name="By hour" hint="New York time, by when the trade was closed">
          <Table rows={hours} keyOf={(h) => h.hour} columns={[['Hour', (h) => hourWord(h.hour), { text: true }], TRADES, PNL((h) => h.pnl)]} />
          {noTime > 0 && <p className={s.note}>{noTimeText(noTime)}</p>}
        </Section>
      )}
      {parts.includes('bySetup') && bySetup.length > 0 && (
        <Groups title="By setup" name="Setup" of={(r) => r.setup} rows={bySetup} trades={trades} columns={[['Average R', (r) => rText(r.avgR), { sign: (r) => r.avgR }]]} />
      )}
      {parts.includes('bySymbol') && bySymbol.length > 0 && (
        <Groups title="By symbol" name="Symbol" of={(r) => r.underlying ?? r.symbol} rows={bySymbol} trades={trades} columns={[
          ['Average P&L', (r) => (r.avgPnl == null ? '—' : fmtSignedDollar(r.avgPnl)), { money: true, sign: (r) => r.avgPnl }],   // privacy: a money column (Table)
        ]} />
      )}
      {days.length > 0 && (
        <Section name="Day by day">
          <Table rows={days} keyOf={(d) => d.day} columns={[
            ['Day', (d) => long(d.day), { text: true }],
            asDays && ['P&L', (d) => (d.pnl == null ? '—' : fmtSignedDollar(d.pnl)), { money: true, sign: (d) => d.pnl }],   // privacy: a money column (Table)
            asCurve && ['Balance', (d) => money(d.balance), { money: true }],   // privacy: a money column (Table)
            asCurve && ['Drawdown', (d) => (d.drawdown == null ? '—' : fmtSignedDollar(d.drawdown)), { money: true }],   // privacy: a money column (Table)
          ].filter(Boolean)} />
        </Section>
      )}
      {parts.includes('trades') && (
        <Section name="Every trade" hint={trades.length ? plural(trades.length, 'trade') : null}>
          {log.error && <LoadFailed what="the list of trades" error={log.error} onRetry={log.again} />}
          {log.waiting && !log.error && <Waiting kind="table" n={6} />}
          {trades.length > 0 && (
            <Table rows={trades} keyOf={(t) => (t.isOption ? `option ${t.id}` : t.id)} columns={[
              ['Closed', (t) => whole(long(t.day)), { text: true }], ['Symbol', (t) => dayInOnePiece(t.symbol), { text: true, top: true }], ['Side', (t) => whole(t.side || '—'), { text: true, top: true }],
              [quantity, (t) => t.shares?.toLocaleString('en-US') ?? '—'],
              ['Entry', (t) => money(t.entryPrice)],   // privacy: a price, not an amount of the member's
              ['Exit', (t) => money(t.exitPrice)],     // privacy: a price, not an amount of the member's
              ['Setup', (t) => t.setup || '—', { text: true, low: true }], ['R', (t) => rText(t.rMultiple), { low: true }], PNL(netOf), ['Result', (t) => RESULTS[t.result] || '—', { text: true, low: true }],
            ]} />
          )}
          {uncounted > 0 && <p className={s.note}>{`${plural(uncounted, 'trade')} in this list ${uncounted === 1 ? 'is' : 'are'} not counted in the results above.`}</p>}
        </Section>
      )}
    </>
  )
}
