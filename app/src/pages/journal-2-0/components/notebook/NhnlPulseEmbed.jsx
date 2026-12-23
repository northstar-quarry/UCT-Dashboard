import NhnlPulseWidget from '../../../charts/widgets/NhnlPulseWidget'
import FrozenBoardWidget from './FrozenBoardWidget'
import useBoardWidgetLook from './useBoardWidgetLook'

// The real /charts widget over the captured payload (charts/widgets/captures/nhnlPulseCapture.js), in the board's look.
export default function NhnlPulseEmbed({ attrs, height }) {
  const look = useBoardWidgetLook('nhnlPulse')
  return <FrozenBoardWidget Widget={NhnlPulseWidget} attrs={attrs} height={height} look={look} />
}
