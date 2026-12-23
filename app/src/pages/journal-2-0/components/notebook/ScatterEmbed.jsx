import ScatterWidget from '../../../charts/widgets/ScatterWidget'
import FrozenBoardWidget from './FrozenBoardWidget'
import useBoardWidgetLook from './useBoardWidgetLook'

// The real /charts widget over the captured payload (charts/widgets/captures/scatterCapture.js), in the board's look.
export default function ScatterEmbed({ attrs, height }) {
  const look = useBoardWidgetLook('scatter')
  return <FrozenBoardWidget Widget={ScatterWidget} attrs={attrs} height={height} look={look} />
}
