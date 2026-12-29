/**
 * How things stand now, as Compass sees them: rows with their names. The week so far and today, what to work on, the market,
 * and its reviews of the last trades, each a link to its trade. Nothing is drawn before it was read.
 *
 * `children`: rows that come first (what Compass wants the member to know or to decide).
 */
import { Link } from 'react-router-dom'
import { dateWord } from '../../../lib/journal-2-0'
import { renderInline } from '../lib/coachMarkdown'
import { plural, rText, sentence, toneOf } from './analytics/partWords'
import { optionHref } from './notebook/widgets/builtViews/drillLine'
import c from './compass/compass.module.css'

/** A result in whole dollars, its sign first: "+$5,010", "-$748", "$0". */
function Net({ value }) {
  const n = Math.round(value)
  return <span data-private data-tone={toneOf(n)}>{`${n > 0 ? '+' : n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-US')}`}</span>
}
const known = (v) => typeof v === 'number'
/** "4 trades, 3 won"; break-even trades are in the count and in neither side. */
function traded(t) {
  if (!t?.trade_count) return 'No closed trades'
  return [plural(t.trade_count, 'trade'), known(t.wins) && `${t.wins} won`, known(t.losses) && `${t.losses} lost`].filter(Boolean).join(', ')
}

export default function CompassOverview({ overview, children = null }) {
  if (!overview) return children ? <ul className={c.now}>{children}</ul> : null
  const { this_weeks_focus: focus, week_to_date: week, today, regime, recent_trade_reviews: reviews = [] } = overview
  return (
    <ul className={c.now}>
      {children}
      <li>
        <h3>Week so far</h3>
        <p className={c.line}>
          <b>{traded(week)}</b>
          {week?.trade_count > 0 && known(week.net_pnl_dollar) && <Net value={week.net_pnl_dollar} />}
          {week?.trade_count > 0 && known(week.avg_r) && <span>{rText(week.avg_r)} on average</span>}
        </p>
      </li>
      <li>
        <h3>Today{today?.date ? `, ${dateWord(today.date)}` : ''}</h3>
        <p className={c.line}>
          <b>{traded(today)}</b>
          {today?.trade_count > 0 && known(today.net_pnl_dollar) && <Net value={today.net_pnl_dollar} />}
          {today?.has_eod_recap ? <small>The recap is ready.</small> : today?.trade_count > 0 && <small>The recap is written at 4:30 PM ET.</small>}
        </p>
      </li>
      <li>
        <h3>This week’s focus</h3>
        <p className={c.line}>{focus ? <span>{renderInline(focus)}</span> : <small>Your next weekly review sets it.</small>}</p>
      </li>
      {/* `overview.regime` keeps its name; a member reads "exposure backdrop". */}
      {regime && (
        <li>
          <h3>Exposure backdrop</h3>
          <p className={c.line}>{sentence(String(regime).replace(/_/g, ' '))}</p>
        </li>
      )}
      {reviews.length > 0 && (
        <li>
          <h3>Its reviews of your last trades</h3>
          <ul className={c.trades}>
            {reviews.map((r) => (
              <li key={r.id}>
                <Link to={r.is_option ? optionHref(r.trade_id) : `/journal-2-0/trade/${encodeURIComponent(r.trade_id)}`}>
                  <b>{r.symbol || 'Trade'}</b>
                  {known(r.r_multiple) && <span data-tone={toneOf(r.r_multiple)}>{rText(r.r_multiple)}</span>}
                  {r.summary && <small>{renderInline(r.summary)}</small>}
                </Link>
              </li>
            ))}
          </ul>
        </li>
      )}
    </ul>
  )
}
