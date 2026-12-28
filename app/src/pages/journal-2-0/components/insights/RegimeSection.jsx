/**
 * Insights, Market backdrop: how trades turned out by how the market stood when they were entered (`regime.byRegime` of GET
 * /api/j2/analytics). The words for a backdrop are lib/blocks/regimeWords.js's; this file owns its colour and its sentence.
 * A trade that has none (imported, or logged before it was kept) is counted out loud and in no row.
 */
import { regimeWord } from '../../lib/blocks/regimeWords'
import { fmtSignedDollar } from '../../lib/calendar'
import { plural, rateText, rText } from '../analytics/partWords'
import { Nothing, Part, StatTable } from '../analytics/parts'
import p from '../analytics/parts.module.css'
import s from './RegimeSection.module.css'

// From the best to the worst.
const BACKDROPS = {
  green: 'Most stocks are rising: the market helps.',
  amber: 'Mixed: some rise, some fall.',
  orange: 'Weakening: fewer and fewer stocks hold up.',
  red: 'Most stocks are falling: the market works against you.',
}
const known = (id) => Object.hasOwn(BACKDROPS, id)
const Name = ({ id }) => <span className={s.name}><i data-backdrop={known(id) ? id : undefined} />{known(id) ? regimeWord(id) : 'Unknown'}</span>

export default function RegimeSection({ analytics }) {
  const rows = Array.isArray(analytics?.regime?.byRegime) ? analytics.regime.byRegime : []
  const without = analytics?.regime?.unknownCount || 0
  return (
    <Part
      title="Results by market backdrop"
      help={(
        <>
          <p>How friendly the market was on the day you entered.</p>
          <ul className={s.meanings}>{Object.entries(BACKDROPS).map(([id, words]) => <li key={id}><Name id={id} /><span>{words}</span></li>)}</ul>
        </>
      )}
    >
      {rows.length
        ? (
          <StatTable
            label="Results by market backdrop" rows={rows} keyOf={(r) => r.regime} countOf={(r) => r.tradeCount || 0}
            columns={[
              { key: 'name', label: 'Backdrop', cell: (r) => <Name id={r.regime} /> },
              { key: 'per', label: 'Expectancy', main: true, money: true, bar: (r) => r.expectancy, sign: (r) => r.expectancy, cell: (r) => (r.expectancy == null ? '—' : fmtSignedDollar(r.expectancy)) }, // privacy: a money column (StatTable)
              { key: 'n', label: 'Trades', cell: (r) => r.tradeCount || 0 },
              { key: 'rate', label: 'Win rate', cell: (r) => rateText(r.winRate, r.tradeCount) },
              { key: 'r', label: 'Average R', cell: (r) => rText(r.avgR) },
            ]}
          />
        )
        : <Nothing>No trades with a market backdrop yet. Every trade you log on a day with a market reading is counted here.</Nothing>}
      {without > 0 && <p className={p.foot}>{plural(without, 'trade')} {without === 1 ? 'has' : 'have'} no backdrop, imported or logged before it was kept, and {without === 1 ? 'is' : 'are'} not in {rows.length > 1 ? 'any row' : 'it'}.</p>}
    </Part>
  )
}
