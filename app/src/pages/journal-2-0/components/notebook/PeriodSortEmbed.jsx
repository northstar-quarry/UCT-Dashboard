import FrozenList from './FrozenList'
import useBoardWidgetLook from './useBoardWidgetLook'
import { embedAutoCaption } from '../../lib/widgetEmbedCore'
import { fmtStamp } from '../../../charts/widgets/captures/boardOpts'
import { isoDayText } from './captureStamp'

const GROUP = { theme: ['Themes', 'themes'], sector: ['Sectors', 'sectors'], industry: ['Industries', 'industries'] }
const day = (ymd) => { const s = String(ymd || ''); return s.length === 8 ? isoDayText(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6)}`) : '' }

/** A Custom-Period Sort in a note: the captured ranking (the widget itself is the full Watchlists table, a page-grade
 *  renderer, so like Scanner and Watchlist it draws as the shared frozen list). */
export default function PeriodSortEmbed({ attrs, height = 320 }) {
  const p = attrs?.params || {}
  const look = useBoardWidgetLook('periodsort')
  const rows = Array.isArray(p.rows) ? p.rows : []
  const [name, unit] = GROUP[p.group] || [p.title || 'Custom-Period Sort', 'stocks']
  return (
    <div style={{ height, overflow: 'hidden' }} role="figure" aria-label={embedAutoCaption(attrs)}>
      <FrozenList
        title={`${name}, ${day(p.start)} to ${day(p.end)}`}
        subtitle={p.total > rows.length ? `top ${rows.length} of ${Number(p.total).toLocaleString('en-US')} ${unit}` : `${rows.length} ${unit}`}
        asOf={fmtStamp(p.asof) && `as of ${fmtStamp(p.asof).replace(/ ET$/, '')}`}
        rows={rows}
        look={look}
      />
    </div>
  )
}
