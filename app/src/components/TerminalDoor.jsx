// "Open in Terminal": the button from a stock's menu or popup to the Terminal's one page on it (`NVDA PAGE`).
// Drawn only while the shell is open to this member; a closed shell would bounce the link to /calendar.
// ⭐ ITS OWN COMPONENT, mounted only inside an OPEN menu or popup, so no ticker chip reads the gate at rest.
import { useNavigate } from 'react-router-dom'
import useTerminalNext, { stockPagePath } from '../pages/terminal/terminalGate'

export default function TerminalDoor({ sym, onLeave, children, ...button }) {
  const open = useTerminalNext()
  const navigate = useNavigate()
  const to = stockPagePath(sym)
  if (!open || !to) return null
  return <button type="button" {...button} onClick={() => { onLeave?.(); navigate(to) }}>{children}</button>
}
