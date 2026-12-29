// One option up close: the contract last pressed on its color, or, for a stock nobody has picked one of, the most widely
// held one near its price about a month out. What it costs, where it breaks even, and what a buyer has at expiry.
// ⛔ Of the last close, never live, and nothing here places a trade.
import { useState } from 'react'
import CompanyLogo from '../../../../components/CompanyLogo'
import { formatCurrency } from '../../../../lib/presentation/presentationPrimitives'
import { fracPct, num, pctNum, signedPct } from '../../../optionsAnalytics/optionsFormat'
import Facts from '../../focus/Facts'
import { expiryLabel, strikeLabel, typeLabel } from '../../options/contractLabel'
import css from '../analysis/Analysis.module.css'
import { Say } from '../analysis/Frame'
import { placeEnd, ticksOf } from '../analysis/geometry'
import { Tip } from '../analysis/marks'
import { useSize } from '../analysis/useList'
import { CONTRACT } from '../widgetTypes'
import { QUOTES_AT, contractUrl, count, dayWords, quotesOf, rankOfUrl, usualUrl } from './asks'
import { bends, buyer, resultAt, span } from './contractMath'
import OptionFrame from './OptionFrame'
import own from './Options.module.css'
import { useChoose, useOptionAnswer } from './useOptions'

const cash = (v, decimals = 2) => formatCurrency(v, { decimals })
const whole = v => formatCurrency(v, { decimals: 0, grouping: true })
const made = v => (Math.abs(v) < 0.5 ? 'breaks even' : `${v > 0 ? 'makes' : 'loses'} ${whole(Math.abs(v))}`)

export default function ContractCard({ color, opts, onOptsChange }) {
  const { stock, contract } = useChoose(color)
  // A row of an open interest list has no quote of its own: the contract is asked for.
  const full = contract && contract.ask !== undefined ? contract : null
  const got = useOptionAnswer(full || !stock ? null : contract ? contractUrl(contract) : usualUrl(stock))
  const rank = useOptionAnswer(stock ? rankOfUrl(stock) : null).data?.ranked?.find(r => r.underlying === stock) || null
  const found = contract ? got.data?.rows?.find(r => r.contract === contract.contract) : got.data?.rows?.find(r => r.underlying === stock)
  const row = full || found || null
  const answer = full ? { data: { status: 'ok', session: full.session }, late: false, error: null, retry: got.retry } : got
  return (
    <OptionFrame type={CONTRACT} opts={opts} onOptsChange={onOptsChange} got={stock ? answer : { ...answer, data: { status: 'ok' }, late: false }}
      none={data => {
        if (!stock) return <Say text="Select a stock or a contract on this color and it shows here." />
        if (row) return null
        return <Say text={contract ? `${stock} ${expiryLabel(contract.expiration)} ${strikeLabel(contract.strike)} ${typeLabel(contract.type)} has no quote at the close of ${dayWords(data.session)}.` : `${stock} has no option near its price and about a month out at the close of ${dayWords(data.session)}.`} />
      }}
      foot={data => (row ? [`${contract ? '' : 'The most held near the price · '}${quotesOf(row.session || data.session)}`, `${contract ? '' : 'The contract with the most open interest up to 15% out of the money, two weeks to two months out. '}The quote, the greeks and the stock price are from the UCT options log. ${QUOTES_AT} The picture is what one contract bought at the ask is worth at expiry; it leaves out fees and what the contract is worth before then. The expected move is one standard deviation, from the implied volatility.`] : [])}>
      {() => <Card row={row} rank={rank} />}
    </OptionFrame>
  )
}

const Figure = ({ name, value, of }) => <div className={own.figure}><dt>{name}</dt><dd><b>{value}</b>{of && <span title={of}>{of}</span>}</dd></div>

function Card({ row: r, rank }) {
  const b = buyer(r)
  const move = b?.move == null ? null : `${r.underlying} ${b.move >= 0 ? 'up' : 'down'} ${pctNum(Math.abs(b.move), 1)}`
  return (
    <div className={own.card}>
      <div className={own.cardHead}>
        <CompanyLogo sym={r.underlying} size={26} round loading="lazy" />
        <div>
          <h3><b>{r.underlying}</b> {expiryLabel(r.expiration)} {strikeLabel(r.strike)} <em data-type={r.type}>{typeLabel(r.type)}</em></h3>
          <p title={QUOTES_AT}><Facts wrap text={[r.dte === 0 ? 'Expires that day' : `${count(r.dte)} ${r.dte === 1 ? 'day' : 'days'} left`, r.underlying_price != null && `stock at ${cash(r.underlying_price)}`, r.otm_pct != null && `${pctNum(Math.abs(r.otm_pct), 1)} ${r.otm_pct < 0 ? 'in' : 'out of'} the money`].filter(Boolean).join(' · ')} /></p>
        </div>
      </div>
      <div className={own.cardBody}>
        <dl className={own.figures}>
          <Figure name="Costs" value={b ? whole(b.cost) : '—'} of={b ? `${num(b.pay)} a share, at the ask` : 'No ask at the close'} />
          <Figure name="Breaks even at" value={b ? cash(b.even) : '—'} of={move} />
          <Figure name="IV" value={fracPct(r.iv, 0)} of={rank?.iv_rank != null ? `Rank ${num(rank.iv_rank, 0)} of 100` : null} />
          <Figure name="Expected move" value={b?.expected ? `±${cash(b.expected)}` : '—'} of={b?.expected ? `±${pctNum(b.expected / b.price * 100, 1)} by expiry` : null} />
          <Figure name="Delta" value={num(r.delta, 2)} of={r.delta == null ? null : `${whole(Math.abs(r.delta) * 100)} per $1 move`} />
          <Figure name="Spread" value={pctNum(r.spread_pct, 1)} of={`${num(r.bid)} bid, ${num(r.ask)} ask`} />
          <Figure name="Open interest" value={count(r.open_interest)} of={r.volume != null ? `${count(r.volume)} traded that day` : null} />
        </dl>
        {b && <AtExpiry b={b} name={r.underlying} />}
      </div>
    </div>
  )
}

const PAD = { left: 52, right: 12, top: 22, bottom: 20 }
/** What a buyer has made or lost at expiry, over the prices the stock could be at. */
function AtExpiry({ b, name }) {
  const [box, size] = useSize()
  const [at, setAt] = useState(null)
  const wide = size?.width || 0, high = size?.height || 0
  const [lo, hi] = span(b)
  // The gain has no end: what is drawn stops where the loss is still easy to see beside it.
  const top = Math.min(Math.max(resultAt(b, lo), resultAt(b, hi), b.cost * 0.5), b.cost * 4), bottom = -b.cost * 1.2
  const x = v => PAD.left + (v - lo) / (hi - lo) * (wide - PAD.left - PAD.right)
  const y = v => PAD.top + (top - Math.max(bottom, Math.min(top, v))) / (top - bottom) * (high - PAD.top - PAD.bottom)
  const zero = y(0), bend = bends(b, lo, hi, top)
  const part = (win, points = bend.area) => points.filter(v => (win ? resultAt(b, v) >= -1e-6 : resultAt(b, v) <= 1e-6))
  const line = list => list.map((v, i) => `${i ? 'L' : 'M'}${x(v).toFixed(1)},${y(resultAt(b, v)).toFixed(1)}`).join('')
  const area = list => (list.length > 1 ? `${line(list)}L${x(list.at(-1)).toFixed(1)},${zero}L${x(list[0]).toFixed(1)},${zero}Z` : '')
  const won = part(true), lost = part(false)
  const { ticks, step } = ticksOf(lo, hi, Math.max(2, Math.floor(wide / 90)))
  const names = [['Strike', b.strike, null], ['Even', b.even, null], b.price && ['Now', b.price, '']].filter(Boolean)
  const result = at == null ? null : resultAt(b, at)
  const point = e => { const r = e.currentTarget.getBoundingClientRect(), v = lo + (e.clientX - r.left - PAD.left) / (wide - PAD.left - PAD.right) * (hi - lo); setAt(v >= lo && v <= hi ? v : null) }
  const expected = b.expected && [Math.max(lo, b.price - b.expected), Math.min(hi, b.price + b.expected)]
  return (
    <figure className={own.expiry}>
      <figcaption>At expiry, for one contract bought{expected && <span><i aria-hidden="true" />Expected move</span>}</figcaption>
      <div ref={box} className={css.chart} role="img" onPointerMove={point} onPointerLeave={() => setAt(null)}
        aria-label={`At expiry one contract loses at most ${whole(b.cost)}, breaks even with ${name} at ${cash(b.even)}, and makes ${b.most == null ? 'more the higher it goes' : `at most ${whole(b.most)}`}.`}>
        {wide > 90 && high > 60 && (
          <svg width={wide} height={high} aria-hidden="true">
            {expected && <rect className={own.expected} x={x(expected[0])} y={PAD.top} width={x(expected[1]) - x(expected[0])} height={high - PAD.top - PAD.bottom} />}
            <path d={area(won)} className={own.won} /><path d={area(lost)} className={own.lost} />
            <line className={css.base} x1={PAD.left} x2={wide - PAD.right} y1={zero} y2={zero} />
            {[[top, whole(top)], [0, '$0'], [-b.cost, `-${whole(b.cost)}`]].map(([v, text]) => <text key={text} className={css.tick} x={PAD.left - 6} y={y(v) + 4} textAnchor="end">{text}</text>)}
            {ticks.map(v => <text key={v} className={css.tick} x={x(v)} y={high - 5} textAnchor="middle">{num(v, step < 1 ? 2 : 0)}</text>)}
            <path d={line(lost)} className={own.lostLine} /><path d={line(part(true, bend.line))} className={own.wonLine} />
            {names.map(([word, v, now], i) => {
              const spot = placeEnd(x(v), word, wide), crowd = names.some(([, o], j) => j < i && Math.abs(x(o) - x(v)) < 44)
              return (
                <g key={word}>
                  <line className={now === '' ? css.mine : css.median} x1={x(v)} x2={x(v)} y1={crowd ? PAD.top + 14 : PAD.top} y2={high - PAD.bottom} />
                  <text className={now === '' ? css.mineName : css.axisName} x={spot.x} y={crowd ? PAD.top + 11 : PAD.top - 7} textAnchor={spot.anchor}>{word}</text>
                </g>
              )
            })}
            {result != null && <circle className={css.seen} cx={x(at)} cy={y(result)} r={4} />}
          </svg>
        )}
        {result != null && <Tip x={x(at)} y={Math.max(0, y(result) - 20)} width={wide}><b>{name} at {cash(at)}</b><span>{b.price ? `${signedPct((at / b.price - 1) * 100, 1)} from here · ` : ''}<em>{made(result)}</em></span></Tip>}
      </div>
    </figure>
  )
}
