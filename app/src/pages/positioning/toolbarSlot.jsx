// app/src/pages/positioning/toolbarSlot.jsx — lets a Positioning sub-view put its own
// controls (range, market, report type) on the tab's ONE toolbar row, right side.
// Outside the tab (CotData alone, e.g. in a test) the controls render in their own toolbar.
import { useContext } from 'react'
import { createPortal } from 'react-dom'
import { Toolbar } from '../breadth/signature/sigKit'
import { ToolbarSlotContext } from './toolbarSlotContext'

export function ToolbarControls({ children }) {
  const ctx = useContext(ToolbarSlotContext)
  if (!ctx) return <Toolbar right={children} />
  return ctx.node ? createPortal(children, ctx.node) : null
}
