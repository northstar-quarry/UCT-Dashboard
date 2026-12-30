/** What can be done with one row of a book (lib/positionChoices.js), behind one "…". It shows on the row under the pointer and on the
 *  one the keyboard is in; on a touch screen always. The row carries `data-book-row`. `rowKey`: where nothing else in the row can take
 *  the keyboard, the button is what it comes back to after the row beside it was deleted (hooks/usePositionActions.jsx). */
import MenuButton from '../board/MenuButton'
import r from './RowMenu.module.css'

export default function RowMenu({ name, items, rowKey = null }) {
  return <MenuButton label={`Options for ${name}`} menuLabel={name} title="Options" className={r.more} items={items} testId="row-menu" buttonProps={rowKey ? { 'data-row-key': rowKey } : null} />
}
