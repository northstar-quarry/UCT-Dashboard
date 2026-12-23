// The Charts widgets a note draws with the chart library (boardLists.js holds the rest).
import NhnlPulseWidget from '../../../charts/widgets/NhnlPulseWidget'
import ScatterWidget from '../../../charts/widgets/ScatterWidget'
import boardEmbed from './FrozenBoardWidget'

export const nhnlPulse = boardEmbed(NhnlPulseWidget, 'nhnlPulse')
export const scatter = boardEmbed(ScatterWidget, 'scatter')
