import { Children, useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import { BoardPartContext } from '../lib/tabHotkey'

/**
 * The windows a piece of the Journal opens (add, edit, close, delete, import). Drawn inside a board card they took the
 * card's own tones and field styles, so one form looked two ways depending on the button that opened it; and an older
 * Safari keeps anything fixed inside a card that measures itself (`container-type`), so the window opened IN the card.
 * On a board they are drawn on the Journal's own page (its root, so its button tones hold) instead. Anywhere else they
 * stay where they are written.
 */
export default function OutOfCard({ children }) {
  const onBoard = useContext(BoardPartContext)
  if (!onBoard) return children
  return Children.toArray(children).length ? <OnThePage>{children}</OnThePage> : null
}

/** The place is looked up once, as the window opens: one that changed between two draws would start the open window over. */
function OnThePage({ children }) {
  const [page] = useState(() => document.querySelector('[data-boards]') || document.body)
  return createPortal(children, page)
}
