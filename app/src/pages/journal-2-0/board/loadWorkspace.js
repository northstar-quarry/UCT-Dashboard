// The boards' own code, asked for from the app itself as well as from the Journal's layout (App.jsx, JournalLayout.jsx).
// Asked for only by the layout it would start downloading after the layout had arrived, one wait after the other; and
// the build would fold what the two share into the layout's file, which then has no name of its own for the Notebook's
// size budget to measure (tools/notebook_perf_budgets.py reads the build's manifest by file).
import { useState } from 'react'
import { NOTEBOOK_PATH } from '../lib/journalRoutes'

export const loadBoard = () => import('./JournalBoard')
/** Also starts what the address will need next. The Notebook alone on its board has no grid to draw. */
export const loadWorkspace = () => {
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith(NOTEBOOK_PATH)) loadBoard().catch(() => {})
  return import('./JournalWorkspace')
}
/** Start the boards' code once, as the Journal's route is first drawn (the layout that needs it is still on its way). A
 *  failure here is nothing: the layout asks again, and that ask has the retry and the recovery. */
export function useWorkspaceAhead(on) {
  useState(() => { if (on) loadWorkspace().catch(() => {}) })
}
