// The community's boards, for a page of boards (ScreenerWorkspace.jsx, phone/PhoneWorkspace.jsx): the two rows its menu of
// boards shows, and the window behind them, which loads on the first press.
//   [items, dialog]   `items`: boardItems.js `community`, or null where the gallery is switched off
import { Suspense, lazy, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { AuthContext } from '../../../context/AuthContext'
import { MAX_BOARDS } from './boardModel'

const CommunityBoards = lazy(() => import('./CommunityBoards'))
const COUNT_AFTER_MS = 4000 // an admin's count of what waits is read once the page has long been drawn

/** `onUse({ name, widgets })` adds a board and answers whether it did. */
export default function useCommunity({ workspace, phone = false, onUse }) {
  const auth = useContext(AuthContext)
  const on = auth?.screenerLayoutGalleryEnabled === true
  const isAdmin = auth?.user?.role === 'admin'
  const [view, setView] = useState(null) // 'browse' | 'share' | null
  const [opened, setOpened] = useState(false)
  const [waiting, setWaiting] = useState(0)
  const onQueue = useCallback(queue => { import('../focus/board/communityApi').then(m => setWaiting(m.toReview(queue)), () => {}) }, [])
  useEffect(() => {
    if (!on || !isAdmin) return undefined
    let alive = true
    const t = setTimeout(() => {
      import('../focus/board/communityApi').then(async m => {
        const out = await m.listCommunity({ boards: true })
        if (alive && out.ok) setWaiting(m.toReview(out.data.queue))
      }, () => {}) // no count this time; the window itself says when it cannot load
    }, COUNT_AFTER_MS)
    return () => { alive = false; clearTimeout(t) }
  }, [on, isAdmin])
  const items = useMemo(() => {
    const open = v => () => { setOpened(true); setView(v) }
    return on ? { browse: open('browse'), share: open('share'), waiting } : null
  }, [on, waiting])
  const dialog = opened && (
    <Suspense fallback={null}>
      <CommunityBoards view={view} setView={setView} board={workspace.board} full={workspace.boards.length >= MAX_BOARDS} phone={phone} eachOwn={workspace.settings.match === false}
        isAdmin={isAdmin} onUse={onUse} onQueue={isAdmin ? onQueue : undefined} />
    </Suspense>
  )
  return [items, dialog]
}
