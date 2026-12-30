// A card has one menu, the "…" in its title row (board/JournalBoard.jsx). A piece of the Journal with actions of its own
// puts them there, instead of drawing a second "…" inside the card.
import { createContext, useContext, useLayoutEffect, useRef } from 'react'

/** The card's `(items | null) => void`, or null where nothing holds a menu (a page). */
export const CardMenuContext = createContext(null)

/** What shows of the rows: all of it but what they do. */
const face = (items) => (items ? JSON.stringify(items) : '')

/** `items`: MenuButton items (board/MenuButton.jsx). True when a card took them. The card is told again when what SHOWS of them
 *  changes, not when the list is a new one: being told draws the card, and the piece in it, again, so a piece whose list is new each
 *  time it is drawn went round for ever (Market breadth, 2026-12-29). A row does what the newest list says. */
export default function useCardMenu(items) {
  const put = useContext(CardMenuContext)
  const now = useRef(items)
  const shows = face(items)
  useLayoutEffect(() => { now.current = items })
  // Before the paint: the "…" comes with the content, not a frame after it.
  useLayoutEffect(() => {
    if (!put) return undefined
    put(now.current && now.current.map((row) => ({ ...row, run: (...a) => (now.current?.find((r) => r.label === row.label) || row).run(...a) })))
    return () => put(null)
  }, [put, shows])
  return put !== null
}
