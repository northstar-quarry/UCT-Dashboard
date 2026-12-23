// The Charts widgets a note draws from lists and text, in ONE lazy module (WidgetEmbedView's `pick`, keyed by widget id):
// a kind costs the Notebook's first open a row, not a chunk. H/L Pulse and Market Map are in boardPlots.js, so a note with
// only a list never loads the chart library.
import NewHighsLowsWidget from '../../../charts/widgets/NewHighsLowsWidget'
import VolumeScanWidget from '../../../charts/widgets/VolumeScanWidget'
import ProfileWidget from '../../../charts/widgets/ProfileWidget'
import OptionsFlowWidget from '../../../charts/widgets/OptionsFlowWidget'
import boardEmbed from './FrozenBoardWidget'

export const nhnl = boardEmbed(NewHighsLowsWidget, 'nhnl')
export const volumescan = boardEmbed(VolumeScanWidget, 'volumescan')
export const profile = boardEmbed(ProfileWidget, 'profile')
export const optionsflow = boardEmbed(OptionsFlowWidget, 'optionsflow')
export { default as periodsort } from './PeriodSortEmbed'
