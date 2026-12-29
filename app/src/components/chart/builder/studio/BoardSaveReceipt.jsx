// app/src/components/chart/builder/studio/BoardSaveReceipt.jsx
//
// ⭐ (2026-12-28) THE SAVE RECEIPT, WHERE THE CHART TOOLBAR SHOWS IT. On a desktop board the receipt also offers
// "Show on my board": the board's own door (`WorkspaceContext.showIndicatorOnBoard`, which puts the saved output in a
// My Indicators widget and answers what happened). The door is read HERE, while a receipt shows, so the toolbar itself
// never re-renders for the board. Anywhere else the door is null and the receipt offers no such step.
import { useContext } from 'react'
import SaveReceipt from './SaveReceipt'
import { WorkspaceContext } from '../../../../pages/charts/WorkspaceContext'

export default function BoardSaveReceipt(props) {
  const board = useContext(WorkspaceContext)
  const door = board && typeof board.showIndicatorOnBoard === 'function' ? board.showIndicatorOnBoard : null
  return <SaveReceipt {...props} onShowOnBoard={door} />
}
