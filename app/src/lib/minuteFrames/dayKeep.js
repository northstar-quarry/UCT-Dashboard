// app/src/lib/minuteFrames/dayKeep.js: today's minute frames, kept on the device across a page reload.
//
// ⭐ WHY (2026-12-10). The overlay that makes a device copy current in a session (deviceStore/live.js) lives in the worker's
// memory, so every page load read the whole day so far again (today.bin, 11-19 MB by midday) before any device copy could
// be used, and until then every chart asked the server: worst on a slow line and at the open. Here the frames this device
// APPLIED are kept in one file of the device store's folder; a load replays them, then catches up by the minute files.
//
// ⭐ THE PUBLISHER'S BYTES, NOT OUR BARS. What is kept is each frame exactly as published (its own CRC, its own link to the
// frame before it), in the day file's own record layout, so a load goes through the same checks, in the same code, as
// the day file itself (consumer.js applyChecked): it cannot hold a bar a device that stayed open would not hold.
//
// ⭐ WHAT PROVES IT, BEFORE IT IS USED.
//   fresh     the file names its ET day, and it is read only for the day the SERVER's clock says it is
//   complete  a frame is taken only when its CRC holds AND it links to the frame before it (the first: to none). The reading
//             stops at the first that does not (a torn end), and the file is cut there. What was read is then simply a SHORTER day:
//             the overlay says how far it is complete (`through`), and no copy paints until the catch-up has brought that up
//             to the clock (barStore deviceRefusalOf), exactly as while today.bin is being read
// ⭐ WHAT CLEARS IT.  a new day · a repair of the day by the publisher (the file names the one it was kept under, head.json
//   `repaired_at_ms`: a repair relinks and rewrites frames already sent, and then today.bin alone has them) · a re-sync for
//   anything but a new seed (liveFeed.resync) · a frame that does not link to the last one kept · a read, write or open
//   that failed (and then nothing is kept for the rest of this page) · a file grown past MAX_BYTES
// Never flushed: the bytes a crash loses are a torn end, and that is cut.
// A split clears nothing: these are the bytes today.bin would give, and the split guard is the seed's (engine.serves).
// ⭐ ONE TAB. The device store's leader alone opens it, and the handle is exclusive (io.js): a worker that finds it open
// elsewhere looks once more BUSY_RETRY_MS later (a reload: the page before may not have let it go yet), then keeps nothing
// and reads today.bin, as before.
// ⭐ THE FIRST TO GO. A bar pack short of room takes this file's before any other pack's (engine.js `spare`): a load then
// only downloads the day, as before.
//
// THE FILE: 'UMK1', version (1 byte), 3 zero bytes, u32 day (yyyymmdd), u32 0, f64 repaired_at_ms (0: none); then u32
// length + frame, repeated.

import { NO_SEQ, FrameError, decodeFrame } from './codec'

export const KEEP_FILE = 'today.frames'
export const KEEP_HEAD = 24
/** Never more than this on the disk (a full day is ~25-45 MB). */
export const MAX_BYTES = 128 * 1024 * 1024
/** The file open elsewhere is looked at once more after this long (ms). */
export const BUSY_RETRY_MS = 250
/** One read or copy at a time is this long (bytes), so the worker's reads run in between. */
const READ_SLICE = 2 * 1024 * 1024
const MAGIC = [0x55, 0x4d, 0x4b, 0x31]   // 'UMK1'

const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216
const putU32 = (b, p, v) => { b[p] = v & 255; b[p + 1] = (v >>> 8) & 255; b[p + 2] = (v >>> 16) & 255; b[p + 3] = (v >>> 24) & 255 }
const dayNum = (iso) => Number(String(iso).replaceAll('-', ''))

function headOf(day, repairedAt) {
  const h = new Uint8Array(KEEP_HEAD)
  h.set(MAGIC, 0)
  h[4] = 1
  putU32(h, 8, dayNum(day))
  new DataView(h.buffer).setFloat64(16, repairedAt, true)
  return h
}

/**
 * The frames of a kept file's body that are PROVEN, oldest first: `{ f, end }` (the frame decoded, and where its record ends
 * in `body`). Stops at the first that is cut short, fails its CRC, is of another day, or does not link to the one before it.
 * A frame whose CRC holds and that this decoder cannot read is the publisher's own (codec FrameError.frame): given as the
 * day file gives it (`refused`), not an end.
 */
export function* keptFrames(body, day) {
  const want = dayNum(day)
  let pos = 0
  let last = NO_SEQ
  while (pos + 4 <= body.length) {
    const len = u32(body, pos)
    const start = pos + 4
    const end = start + len
    if (end > body.length) return
    let f
    try { f = decodeFrame(body, start, end) } catch (e) {
      if (!(e instanceof FrameError) || !e.frame) return
      f = { refused: true, error: e.message, ...e.frame }
    }
    if (f.day !== want || f.prevSeq !== last || (last !== NO_SEQ && f.seq <= last)) return
    yield { f, end }
    last = f.seq
    pos = end
  }
}

/**
 * @param {object} o
 * @param {object} o.io                    deviceStore/io.js (list / open / remove)
 * @param {() => Promise<boolean>} [o.room]  may a day's file be begun here? (asked when there is none of the day yet)
 * @param {() => Promise<void>} [o.yieldTo]  gives the thread back between two slices of a read
 */
export function createDayKeep({ io, room = async () => true, yieldTo = () => new Promise((r) => setTimeout(r, 0)),
  wait = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let h = null            // the open handle
  let day = null          // 'YYYY-MM-DD' the file is of, once it takes frames
  let repaired = 0        // the publisher's repair it was kept under (0: none)
  let end = 0             // where the next record goes
  let last = NO_SEQ       // the newest seq kept
  let taking = false      // frames are being taken (false: dropped, or not begun)
  let off = null          // why nothing is kept for the rest of this worker: 'busy' | 'no-room' | 'failed:<what>' | 'size'
  let dropNext = false    // dropped while it was still being opened
  let chain = Promise.resolve()
  const st = { frames: 0, drops: [], loaded: null }

  const _close = () => { try { h?.close() } catch { /* closed */ } h = null }
  function _fail(why) {
    off = why
    taking = false
    try { h?.truncate(0) } catch { /* the next load's checks refuse what is left */ }
    _close()
  }
  /** An empty file of `d`, taking frames from here. */
  function _begin(d, rep) {
    const head = headOf(d, rep)
    h.truncate(0)
    if (h.write(head, 0) !== head.length) throw new Error('short')
    day = d; repaired = rep; end = KEEP_HEAD; last = NO_SEQ; taking = true
  }

  async function _open(d, rep) {
    if (off) return null
    const isBusy = (e) => e?.name === 'NoModificationAllowedError'
    try {
      if (!h) {
        h = await io.open(KEEP_FILE, { create: true }).catch(async (e) => {
          if (!isBusy(e)) throw e
          await wait(BUSY_RETRY_MS)
          if (off) throw e
          return io.open(KEEP_FILE, { create: true })
        })
      }
    } catch (e) { off ??= isBusy(e) ? 'busy' : 'failed:open'; return null }
    if (off) { _close(); return null }        // (given up while it was being opened: `spare`)
    try {
      const size = h.size()
      const head = new Uint8Array(KEEP_HEAD)
      const mine = !dropNext && size > KEEP_HEAD && size <= MAX_BYTES && h.read(head, 0) === KEEP_HEAD
        && headOf(d, rep).every((b, i) => b === head[i])
      dropNext = false
      if (!mine) {
        if (size) h.truncate(0)
        if (!(await room())) { off = 'no-room'; _close(); return null }
        if (!h) return null
        _begin(d, rep)
        return null
      }
      const body = new Uint8Array(size - KEEP_HEAD)
      taking = false              // nothing is added until `cut` says where what was read ends
      day = d
      repaired = rep
      for (let at = 0; at < body.length; at += READ_SLICE) {
        const part = body.subarray(at, Math.min(body.length, at + READ_SLICE))
        if (!h || h.read(part, KEEP_HEAD + at) !== part.length) { if (h) _begin(d, rep); return null }
        await yieldTo()
      }
      return h ? body : null
    } catch { _fail('failed:read'); return null }
  }

  return {
    /** Open the day's file: the bytes kept of `d` under the publisher's repair `repairedAt` (read them with keptFrames, then
     *  `cut`), or null: none, and one is begun. */
    open(d, repairedAt = 0) {
      const run = chain.then(() => _open(d, repairedAt))
      chain = run.catch(() => {})
      return run
    },
    /** What `open` gave was read: `bytes` of it are proven, the newest of them frame `seq` (null: none). Frames go on from there. */
    cut(d, bytes, seq) {
      if (off || !h || taking || d !== day || dropNext) return
      try {
        if (seq == null) { _begin(d, repaired); return }
        end = KEEP_HEAD + bytes
        last = seq
        h.truncate(end)
        taking = true
        st.loaded = { bytes, seq }
      } catch { _fail('failed:write') }
    },
    /** One frame the consumer just applied, as published. */
    add(d, f, bytes) {
      if (!taking || off || !h) return
      if (d !== day) { try { _begin(d, 0) } catch { _fail('failed:write'); return } }   // the day turned while the page was open
      if (f.prevSeq !== last || (last !== NO_SEQ && f.seq <= last)) { this.drop('unlinked'); return }
      if (end + 4 + bytes.length > MAX_BYTES) { _fail('size'); return }
      try {
        const rec = new Uint8Array(4 + bytes.length)
        putU32(rec, 0, bytes.length)
        rec.set(bytes, 4)
        if (h.write(rec, end) !== rec.length) throw new Error('short')
        end += rec.length
        last = f.seq
        st.frames++
      } catch { _fail('failed:write') }
    },
    /** The head says when the publisher last repaired `d` (0: never): frames kept under another repair are not the day's. */
    repairedAt(d, at) { if (taking && d === day && at !== repaired) this.drop('repaired') },
    /** What is kept cannot be trusted (or is of no use): emptied. Nothing is kept again until the next `open`. */
    drop(why) {
      st.drops.push(String(why))
      if (st.drops.length > 8) st.drops.shift()
      taking = false
      if (!h) { dropNext = true; return }
      try { h.truncate(0) } catch { _fail('failed:write') }
    },
    /** A bar pack needs its room: gone, for the rest of this worker. Resolves to the bytes given back. */
    spare() {
      off = 'no-room'
      taking = false
      const run = chain.then(async () => {
        let bytes = 0
        try { if (!h) h = await io.open(KEEP_FILE); bytes = h.size() } catch { /* none, or open elsewhere */ }
        _close()
        try { await io.remove(KEEP_FILE) } catch { return 0 }
        return bytes
      })
      chain = run
      return run
    },
    /** Let the file go (another worker may take it). */
    close() { taking = false; _close() },
    status: () => ({ day, bytes: end, seq: last === NO_SEQ ? null : last, taking, off, ...st, drops: [...st.drops] }),
  }
}
