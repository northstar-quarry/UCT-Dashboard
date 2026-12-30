// Whether a page of the Journal is standing on a card: a piece of a board (board/PartWidget.jsx), or the Trades page's own card
// (surfaces/TradesSurface.jsx). There its frame, its title and its menu are the card's.
import { createContext } from 'react'

export const BoardPartContext = createContext(false)
