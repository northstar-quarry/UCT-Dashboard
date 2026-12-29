// The Charts widgets a note draws from lists and text, in ONE lazy module (WidgetEmbedView's `pick`, keyed by widget id):
// a kind costs the Notebook's first open a row, not a chunk. H/L Pulse and Market Map are in boardPlots.js, so a note with
// only a list never loads the chart library.
import NewHighsLowsWidget from '../../../charts/widgets/NewHighsLowsWidget'
import VolumeScanWidget from '../../../charts/widgets/VolumeScanWidget'
import ProfileWidget from '../../../charts/widgets/ProfileWidget'
import OptionsFlowWidget from '../../../charts/widgets/OptionsFlowWidget'
import boardEmbed from './FrozenBoardWidget'

const count = (n) => Number(n).toLocaleString('en-US')
/** What a kept flow list was of: "Market, biggest, calls, $500K or more". */
const flowOf = ({ scope, symbol, lead, filters: f }) => [
  scope === 'symbol' ? symbol : 'Market', lead !== 'tape' && lead, f?.cp && f.cp !== 'all' && (f.cp === 'C' ? 'calls' : 'puts'),
  f?.type && f.type !== 'all' && `${f.type.toLowerCase()}s`, f?.dir && f.dir !== 'all' && (f.dir === 'BULL' ? 'bullish' : 'bearish'),
  f?.minPrem && `$${count(f.minPrem)} or more`,
].filter(Boolean).join(', ')

export const nhnl = boardEmbed(NewHighsLowsWidget, 'nhnl', (p) => ['New highs and lows', p.label])
export const volumescan = boardEmbed(VolumeScanWidget, 'volumescan', (p) => ['Volume surge',
  p.total > p.rows?.length ? `${p.listName}, top ${p.rows.length} of ${count(p.total)}` : p.listName])
export const profile = boardEmbed(ProfileWidget, 'profile', (p) => [p.symbol, p.company])
export const optionsflow = boardEmbed(OptionsFlowWidget, 'optionsflow', (p) => ['Options flow', flowOf(p)])
export { default as periodsort } from './PeriodSortEmbed'
