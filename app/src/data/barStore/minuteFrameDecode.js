// app/src/data/barStore/minuteFrameDecode.js — the page minute feed's decoder: OFF THE MAIN THREAD (2026-12-09, #4424).
//
// MEASURED (8,500-symbol frame from the real encoder, node on the production PC): decodeFrame 0.9 ms median (6 ms worst)
// plus 0.3 ms applying it, every minute, on the page's main thread, beside the device store worker's own decode of the
// same file. Here the bytes go to a small worker (minuteFrameDecode.worker.js) that decodes them and returns only the
// records of the symbols the page holds (pickFrame.js); the main thread applies a few hundred rows.
//
// THE SAME ANSWER EITHER WAY. A frame the decoder refuses comes back as the same FrameError (`.frame` = its header: the
// consumer applies its minute as a gap); damaged bytes as a FrameError without it (asked for again). No Worker on this
// platform, or a worker that fails to start: the frame is decoded here, as before (pickFrame on the main thread). A worker
// that dies with a read in flight fails that read as a plain error (the bytes went to it; the consumer counts a failed
// read and the strict walk stops at that minute), and every later read is decoded here.

import { decodePicked } from '../../lib/minuteFrames/pickFrame'
import { FrameError } from '../../lib/minuteFrames/codec'

const defaultFactory = () => new Worker(new URL('./minuteFrameDecode.worker.js', import.meta.url), { type: 'module' })

/**
 * @param {object} [o]
 * @param {Function|null} [o.makeWorker]   () => Worker-like (postMessage, onmessage, onerror, terminate); null: decode here
 */
export function createFrameDecoder({ makeWorker = typeof Worker === 'function' ? defaultFactory : null } = {}) {
  let w = null
  let inline = !makeWorker
  let next = 0
  const waiting = new Map()
  const st = { worker: 0, inline: 0, failed: 0 }

  function _dead() {
    inline = true
    try { w?.terminate() } catch { /* gone */ }
    w = null
    for (const p of waiting.values()) { st.failed++; p.reject(new Error('minute frame decoder stopped')) }
    waiting.clear()
  }

  function _start() {
    try {
      w = makeWorker()
      w.onmessage = (e) => {
        const m = e?.data || {}
        const p = waiting.get(m.id)
        if (!p) return
        waiting.delete(m.id)
        if (m.frame) { st.worker++; p.resolve(m.frame); return }
        st.failed++
        p.reject(m.frameError ? new FrameError(m.error, m.head) : new Error(m.error))
      }
      w.onerror = () => _dead()
    } catch { _dead() }
  }

  return {
    /** The frame in `u8` with only `keep`'s records. The bytes are handed to the worker (not usable here after). */
    decode(u8, keep) {
      if (!inline && !w) _start()
      if (inline) { st.inline++; return decodePicked(u8, keep) }
      const id = ++next
      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject })
        try { w.postMessage({ id, u8, keep: [...keep] }, [u8.buffer]) } catch (e) { waiting.delete(id); reject(e) }
      })
    },
    stop() { _dead() },
    stats: () => ({ ...st, inline }),
  }
}
