// The page something is drawn on. A widget in a window of its own (a second screen: pages/charts/popout/PopoutWindow.jsx) is drawn from
// here into THAT window's document, and what it opens belongs there: a form, a question, a message, the keys they listen to. Without a
// provider it is the page this script runs on. A context, because it goes through every portal on the way.
import { createContext, useContext } from 'react'

/** The Document of the window, or null for this page. */
export const OwnPage = createContext(null)
export const useOwnPage = () => useContext(OwnPage) || globalThis.document
