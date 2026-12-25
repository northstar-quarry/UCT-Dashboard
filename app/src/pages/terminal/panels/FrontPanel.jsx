// FRONT: the market on one page (2026-12-23, the redesign's first page). A headline written from the sectors, the funds, and one
// card each for sectors, the member's own names, movers, themes, new highs and lows, options money and the next reports.
//
// ⭐ NO NEW NUMBER AND NO NEW ROUTE. Each card reads what its own tool reads, through that tool's model, and links to it: SCTR,
// SINCE, MOST, THMS, NHNL, TIDEH, ERNS. A stock's name opens that stock's page (pageKit.jsx StockName).
// ⛔ The sources close at different times, so every card names its own day; the page never claims one time for all of them.
import { useEffect, useMemo, useState } from 'react'
import { panelAsOf, usePanelFreshness } from '../../../components/terminal'
import useLivePrices from '../../../hooks/useLivePrices'
import useMarketOpen from '../../../hooks/useMarketOpen'
import useMyTickers from '../../../hooks/useMyTickers'
import { formatNumber } from '../../../lib/presentation/presentationPrimitives'
import { isWarmingBody, useEtDay, useMarketRead } from './marketRead'
import { etClock as etNow } from './useCloses'
import { THEMES_URL, themesOf } from './imovModel'
import { THEME_PERIODS, themeBoard } from './ThemeBoardPanel'
import { SECTOR_PERIODS, sectorRows, sectorsUrl } from './SectorsPanel'
import { MKTS_SNAPSHOT_URL, snapshotRead } from './marketsBoardModel'
import { CATALYSTS_URL, MOVERS_URL, VOLUME_URL, buildRows, defaultSort, filterRows, liveSymbols, sessionOf, sortRows } from './moversModel'
import { candidateDays, etClock, hasCounts, nhnlRead, nhnlUrl } from './nhnlModel'
import { tideHistoryRead, tideHistoryUrl } from './tideHistoryModel'
import { SESSION_HEADINGS, earningsSeasonRead, earningsSeasonUrl } from './earningsSeasonModel'
import { nextSession, shiftDay } from './earningsReactionsModel'
import { readSince, sinceUrl } from './sinceModel'
import { dayText } from './ratesModel'
import { BREADTH_URL, FUND_SYMS, PAGE_POLL_MS, STRIP_FUNDS, biggestReports, breadthLine, headline, moneyShort, themeEnds } from './frontModel'
import { Bars, Card, Pct, Picks, Quiet, StockName, cardWait, pct, tone, usePacedRead } from './pageKit'
import styles from './pages.module.css'

const SLOW_MS = 5 * 60 * 1000
const periods = (all) => Object.entries(all).map(([id, m]) => ({ id, label: m.chip }))
const THEME_PICKS = Object.keys(THEME_PERIODS).slice(0, 4).map((id) => ({ id, label: { '1D': 'Today', '1W': 'Week', '1M': 'Month', '3M': '3 months' }[id] || id }))
const MOVER_PICKS = [{ id: 'up', label: 'Up most' }, { id: 'down', label: 'Down most' }, { id: 'volume', label: 'Unusual volume' }]

function Strip() {
  const { prices } = useLivePrices(FUND_SYMS)
  const snap = useMarketRead(MKTS_SNAPSHOT_URL, { refreshInterval: PAGE_POLL_MS })
  const vix = snap.body ? snapshotRead(snap.body).vix : null
  return (
    <ul className={styles.strip} aria-label="The market now" data-testid="terminal-front-strip">
      {STRIP_FUNDS.map(([sym, name]) => {
        const p = prices[sym]
        const priced = p && p.price > 0
        return (
          <li key={sym}>
            <small>{name}</small>
            <strong>{priced ? formatNumber(p.price, { decimals: 2 }) : '—'}</strong>
            {priced ? <span className={styles.stripFoot}><Pct v={p.change_pct} /><small title={`The price of ${sym}, the fund that follows it`}>{sym}</small></span> : <small>No price right now</small>}
          </li>
        )
      })}
      <li>
        <small>Fear gauge (VIX)</small>
        <strong>{vix?.price || '—'}</strong>
        {vix?.price ? <span>{vix.chg || 'no change given'}</span> : <small>No price right now</small>}
      </li>
    </ul>
  )
}

function Top({ sectors }) {
  const breadth = useMarketRead(BREADTH_URL, { refreshInterval: SLOW_MS })
  const board = useMemo(() => sectorRows(sectors.body), [sectors.body])
  const line = useMemo(() => breadthLine(breadth.body), [breadth.body])
  return (
    <>
      <h2 className={styles.title} data-testid="terminal-front-headline">{headline(board.rows) || 'The market today'}</h2>
      <p className={styles.sub} data-testid="terminal-front-breadth">
        {line ? line.words : breadth.error ? 'The count of rising and falling stocks could not be read just now.' : breadth.loading ? 'Counting rising and falling stocks.' : 'No count of rising and falling stocks is held yet.'}
      </p>
    </>
  )
}

function Sectors({ today }) {
  const [period, setPeriod] = useState('Today')
  const other = useMarketRead(period === 'Today' ? null : sectorsUrl(period), { refreshInterval: SLOW_MS })
  const read = period === 'Today' ? today : other
  const body = read.body?.period === period ? read.body : null
  const rows = body ? sectorRows(body).rows.map((r) => ({ id: r.sym, name: r.name, v: r.pct, text: pct(r.pct) })) : []
  return (
    <Card title="Sectors" size="five" cmd="SCTR" more="All sectors" testId="terminal-front-sectors"
      picks={<Picks label="Sector period" options={periods(SECTOR_PERIODS)} value={period} onPick={setPeriod} />}>
      {cardWait({ ...read, body }, 'Sector performance') || (rows.length ? <Bars rows={rows} label={`Sectors, ${SECTOR_PERIODS[period].column.toLowerCase()}`} /> : <Quiet>No sector has a return in this answer.</Quiet>)}
    </Card>
  )
}

function Mine() {
  const mine = useMyTickers({ enabled: true })
  const names = useMemo(() => (mine.syms ? [...mine.syms].sort() : []), [mine.syms])
  const read = useMarketRead(names.length ? sinceUrl(names, 'week') : null)
  const ok = read.body?.status === 'ok'
  const told = useMemo(() => (ok ? readSince(read.body).changed : []), [ok, read.body])
  let body
  if (mine.state === 'error') body = <Quiet>Your names could not be read just now.</Quiet>
  else if (mine.state === 'loading') body = cardWait({}, 'your names')
  else if (!names.length) body = <Quiet>Add stocks to a watchlist, or flag them, and what changed on them shows here.</Quiet>
  else {
    body = cardWait({ ...read, body: read.body && (ok ? read.body : null), error: read.error || (read.body && !ok ? {} : null) }, 'What changed') || (told.length ? (
      <ul className={styles.list} data-testid="terminal-front-mine">
        {told.slice(0, 8).map((r) => (
          <li key={r.sym}>
            <StockName sym={r.sym} />
            <span>{r.changes.slice(0, 2).map((c) => c.text).join('. ')}</span>
            <span className={r.move === null ? undefined : tone(r.move)}>{r.move === null ? 'n/a' : pct(r.move, 1)}</span>
          </li>
        ))}
      </ul>
    ) : <Quiet>Nothing worth telling on your {names.length} {names.length === 1 ? 'name' : 'names'} in the past week.</Quiet>)
  }
  return (
    <Card title="What changed on my names" size="seven" cmd="SINCE WEEK" more="All my names" testId="terminal-front-since"
      note={ok ? `${dayText(read.body.from, { short: true })} to ${dayText(read.body.to, { short: true })}` : 'Past week'}>{body}</Card>
  )
}

/** Which day's moves the card shows: after the close they are still the regular day's (SESSION_COPY's basis). */
const MOVES_OF = Object.freeze({ regular: 'Today so far', pre: 'Before the open', post: "Today's regular session", closed: 'The last trading day' })

function Movers() {
  const session = sessionOf(useMarketOpen())
  const [lens, setLens] = useState('up')
  const movers = useMarketRead(MOVERS_URL, { refreshInterval: PAGE_POLL_MS })
  const cats = useMarketRead(CATALYSTS_URL, { refreshInterval: SLOW_MS })
  const vol = useMarketRead(VOLUME_URL, { refreshInterval: PAGE_POLL_MS })
  const src = useMemo(() => ({ movers: movers.body, catalysts: cats.body, volume: vol.body }), [movers.body, cats.body, vol.body])
  const syms = useMemo(() => liveSymbols(src), [src])
  const { prices } = useLivePrices(syms)
  const rows = useMemo(() => sortRows(filterRows(buildRows({ ...src, prices, session }), { lens, minPrice: 5 }), defaultSort(lens)).slice(0, 6), [src, prices, session, lens])
  const main = lens === 'volume' ? vol : movers
  return (
    <Card title="Movers" size="seven" cmd={{ up: 'MOST UP', down: 'MOST DOWN', volume: 'MOST VOLUME' }[lens]} more="All movers" testId="terminal-front-movers"
      note={`${MOVES_OF[session]}, stocks at $5 or more`} picks={<Picks label="Movers" options={MOVER_PICKS} value={lens} onPick={setLens} />}>
      {cardWait(main, 'Movers') || (rows.length ? (
        <div className={styles.tableBox}>
          <table className={styles.table} aria-label="Movers">
            <thead><tr><th scope="col">Stock</th><th scope="col">Price</th><th scope="col">Move</th><th scope="col">Volume</th><th scope="col" className={styles.phoneHide}>Why</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.sym}>
                  <td><StockName sym={r.sym} /></td>
                  <td>{formatNumber(r.last, { decimals: 2, absent: 'n/a' })}</td>
                  <td><Pct v={r.pct} /></td>
                  <td>{r.volVsAvg ? `${r.volVsAvg.toFixed(1)} times usual` : 'n/a'}</td>
                  <td className={styles.phoneHide}>{r.catalyst?.label || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <Quiet>{lens === 'volume' ? 'No stock is on unusual volume right now.' : 'No stock is on this list right now.'}</Quiet>)}
    </Card>
  )
}

function Themes() {
  const [period, setPeriod] = useState('1D')
  const read = usePacedRead(THEMES_URL, SLOW_MS, isWarmingBody)
  const themes = useMemo(() => themesOf(read.body), [read.body])
  const rows = useMemo(() => themeEnds(themeBoard(themes, THEME_PERIODS[period])).map((r) => ({ id: r.key, name: r.name, v: r.ret, text: pct(r.ret) })), [themes, period])
  return (
    <Card title="Themes" size="five" cmd="THMS" more="All themes" testId="terminal-front-themes"
      picks={<Picks label="Theme period" options={THEME_PICKS} value={period} onPick={setPeriod} />}>
      {cardWait(read, 'Themes') || (rows.length ? <Bars rows={rows} label="Best and worst themes" />
        : <Quiet>{isWarmingBody(read.body) ? 'The server is preparing the themes. They show here shortly.' : 'No theme has a return for this period.'}</Quiet>)}
    </Card>
  )
}

function HighsLows() {
  const today = useEtDay()
  const days = useMemo(() => candidateDays(today), [today])
  // Today's count, then the newest earlier session that has one: a day is asked for only once the one after it answered "none".
  const empty = (r) => !!r.body && !hasCounts(r.body)
  const a = useMarketRead(nhnlUrl(days[0]), { refreshInterval: PAGE_POLL_MS })
  const b = useMarketRead(empty(a) ? nhnlUrl(days[1]) : null)
  const c = useMarketRead(empty(a) && empty(b) ? nhnlUrl(days[2]) : null)
  const read = !empty(a) ? a : !empty(b) ? b : c
  const view = read.body && hasCounts(read.body) ? nhnlRead(read.body, { today }) : null
  const [hi, lo] = [view?.highs?.now ?? null, view?.lows?.now ?? null]
  return (
    <Card title="New highs and lows" cmd="NHNL" more="Through the day" testId="terminal-front-highs" note={view ? `${view.today ? 'Today' : view.dayText}, ${etClock(view.asOf)} ET` : null}>
      {cardWait(read, 'New highs and lows') || (view ? (
        <>
          <div className={styles.pair}>
            <div><strong className={styles.up}>{hi ?? 'n/a'}</strong>at a 52-week high</div>
            <div><strong className={styles.down}>{lo ?? 'n/a'}</strong>at a 52-week low</div>
          </div>
          {hi !== null && lo !== null && hi + lo > 0 ? <div className={styles.split} aria-hidden="true"><i style={{ flex: hi, background: 'var(--set-good)' }} /><i style={{ flex: lo, background: 'var(--set-bad)' }} /></div> : null}
        </>
      ) : <Quiet>No count is held for the last three weekdays.</Quiet>)}
    </Card>
  )
}

function OptionsMoney() {
  const read = useMarketRead(tideHistoryUrl('all'), { refreshInterval: SLOW_MS })
  const view = useMemo(() => (read.body ? tideHistoryRead(read.body) : null), [read.body])
  const rows = (view?.rows || []).filter((r) => r.net !== null).slice(0, 5).map((r) => ({ id: r.session, name: dayText(r.session, { short: true }), v: r.net, text: moneyShort(r.net) }))
  return (
    <Card title="Options money" cmd="TIDEH" more="Every day" note="Net premium by day" testId="terminal-front-options">
      {cardWait(read, 'Options money') || (rows.length ? <><Bars rows={rows} label="Net options premium by day" /><p className={styles.note}>Above zero leans bullish, below zero leans bearish.</p></> : <Quiet>No day of options money is held yet.</Quiet>)}
    </Card>
  )
}

/** Minutes past midnight in New York, looked at once a minute. */
function useEtMinute() {
  const [minute, setMinute] = useState(() => etNow().minutes)
  useEffect(() => {
    const t = setInterval(() => setMinute(etNow().minutes), 60 * 1000)
    return () => clearInterval(t)
  }, [])
  return minute
}

function Reports() {
  const today = useEtDay()
  const minute = useEtMinute()
  const [later, setLater] = useState(null)   // { today, date }: a later day, once nothing is left on the first one
  const date = later?.today === today ? later.date : null
  const read = usePacedRead(earningsSeasonUrl(date), SLOW_MS, isWarmingBody)
  const answer = useMemo(() => (read.body ? earningsSeasonRead(read.body) : null), [read.body])
  // while a later day is on its way the read still holds the finished one
  const view = date && answer?.state === 'ok' && answer.date !== date ? null : answer
  const ok = view?.state === 'ok'
  const { rows, more } = ok ? biggestReports(view, minute) : { rows: [], more: 0 }
  // the day is done: the next session, a week of them at most (a holiday week can hold several with nobody)
  const next = ok && !rows.length ? nextSession(view.date) : null
  useEffect(() => { if (next && next <= shiftDay(today, 7)) setLater({ today, date: next }) }, [next, today])
  return (
    <Card title="Next reports" size="last" cmd="ERNS" more="The whole day" note={ok ? dayText(view.date, { short: true }) : null} testId="terminal-front-reports">
      {cardWait({ ...read, body: view && read.body }, 'The next reports') || (rows.length ? (
        <>
          <ul className={styles.list}>
            {rows.map((r) => <li key={r.sym}><StockName sym={r.sym} /><span>{r.name || ''}</span><span className={styles.note}>{SESSION_HEADINGS[r.session]}</span></li>)}
          </ul>
          {more ? <p className={styles.note}>and {more} smaller {more === 1 ? 'company' : 'companies'}</p> : null}
        </>
      ) : <Quiet>{view?.state === 'computing' ? 'The server is preparing the next report day. It shows here shortly.' : ok ? 'Everyone on this day has reported.' : 'No report day is on the calendar right now.'}</Quiet>)}
    </Card>
  )
}

export default function FrontPanel() {
  const sectors = useMarketRead(sectorsUrl('Today'), { refreshInterval: SLOW_MS })
  usePanelFreshness(sectors.body ? panelAsOf('UCT market page', sectors.receivedAt) : null)
  return (
    <div className={`uct-sig ${styles.page}`} data-testid="terminal-front">
      <div className={styles.inner}>
        <Top sectors={sectors} />
        <Strip />
        <div className={styles.grid}>
          <Sectors today={sectors} />
          <Mine />
          <Movers />
          <Themes />
          <HighsLows />
          <OptionsMoney />
          <Reports />
        </div>
      </div>
    </div>
  )
}
