// The open book added up, in one line of figures: over the positions themselves (tabs/OpenPositionsTab.jsx), and on its own as a board
// widget (OpenBookSummary). An account that comes from a broker is told by its value and what can be spent; one kept by hand by how
// many positions there are. Whole dollars: a glance does not need the cents, and the rows have them.
import { money, moneySigned, percent } from '../../../lib/journal-2-0'
import PrivacyToggle from '../../../components/a11y/PrivacyToggle'
import DefaultSizeMarker from '../../../components/account/DefaultSizeMarker'
import useOpenBook from '../hooks/useOpenBook'
import useAccountHeadline from '../hooks/useAccountHeadline'
import { countStops, hiddenBook } from '../lib/openBook'
import FigureLine, { Beside, Stat } from './FigureLine'
import LoadFailed from './LoadFailed'
import { NoFigure, Signed } from './pageParts'
import s from './OpenBookStats.module.css'

const whole = (say, v) => say(Math.round(v)).replace(/\.00$/, '')
const NO_PRICES = 'There are no prices for them right now.'

/** A sum and what it is as a share of the account. */
function Sum({ value, share, dp }) {
  return <><span data-private>{whole(money, value)}</span>{share != null && <Beside>{percent(share, { dp })}</Beside>}</>
}

/** `stops`: how many of the positions have a stop, and how many have none. `chart`: { open, turn }: the account's value then opens its chart.
 *  `defaultSize`: the shares rest on an account size the member never set, and the strip says so. */
export default function OpenBookStats({ aggregates: a, noPrices, stops = null, headline = null, chart = null, defaultSize = false, loading = false }) {
  const wait = <span className={s.none}>—</span>
  const ofPrices = say => (loading ? wait : noPrices ? <NoFigure why={NO_PRICES} /> : say())
  const ofStops = say => (loading ? wait : stops && !stops.with ? <NoFigure why="No stops set." /> : say())
  const bare = stops?.without > 0 && stops.with > 0 ? ` ${stops.without === 1 ? '1 position has no stop and is' : `${stops.without} positions have no stop and are`} not in it.` : ''
  // An empty account still has a value; the rest would be a row of zeros.
  const empty = !loading && !a.count
  if (empty && !headline) return null
  return (
    <FigureLine aria-busy={loading || undefined}>
      {headline ? (
        <Stat lead title={headline.from || undefined} name={(
          <>
            {chart
              ? <button type="button" className={s.fold} aria-expanded={chart.open} title={chart.open ? 'Hide the chart' : 'Show it over time'} onClick={chart.turn}>
                  Account value
                  <svg width="10" height="10" viewBox="0 0 10 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 3.5l3 3 3-3" /></svg>
                </button>
              : 'Account value'}
            <PrivacyToggle size={15} />
          </>
        )}>
          <span data-private>{whole(money, headline.value)}</span>
          {headline.today != null && <Move of={{ dollar: headline.today, pct: headline.todayPct }} word={headline.word} />}
          {headline.after && <Move of={headline.after} word="after hours" />}
        </Stat>
      ) : <Stat name="Positions" title="What is open now, shares and options">{loading ? wait : a.count}</Stat>}
      {headline?.buyingPower != null && <Stat name="Buying power" title="What your broker lets you buy with right now"><span data-private>{whole(money, headline.buyingPower)}</span></Stat>}
      {!empty && <>
        <Stat name="Invested" title="What everything you hold is worth, and how much of your account that is">
          {ofPrices(() => <><Sum value={a.value} share={a.invested} dp={0} />{a.unpriced > 0 && <Beside under>{a.unpriced} without a price</Beside>}</>)}
        </Stat>
        <Stat name="Risk" title={`What you lose from your entries if every stop is hit.${bare}`}>{ofStops(() => <Sum value={a.risk} share={a.riskPercent} dp={1} />)}</Stat>
        <Stat name="Heat" title={`What you give back from here if every stop is hit.${bare}`}>{ofPrices(() => ofStops(() => <Sum value={a.heat} share={a.heatPercent} dp={1} />))}</Stat>
        <Stat name="Unrealized" title="What the open positions have made so far">{ofPrices(() => <Signed n={a.unrealized} data-private="">{whole(moneySigned, a.unrealized)}</Signed>)}</Stat>
      </>}
      <DefaultSizeMarker on={defaultSize} style={{ alignSelf: 'flex-end', justifySelf: 'start', fontSize: 11.5 }} />
    </FigureLine>
  )
}

/** What the day did to the account, in the member's own up and down colours. */
function Move({ of: { dollar, pct }, word }) {
  return <span className={s.move}><Signed n={dollar} title={pct == null ? undefined : percent(pct, { signed: true, dp: 2 })}><span data-private>{whole(moneySigned, dollar)}</span></Signed> {word}</span>
}

/** The board widget: the same strip, from the same hooks the positions read. */
export function OpenBookSummary({ settings }) {
  const book = useOpenBook(settings)
  const { headline } = useAccountHeadline(book)
  const { aggregates, noPrices, positions, defaultSize, waiting, error, failed, refreshPositions } = book
  // Only a book that was never read: one failed refresh (every 15 seconds) must not take the figures off the board.
  if (failed) return <LoadFailed compact what="your open positions" error={error} onRetry={refreshPositions} />
  if (waiting) return <p role="status">Loading your open positions…</p>
  if (!aggregates.count && !headline) return <p>{hiddenBook(book) || book.leftOut || 'No open positions.'}</p>
  return <OpenBookStats aggregates={aggregates} noPrices={noPrices} stops={countStops(positions)} headline={headline} defaultSize={defaultSize} />
}
