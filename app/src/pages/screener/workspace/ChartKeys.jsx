// Up, down and Space on a chart step the list it follows, as on Charts (boardKeys.js stepFrom). Drawn once on a board, for the
// page, and once in the window of a chart that has one (`own`: that chart's colour): the keys are heard in the window it is drawn in.
// On the window, so after what listens on the document: a drawing that is selected takes the arrows first.
import { useEffect, useRef } from 'react'
import isModalOpen from '../../../utils/modalOpen'
import { useWorkspace } from '../../charts/WorkspaceContext'
import { stepFrom } from './boardKeys'
import { useScreenerBoard } from './screenBus'

export default function ChartKeys({ own = null }) {
  const at = useRef(null), { bus } = useScreenerBoard(), { activeWatchlistRef } = useWorkspace()
  useEffect(() => {
    const View = at.current.ownerDocument.defaultView
    const key = e => {
      const to = stepFrom(e, bus, activeWatchlistRef?.current ?? null, own)
      if (!to || isModalOpen(e.target)) return
      e.preventDefault()
      if (activeWatchlistRef) activeWatchlistRef.current = to.id // Charts' own lists beside it leave this very key alone
      to.list.acts.step(to.by)
    }
    View?.addEventListener('keydown', key)
    return () => View?.removeEventListener('keydown', key)
  }, [bus, activeWatchlistRef, own])
  return <i ref={at} hidden />
}
