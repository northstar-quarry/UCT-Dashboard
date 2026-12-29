// A card has one menu, the "…" in its title row (board/JournalBoard.jsx). A piece of the Journal with actions of its own
// puts them there, instead of drawing a second "…" inside the card.
import { createContext, useContext, useLayoutEffect } from 'react'

/** The card's `(items | null) => void`, or null where nothing holds a menu (a page). */
export const CardMenuContext = createContext(null)

/** `items`: MenuButton items (board/MenuButton.jsx), memoised by the caller. True when a card took them. */
export default function useCardMenu(items) {
  const put = useContext(CardMenuContext)
  // Before the paint: the "…" comes with the content, not a frame after it.
  useLayoutEffect(() => {
    if (!put) return undefined
    put(items)
    return () => put(null)
  }, [put, items])
  return put !== null
}
