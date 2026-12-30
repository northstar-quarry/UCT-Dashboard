// What a trader block says in its card's title row (BlockNodeView): its own name in the place of the kind's, and one
// small line beside it (the day it is about).
import { createContext, useContext, useLayoutEffect } from 'react'

export const BlockHeadContext = createContext(null)

/** `title`: a string or null (the kind's name stays); `aside`: text or a memoised node. */
export default function useBlockHead(title, aside) {
  const put = useContext(BlockHeadContext)
  useLayoutEffect(() => { // before the paint: the card never shows the kind's name first
    if (!put) return undefined
    put({ title, aside })
    return () => put(null)
  }, [put, title, aside])
}

/** The "…" of the card this element stands in: where the focus goes when the control it was on is gone. */
export const cardMenuButton = (el) => el?.closest('[data-widget-embed-view]')?.querySelector('[data-card-menu]') || null
