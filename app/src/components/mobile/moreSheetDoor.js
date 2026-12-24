// app/src/components/mobile/moreSheetDoor.js — the More sheet's lazy door (Lane BY, 2026-12-23), off the Notebook's first open
// (its byte budget gates promotion). Its own module so the shell (components/Layout.jsx: the press and the opening) and the
// idle tab warm (lib/idleWarm.js, lane SP) warm the SAME door: one idle queue for the phone, not two schedulers.
// Rail: components/Layout.moreSheetLazy.test.jsx.
import { lazyDoor } from '../lazyDoor'

export const moreDoor = lazyDoor(() => import('./MoreSheet'))
/** Start (or join) the sheet's load; a failure is swallowed (the next press or opening tries again). */
export const warmMore = () => moreDoor.preload().catch(() => {})
