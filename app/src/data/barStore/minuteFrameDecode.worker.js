// app/src/data/barStore/minuteFrameDecode.worker.js — decodes the page's minute file OFF the main thread (#4424) and hands
// back only the records of the symbols the page holds (lib/minuteFrames/pickFrame.js). See minuteFrameDecode.js.
import { decodePicked } from '../../lib/minuteFrames/pickFrame'
import { FrameError } from '../../lib/minuteFrames/codec'

self.onmessage = (e) => {
  const { id, u8, keep } = e.data || {}
  try {
    const f = decodePicked(u8, keep)
    const arrays = [f.sym, f.o, f.h, f.l, f.c, f.v, f.av, f.daily?.sym, f.daily?.o, f.daily?.h, f.daily?.l, f.daily?.c,
      f.daily?.v, f.daily?.pc]
    self.postMessage({ id, frame: f }, [...new Set(arrays.filter(Boolean).map((a) => a.buffer))])
  } catch (err) {
    self.postMessage({ id, error: String(err?.message || err), frameError: err instanceof FrameError, head: err?.frame ?? null })
  }
}
