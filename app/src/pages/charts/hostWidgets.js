// Widget types a page adds to the Charts widget frame (WidgetHost), for a board that holds widgets /charts does not
// have. The Screener's boards bind Results, Why it's here and Screens this way (screener/workspace/), and everything
// around them, the header, link dot, tabs, pop-out and gear, stays the one frame.
//
// value: { types: { [type]: { component, props, label, icon } }, tabTypes: [type] }. `component` and `props` are read
// as WORKSPACE_WIDGETS' are; `tabTypes` is what "Add a tab" offers there; `maxTabs`, when given: with that many, it is not offered. null (the default, and /charts): nothing is
// added. ⛔ A Charts type always wins: a page can add a type, never replace one.
// ⛔ Hand in ONE object for the life of the page: every widget body reads this, so a fresh one re-renders them all.
import { createContext } from 'react'

export const HostWidgetsContext = createContext(null)
