import NewHighsLowsWidget from '../../../charts/widgets/NewHighsLowsWidget'
import FrozenBoardWidget from './FrozenBoardWidget'
import useBoardWidgetLook from './useBoardWidgetLook'

// The real /charts widget over the captured payload (charts/widgets/captures/nhnlCapture.js), in the board's look.
export default function NhnlEmbed({ attrs, height }) {
  const look = useBoardWidgetLook('nhnl')
  return <FrozenBoardWidget Widget={NewHighsLowsWidget} attrs={attrs} height={height} look={look} />
}
