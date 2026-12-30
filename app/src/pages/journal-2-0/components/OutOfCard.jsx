import { Children, useContext, useState } from 'react'
import { createPortal } from 'react-dom'
import { BoardPartContext } from '../lib/tabHotkey'

/**
 * The windows a piece of the Journal opens (add, edit, close, delete, import). Drawn inside a board card they took the
 * card's own tones and field styles, so one form looked two ways depending on the button that opened it; and an older
 * Safari keeps anything fixed inside a card that measures itself (`container-type`), so the window opened IN the card.
 * On a board they are drawn on the Journal's own page (its root, so its button tones hold) instead; from a card in a window of
 * its own (JournalBoard.jsx OwnWindow), on that window's. Anywhere else they stay where they are written.
 */
export default function OutOfCard({ children }) {
  const onBoard = useContext(BoardPartContext)
  if (!onBoard) return children
  return Children.toArray(children).length ? <OnThePage>{children}</OnThePage> : null
}

/** The page is the one around the card, asked for once the card stands on it. While everything is still being drawn it is not there to be
 *  found: a second visit got <body> instead, and a card in a window of its own the page on the other screen (2026-12-28). And it is asked
 *  for once: a place that changed between two draws would start the open window over. */
function OnThePage({ children }) {
  const [page, setPage] = useState(null)
  if (page) return createPortal(children, page)
  return <span hidden ref={(el) => { if (el) setPage(el.closest('[data-own-page], [data-boards]') || el.ownerDocument.body) }} />
}
