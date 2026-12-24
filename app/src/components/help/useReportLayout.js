// Where the report panel sits (Release 2 spec B4), as one word. Read where the panel mounts (it mounts on a press, so
// the media queries are current) and followed live: a rotated tablet moves between the docked pane and the sheet.
//   'card'          wider than 1024: the small card in the bottom right corner
//   'docked'        a landscape tablet window: the app's Sheet beside the page
//   'bottom-sheet'  1024 or narrower
//   'modal'         another dialog is up on a wide screen: over it, never under its scrim
import useMediaQuery from '../../hooks/useMediaQuery'
import { useIsTouch } from '../../hooks/useBreakpoint'
import { MQ } from '../../styles/breakpoints'

export default function useReportLayout(overModal = false) {
  const touch = useIsTouch()
  const dock = useMediaQuery(MQ.dockPane)
  if (overModal) return touch ? 'bottom-sheet' : 'modal'
  if (!touch) return 'card'
  return dock ? 'docked' : 'bottom-sheet'
}
