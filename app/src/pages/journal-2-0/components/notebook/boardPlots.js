// The Charts widgets a note draws with the chart library (boardLists.js holds the rest).
import NhnlPulseWidget from '../../../charts/widgets/NhnlPulseWidget'
import ScatterWidget from '../../../charts/widgets/ScatterWidget'
import boardEmbed from './FrozenBoardWidget'

export const nhnlPulse = boardEmbed(NhnlPulseWidget, 'nhnlPulse', () => ['H/L Pulse', null])
export const scatter = boardEmbed(ScatterWidget, 'scatter', (p) => ['Market map', [p.label,
  p.total > p.points?.length ? `the ${p.points.length} stocks furthest from the middle, of ${Number(p.total).toLocaleString('en-US')}` : p.points && `${p.points.length} stocks`]
  .filter(Boolean).join(', ')])
