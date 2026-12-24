// The room UCT Agent's panel takes at the right of a computer's screen, so the board fits beside it as it does on /charts
// instead of going on under it (Workspace.module.css `.page`). Like there the widgets snap to their new places, never slide.
import { useLayoutEffect, useRef } from 'react'
import { useAgentApp } from '../../../agent/agentApp'
import { readAgentWidth } from '../../../agent/agentWidth'

const SNAP = 'data-agent-toggling' // agent/AgentPanel.module.css
/** The page's style while the panel is open, else undefined. */
export default function useAgentRoom() {
  const app = useAgentApp()
  const room = app?.allowed === true && app.open === true ? readAgentWidth() : 0
  const was = useRef(room)
  useLayoutEffect(() => {
    if (was.current === room) return undefined
    was.current = room
    const root = document.documentElement
    root.setAttribute(SNAP, '')
    const id = setTimeout(() => root.removeAttribute(SNAP), 320)
    return () => { clearTimeout(id); root.removeAttribute(SNAP) }
  }, [room])
  return room ? { '--agent-room': `${room}px` } : undefined
}
