/**
 * What is open, as a table: shares and option strategies in one list. The figures, the columns and how they sort are in
 * lib/positionColumns.js; the table itself is BookTable.jsx.
 *
 * A press on a row shows it on the board's chart when one follows, and opens the position's own page when none does. The symbol
 * always opens the page, and the row's menu (`choicesFor`) holds everything that can be done with it.
 */
import { useMemo } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { currentPriceFor, dateWord, money, moneySigned, percent, shares as fmtShares } from '../../../lib/journal-2-0'
import { POSITIONS_SORT, PRIVATE_POSITIONS_COLUMNS, isFractional, positionFigures } from '../lib/positionColumns'
import { positionPage } from '../lib/positionChoices'
import { pickOfPosition, useBoardPick, useBoardPickedId } from '../lib/boardChart'
import useBookRows from '../lib/useBookRows'
import { thesisChipsEnabled } from '../lib/thesisChips'
import useThesisChips from '../hooks/useThesisChips'
import ThesisChip from './notebook/ThesisChip'
import BookTable from './BookTable'
import RowMenu from './RowMenu'
import { NoFigure, Signed } from './pageParts'
import b from './BookTable.module.css'
import t from './PositionsTable.module.css'

const NO_PRICE = 'There is no price for it right now.'
const NO_MARK = 'No price for it yet.'
const NO_MARK_BROKER = 'Its price comes with your broker’s next sync.'      // never for one logged by hand or moved out of the broker's account: no sync prices those
const NO_STOP = 'No stop set.'
const NO_SIZE = 'The size of your account is not known.'
const NOT_OPTIONS = 'Not worked out for options.'
const OF_STOP = new Set(['stop', 'stopDist', 'riskDollar', 'riskAcct', 'beSell', 'heat'])

/** Why a figure is not there: the first thing it is made of that is missing. */
function missing(key, p, is) {
  if (key === 'account') return 'The account is not known.'
  if (key === 'date') return p.entryEstimated ? 'Your broker did not say when it was opened.' : 'The entry date is not known.'
  if (OF_STOP.has(key)) {
    if (p.isOption) return NOT_OPTIONS
    if (is.stop == null) return NO_STOP
  }
  if (is.current == null && key !== 'riskAcct') return !p.isOption ? NO_PRICE : p.source === 'broker' ? NO_MARK_BROKER : NO_MARK
  if (key === 'beSell') return 'It has not made enough for that yet.'
  return NO_SIZE
}

/** One figure in words. */
function figure(key, v, p) {
  switch (key) {
    case 'side': return p.isOption || v !== 'Short' ? v : <span className={t.short}>{v}</span>
    case 'account': return <span className={b.name} title={v}>{v}</span>
    case 'date': return dateWord(v)
    case 'sharesCol': return p.isOption ? String(v) : fmtShares(v, isFractional(p))
    case 'entry': case 'current': case 'stop': return /* privacy: price */ money(v)
    case 'pnlDollar': return <Signed n={v}>{/* privacy: PRIVATE_POSITIONS_COLUMNS, masked by BookTable */ moneySigned(v)}</Signed>
    case 'pnlPercent': return <Signed n={v}>{percent(v, { signed: true, dp: p.isOption ? 1 : 2 })}</Signed>
    case 'accountPct': return percent(v, { dp: 1 })
    // Below zero the price is already through the stop: that is a warning, not a distance.
    case 'stopDist': return v < 0 ? <span className={t.through} title="The price is through the stop">{percent(v, { dp: 1 })}</span> : percent(v, { dp: 1 })
    case 'riskAcct': return percent(v, { dp: 2 })
    case 'beSell': return <>{fmtShares(v, isFractional(p))} <span className={t.share}>({percent(v / p.shares, { dp: 0 })})</span></>
    default: return /* privacy: risk and heat are PRIVATE_POSITIONS_COLUMNS, masked by BookTable */ money(v)
  }
}

export default function PositionsTable({ positions, prices, preferBrokerMarks = false, accountSize, accountNames = null, columns, choicesFor, boxRef = null }) {
  const navigate = useNavigate()
  const toChart = useBoardPick()
  const onChart = useBoardPickedId()
  // ⛔ The price the row SHOWS (the live one, else the broker's) is the price it sorts by: read twice, after hours the broker's rows
  // showed values and sorted as blanks. `preferBrokerMarks` is the flag the account's value was worked out with (useOpenBook).
  const rows = useMemo(
    () => positions.map((p) => ({ id: p.id, of: p, is: positionFigures(p, currentPriceFor(p, prices, preferBrokerMarks), accountSize, accountNames) })),
    [positions, prices, preferBrokerMarks, accountSize, accountNames],
  )
  const list = useBookRows(rows, POSITIONS_SORT)
  // A note's levels stand beside the shares they are about; an option's price is the contract's own, so it has none.
  const symbols = useMemo(() => [...new Set(positions.filter((p) => !p.isOption).map((p) => p.symbol))], [positions])
  const { chips } = useThesisChips(symbols)
  const notes = thesisChipsEnabled()

  // Where the Side column has no room, or is not wanted, a short still says that it is one: a loss with the price falling made no sense.
  const sided = columns.some((c) => c.key === 'side')
  const cell = (key, { of: p, is }) => {
    if (key !== 'symbol') return is[key] == null ? <NoFigure why={missing(key, p, is)} /> : figure(key, is[key], p)
    const chip = notes && !p.isOption ? chips[p.symbol] : null
    const short = !sided && /^short/i.test(p.side || '')
    const name = <Link className={t.name} to={positionPage(p)} title="Open the position" data-row-key={String(p.id)}>{p.symbol}</Link>
    return chip || short ? <span className={t.named}>{name}{short && <span className={t.way}>Short</span>}{chip && <ThesisChip chip={chip} currentPrice={is.current} />}</span> : name
  }
  return (
    <BookTable
      label="Open positions" list={list} columns={columns} cell={cell} masked={PRIVATE_POSITIONS_COLUMNS} boxRef={boxRef}
      // `data-hub-pos`: the joystick walks the rows as they stand on the screen (hub/sections/journalSection.js)
      rowProps={({ of: p }) => ({ 'data-hub-pos': String(p.id), 'data-on-chart': toChart && onChart === String(p.id) ? '' : undefined, 'data-picks-chart': toChart ? JSON.stringify(pickOfPosition(p)) : undefined })}
      onRow={({ of: p }) => { if (!toChart?.(pickOfPosition(p))) navigate(positionPage(p)) }}
      end={choicesFor && (({ of: p }) => <RowMenu name={p.symbol} items={choicesFor(p)} />)}
    />
  )
}
