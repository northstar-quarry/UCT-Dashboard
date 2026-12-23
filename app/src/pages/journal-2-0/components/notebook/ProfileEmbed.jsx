import ProfileWidget from '../../../charts/widgets/ProfileWidget'
import FrozenBoardWidget from './FrozenBoardWidget'
import useBoardWidgetLook from './useBoardWidgetLook'

// The real /charts widget over the captured payload (charts/widgets/captures/profileCapture.js), in the board's look.
export default function ProfileEmbed({ attrs, height }) {
  const look = useBoardWidgetLook('profile')
  return <FrozenBoardWidget Widget={ProfileWidget} attrs={attrs} height={height} look={look} />
}
