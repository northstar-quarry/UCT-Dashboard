// The member's colour-tag dot in front of a ticker trigger. Its own small module so the Notebook's stand-in for the
// lazy TickerPopup (TickerPopupDoor.jsx) draws the same dot without importing the popup.
import { TAG_BY_KEY } from '../constants/tagColors'

export default function TickerTagDot({ color }) {
  if (!color) return null
  return <span style={{ display: 'inline-block', width: 7, height: 7, borderRadius: '50%', background: TAG_BY_KEY[color]?.hex, marginRight: 3, verticalAlign: 'middle' }} />
}
