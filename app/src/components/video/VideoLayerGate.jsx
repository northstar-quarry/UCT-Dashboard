// The global video player, loaded when it can first be needed: once the page has painted and gone idle (the moment the
// player already waits for before it loads YouTube's API), or at once when a video opens. Its code is ~20 KB that every
// page's first load carried for a player most visits never open.
// ⛔ Once mounted it stays mounted: it owns the one player, and an unmount would stop the video.
import { Suspense, useSyncExternalStore } from 'react'
import lazy from '../../utils/lazyWithRetry'
import { useAfterFirstPaintIdle } from '../../pages/desk/useYouTubeApi'
import { subscribe, getSnapshot } from './videoStore'

const GlobalVideoLayer = lazy(() => import('./GlobalVideoLayer'))
let needed = false
const isOpen = () => getSnapshot().mode !== 'closed'

export default function VideoLayerGate() {
  const open = useSyncExternalStore(subscribe, isOpen, isOpen)
  const warm = useAfterFirstPaintIdle()
  if (open || warm) needed = true
  return needed ? <Suspense fallback={null}><GlobalVideoLayer /></Suspense> : null
}
