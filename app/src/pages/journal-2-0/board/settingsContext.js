// The account's Journal settings (hooks/useJ2Settings), for the pieces of the Journal on a board. The layout loads them
// once and hands them down; on a page of its own a piece gets the same object from the router's Outlet context.
import { createContext } from 'react'

export const JournalSettingsContext = createContext(null)
