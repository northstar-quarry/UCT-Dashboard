import OptionsFlowWidget from '../../../charts/widgets/OptionsFlowWidget'
import FrozenBoardWidget from './FrozenBoardWidget'
import useBoardWidgetLook from './useBoardWidgetLook'

// The real /charts widget over the captured payload (charts/widgets/captures/optionsflowCapture.js), in the board's look.
export default function OptionsFlowEmbed({ attrs, height }) {
  const look = useBoardWidgetLook('optionsflow')
  return <FrozenBoardWidget Widget={OptionsFlowWidget} attrs={attrs} height={height} look={look} />
}
