// app/src/pages/charts/useGroupRowPress.js
//
// The shared row press path (components/chart/useRowPress.js) for a list on a board: its charts are the ones on the list's colour,
// so what they show, and on which timeframes, is the board's. Read off the board's stores when the pointer moves or presses:
// a list never renders for it.
import { useContext } from 'react'
import { fetchTf } from '../../components/chart/timeframes'
import { useRowPress } from '../../components/chart/useRowPress'
import { WORKSPACE_FALLBACK, WorkspaceContext } from './WorkspaceContext'

/** `shown`: the colour's symbol as this render has it (a row's name is withdrawn once the charts have moved on). */
export default function useGroupRowPress(color, shown) {
  const ws = useContext(WorkspaceContext) || WORKSPACE_FALLBACK
  return useRowPress({
    center: () => (ws.groupSymsStore ? ws.groupSymsStore.get() : ws.groupSyms)?.[color] ?? null,
    // every linked chart's timeframe: a daily and an hourly chart each need the row's bars before they can hold it
    tfs: () => {
      const { tfs, sets } = ws.groupTfStore ? ws.groupTfStore.get() : { tfs: ws.groupTfs, sets: ws.groupTfSets }
      return [...new Set([tfs?.[color] || 'D', ...(sets?.[color] || [])].map(fetchTf).filter(Boolean))]
    },
    shown: shown ?? null,
  })
}
