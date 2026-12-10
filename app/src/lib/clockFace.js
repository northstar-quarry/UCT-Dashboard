// app/src/lib/clockFace.js
// (its own module: the Notebook's first open carries serverClock.js, and shows no clock)
import { serverSkewMs } from './serverClock'

/**
 * ⭐ (2026-12-10, review of #4678) WHAT A CLOCK ON THE SCREEN SHOWS, to the second: the PC's clock plus a correction that
 * stands still. The estimate moves by a fraction of a second with every sample, and each time that crossed a second a clock
 * reading it (serverStampNow) showed one twice or skipped one. So the correction starts at none, and is set to the estimate
 * only once it is more than FACE_OFF_MS from it. For the eye alone: no decision reads it.
 */
export const FACE_OFF_MS = 1500
let _face = 0
export function serverFaceNow() {
  const k = serverSkewMs()
  if (k != null && Math.abs(k - _face) > FACE_OFF_MS) _face = k
  return Date.now() + _face
}
export function __resetClockFaceForTests() { _face = 0 }
