import VolumeScanWidget from '../../../charts/widgets/VolumeScanWidget'
import FrozenBoardWidget from './FrozenBoardWidget'
import useBoardWidgetLook from './useBoardWidgetLook'

// The real /charts widget over the captured payload (charts/widgets/captures/volumescanCapture.js), in the board's look.
export default function VolumeScanEmbed({ attrs, height }) {
  const look = useBoardWidgetLook('volumescan')
  return <FrozenBoardWidget Widget={VolumeScanWidget} attrs={attrs} height={height} look={look} />
}
