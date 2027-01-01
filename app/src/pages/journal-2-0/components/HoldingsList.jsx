/**
 * What is open, as a list: a row each with the company's mark, how much is held, its last month and what it has made. Shares first,
 * then option strategies, the ones that run out soonest first. On a phone this is how the open book is shown; elsewhere it is one of
 * two ways (the other is PositionsTable.jsx).
 *
 * The whole row opens the position's page. Beside a chart that follows (a Journal board) the row shows it on the chart and the symbol
 * opens the page. On that page itself (`here`) a row opens nothing. Everything else that can be done with it is in the row's menu
 * (`choicesFor`; absent where the list is only read). The rows themselves are BookList.jsx.
 */
import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import Sparkline from '../../../components/Sparkline'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'
import { DESC, ariaSortFor, nextSort } from '../../../lib/presentation/dataGrid'
import { money, percent, shares as fmtShares } from '../../../lib/journal-2-0'
import useHoldingsSparklines from '../hooks/useHoldingsSparklines'
import useThesisChips from '../hooks/useThesisChips'
import { pickOfPosition, rowsAhead, useBoardPick, useBoardPickedId } from '../lib/boardChart'
import { SORT_OPTIONS, buildEquityRows, sortRows } from '../lib/holdingsRows'
import { optionToRow } from '../lib/openBook'
import { computeDaysToExpiration, dayInOnePiece } from '../lib/optionCalcs'
import { isFractional } from '../lib/positionColumns'
import { positionPage } from '../lib/positionChoices'
import { thesisChipsEnabled } from '../lib/thesisChips'
import ThesisChip from './notebook/ThesisChip'
import BookList, { BookRow } from './BookList'
import RowMenu from './RowMenu'
import l from './BookList.module.css'
import s from './HoldingsList.module.css'

// TERM-065: the direction button asks the DataGrid seed which way the sort turns (the same key flips) and how to say it.
// Parity: lib/presentation/dataGrid/pageGrids2.seedParity.test.js
// eslint-disable-next-line react-refresh/only-export-components
export const flipHoldingsSort = (sort) => nextSort(sort, sort.key)
// eslint-disable-next-line react-refresh/only-export-components
export const holdingsSortWords = (sort) => ariaSortFor(sort, sort.key)

const SORTS = SORT_OPTIONS.map((o) => ({ value: o.key, label: o.label }))
const SORT_STORAGE_KEY = 'uct.j2.holdings.sort'
const DEFAULT_SORT = { key: 'marketValue', dir: 'desc' }
const NONE = []

function loadSort() {
  try {
    const raw = JSON.parse(localStorage.getItem(SORT_STORAGE_KEY))
    if (raw && SORT_OPTIONS.some((o) => o.key === raw.key) && ['asc', 'desc'].includes(raw.dir)) return raw
  } catch { /* corrupt or no storage: the default */ }
  return DEFAULT_SORT
}

/** "today", "1 day", "12 days": how long an option still runs. */
const daysWords = (n) => (n < 0 ? 'expired' : n === 0 ? 'last day' : `${n} ${n === 1 ? 'day' : 'days'}`)
const SOON = 5

export default function HoldingsList({ positions = NONE, optionStrategies = NONE, prices = null, optionMarks = null, preferBrokerMarks = false, accountNames = null, choicesFor = null, here = false }) {
  const [sort, setSort] = useState(loadSort)
  const todayIso = useMemo(() => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), [])
  const rows = useMemo(
    () => sortRows(buildEquityRows(positions, prices, todayIso, preferBrokerMarks), sort.key, sort.dir),
    [positions, prices, todayIso, sort, preferBrokerMarks],
  )
  const byKey = useMemo(() => new Map(positions.map((p) => [`e-${p.id}`, p])), [positions])
  const options = useMemo(
    () => optionStrategies.map((o) => ({ ...optionToRow(o, optionMarks), days: computeDaysToExpiration(o.legs) })).sort((a, b) => (a.days ?? 9e9) - (b.days ?? 9e9)),
    [optionStrategies, optionMarks],
  )
  const symbols = useMemo(() => positions.map((p) => p.symbol), [positions])
  const { closes } = useHoldingsSparklines(symbols)
  const { chips } = useThesisChips(symbols)      // one read for every holding's note
  const inAccount = (p) => (accountNames?.has(p.accountId) ? ` · ${accountNames.get(p.accountId)}` : '')
  const notes = thesisChipsEnabled()

  if (!rows.length && !options.length) {
    return (
      <p className={s.none} role="status" data-testid="holdings-empty" data-nothing="">
        No open positions. Press Log trade, at the top, to add one, or <Link to="/settings?section=connections">connect your broker</Link> and they come in by themselves.
      </p>
    )
  }

  const saveSort = (next) => {
    setSort(next)
    try { localStorage.setItem(SORT_STORAGE_KEY, JSON.stringify(next)) } catch { /* private mode */ }
  }

  return (
    <div className={s.wrap}>
      {rowsAhead()}
      {rows.length > 0 && (
        <section aria-label="Stocks and ETFs">
          <div className={s.head}>
            <h3 className={s.name}>{options.length ? 'Stocks and ETFs' : `${rows.length} ${rows.length === 1 ? 'position' : 'positions'}`}</h3>
            <div className={s.sort}>
              <ChoiceMenu ariaLabel="Sort by" value={sort.key} options={SORTS} btnClassName={s.sortBy} onChange={(key) => saveSort({ ...sort, key })} />
              <button type="button" className={s.dir} aria-label={`Sort direction: ${holdingsSortWords(sort)}`} title={sort.dir === DESC ? 'Biggest first' : 'Smallest first'} onClick={() => saveSort(flipHoldingsSort(sort))}>
                <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={sort.dir === DESC ? 'M6 2v8M3 7l3 3 3-3' : 'M6 10V2M3 5l3-3 3 3'} />
                </svg>
              </button>
            </div>
          </div>
          <BookList>
            {rows.map((row) => {
              const of = byKey.get(row.key)
              return (
                <Row key={row.key} of={of} rowKey={row.key} choicesFor={choicesFor} here={here}
                  chip={notes && chips[row.symbol] ? <ThesisChip chip={chips[row.symbol]} currentPrice={row.price} /> : null}
                  held={<>{row.side === 'Short' ? 'Short ' : ''}<span data-private="short">{fmtShares(row.shares, isFractional(of))}</span> shares{inAccount(of)}</>}
                  spark={closes[row.sparkKey]}
                  made={row.totalReturnDollar} madePct={row.totalReturnPct} dp={2}
                  price={row.price} today={row.changePct}
                />
              )
            })}
          </BookList>
        </section>
      )}
      {options.length > 0 && (
        <section aria-label="Options">
          {rows.length > 0 && <div className={s.head}><h3 className={s.name}>Options</h3></div>}
          <BookList>
            {options.map((o) => (
              <Row key={`o-${o.id}`} of={o} rowKey={null} choicesFor={choicesFor} here={here}
                held={<>{o.side} · <span data-private="short">{o.shares}</span> {o.shares === 1 ? 'contract' : 'contracts'}{o.days != null && <> · <span className={o.days <= SOON ? s.soon : undefined}>{daysWords(o.days)}</span></>}{inAccount(o)}</>}
                made={o.optPnlDollar} madePct={o.optPnlPercent} dp={1}
                price={o.optCurrent}
              />
            ))}
          </BookList>
        </section>
      )}
    </div>
  )
}

/** Why there is no result yet. A sync brings a price for what the broker holds, never for an option logged by hand or moved out of the broker's account. */
const noPriceOf = (p) => (!p.isOption ? 'There is no price for it right now.' : p.source === 'broker' ? 'Its price comes with your broker’s next sync.' : 'No price for it yet.')

/** One row. `rowKey`: what the joystick knows it by (hub/sections/journalSection.js); an option strategy has none in this list. */
function Row({ of: p, rowKey, chip = null, held, spark = null, made, madePct, dp, price, today = null, choicesFor, here }) {
  const toChart = useBoardPick()
  const lit = useBoardPickedId() === String(p.id)
  const to = positionPage(p)
  return (
    <BookRow
      sym={p.underlying || p.symbol} find={p.symbol} lit={toChart != null && lit} chip={chip} under={held} opens={p.isOption || toChart || here ? null : p.symbol}
      cover={here ? null : toChart
        ? <button type="button" className={l.cover} aria-label={`Show ${p.symbol} on the chart`} title="Show on the chart" data-hub-pos={rowKey ?? undefined} data-picks-chart={JSON.stringify(pickOfPosition(p))} onClick={() => toChart(pickOfPosition(p))} />
        : <Link className={l.cover} to={to} aria-label={`${p.symbol} position detail`} data-hub-pos={rowKey ?? undefined} data-row-key={String(p.id)} />}
      name={toChart && !here ? <Link className={l.open} to={to} title="Open the position" data-row-key={String(p.id)}>{dayInOnePiece(p.symbol)}</Link> : dayInOnePiece(p.symbol)}
      middle={<Sparkline values={spark} width={96} height={28} />}
      made={made} pct={madePct} dp={dp} why={noPriceOf(p)}
      beneath={<>{price == null ? 'No price' : /* privacy: price */ money(price)}{today != null && <> · {percent(today, { dp: 2, signed: true, isRatio: false })} today</>}</>}
      menu={choicesFor && <RowMenu name={p.symbol} items={choicesFor(p)} rowKey={here ? String(p.id) : null} />}
    />
  )
}
