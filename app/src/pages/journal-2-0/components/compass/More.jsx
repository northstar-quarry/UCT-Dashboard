import useCardMenu from '../../lib/cardMenu'
import MenuButton from '../../board/MenuButton'
import p from '../analytics/parts.module.css'

/** What else can be done here: in the "…" of the card that holds it, else in a "…" of its own. `items` (MenuButton items)
 *  are memoised by the caller. A card holds one list, so one of these is mounted in a card at a time. */
export default function More({ items, label }) {
  const inCard = useCardMenu(items)
  return inCard ? null : <MenuButton label={label} title="Options" items={items} className={p.icon} testId="compass-menu" />
}
