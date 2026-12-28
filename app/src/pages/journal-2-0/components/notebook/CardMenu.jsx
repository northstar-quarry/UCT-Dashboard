// The one "…" of a card in a note: the rows the card brings, then where it sits in the note (`move`: on touch, where a
// card cannot be dragged), then Remove. The rows are MenuButton items (board/MenuButton.jsx). A row may carry `reach()`:
// it is called when the pointer or the focus comes to the button, for a row that has to read something first.
import { useState } from 'react'
import MenuButton from '../../board/MenuButton'
import { moveBlock, topBlockAt } from '../../lib/blockHandle'
import styles from './CardMenu.module.css'

export const CARD_MENU = 'Options for this card'

/** Where this card stands among the note's blocks: `{ pos, first, last }`, or null. */
function placeOf(editor, getPos) {
  try {
    const pos = typeof getPos === 'function' ? getPos() : null
    if (typeof pos !== 'number' || !editor || editor.isDestroyed) return null
    const top = topBlockAt(editor.state.doc, pos)
    return top ? { pos, first: top.index === 0, last: top.index >= editor.state.doc.childCount - 1 } : null
  } catch {
    return null
  }
}

/** MenuButton keeps room for its rows, not for the lines between them: a long menu is moved up until its end shows. */
function keepOnScreen(e) {
  const doc = e.currentTarget.ownerDocument
  const win = doc.defaultView
  win?.requestAnimationFrame(() => {
    const menu = doc.querySelector('[data-testid="card-menu"]')
    const r = menu?.getBoundingClientRect()
    if (r && r.bottom > win.innerHeight - 8) menu.style.top = `${Math.max(8, win.innerHeight - 8 - r.height)}px`
  })
}

export default function CardMenu({ rows = [], editor = null, getPos = null, move = false, onRemove = null, className = '', buttonProps = null }) {
  const [place, setPlace] = useState(null)
  const reach = () => {
    for (const row of rows) row.reach?.()
    if (move) setPlace(placeOf(editor, getPos))
  }
  const go = (dir) => {
    const at = placeOf(editor, getPos)
    if (!at) return
    editor.commands.setNodeSelection(at.pos) // the move acts on the selection's block
    moveBlock(editor, dir)
  }
  const items = [
    ...rows,
    ...(move ? [
      { label: 'Move up', icon: 'chevronUp', line: rows.length > 0, off: place?.first === true, run: () => go(-1) },
      { label: 'Move down', icon: 'chevronDown', off: place?.last === true, run: () => go(1) },
    ] : []),
    ...(onRemove ? [{ label: 'Remove', icon: 'trash', danger: true, line: rows.length > 0 || move, run: () => onRemove() }] : []),
  ]
  return (
    <MenuButton label={CARD_MENU} title={CARD_MENU} items={items} testId="card-menu" className={`${styles.btn} ${className}`}
      buttonProps={{ ...(buttonProps || {}), onPointerDown: reach, onFocus: reach, onClickCapture: keepOnScreen, 'data-card-menu': '', 'data-export-exclude': '' }} />
  )
}
