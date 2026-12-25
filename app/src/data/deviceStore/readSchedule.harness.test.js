// @vitest-environment node
// ⭐ (2026-12-23, ./readSchedule) THE KEYSTROKE HARNESS: main-thread work the device reads' answers put in front of each
// key and of Enter, on a linked board of 8 charts, with the read schedule OFF (one message per read, every answer handed
// over in its own task) and ON (one message per batch, the answers of names typed through and of completions the member
// is not on handed over at an idle moment).
//
// A MODEL, NOT A BROWSER: the real device client (client.js) over a worker that answers each message `DL` ms after it was
// sent (the page's own queue: rt.dl, 25-40 ms on a normal PC, 147 ms p50 on the slow device), and a continuation that
// costs `W` ms of main thread per answer handed over (the store's `_deviceHit` row build + the subscribers it wakes). The
// typing: N, NV, NVD, NVDA 100 ms apart (the rig's ~4x typist), Enter 120 ms after the last key; per text the typed lane
// reads its top at every board timeframe (urgent) and its second and third names (background), and the decided name's
// host reads (primeGroupNow) go once more for the group. What is measured: ms of answer work run OUTSIDE idle callbacks
// before Enter (it delays a key or Enter), and worker messages sent. Printed as one table; `HARNESS_OUT` writes it.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { writeFileSync } from 'node:fs'
import { createDeviceClient } from './client'
import { batchDeviceReads, noteTypedNames, _resetReadSchedule } from './readSchedule'

const TFS = ['1', '5', '15', '30', '60', 'D', '1', '5']   // 8 charts (W / M read D: the same key twice is one read)
const BOARD = [...new Set(TFS)]
const COLS = () => ({ t: new Float64Array([1, 2]), o: new Float64Array(2), h: new Float64Array(2), l: new Float64Array(2), c: new Float64Array(2), v: new Float64Array(2) })
const TEXTS = [
  { top: 'N', others: ['NVDA', 'NFLX'] },
  { top: 'NVDA', others: ['NVD', 'NVO'] },     // "NV": the busiest completion first
  { top: 'NVD', others: ['NVDA', 'NVDL'] },     // "NVD": the ticker typed
  { top: 'NVDA', others: [], decided: true },   // "NVDA": decided
]
const GAP = 100, ENTER_AFTER = 120

async function run({ on, DL, W }) {
  _resetReadSchedule()
  vi.useFakeTimers()
  let clock = 0
  const posted = []
  let work = 0              // answer work run outside idle callbacks before Enter (ms, modelled)
  let workIdle = 0
  let inIdle = false
  let entered = false
  const w = { onmessage: null, onerror: null, terminate() {} }
  w.postMessage = (m) => {
    posted.push(m)
    const reads = m.op === 'readBatch' ? m.reads : m.op === 'read' ? [m] : []
    if (!reads.length) return
    setTimeout(() => {
      if (m.op === 'readBatch') w.onmessage({ data: { type: 'replies', replies: reads.map((r) => ({ id: r.id, ok: true, res: COLS() })) } })
      else w.onmessage({ data: { id: m.id, ok: true, res: COLS() } })
    }, DL)
  }
  const idles = []
  const c = createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, readSchedule: () => on, cacheTtlMs: 1, now: () => clock,
    quiet: (fn) => idles.push(fn) })
  const cost = () => { if (inIdle) workIdle += W; else if (!entered) work += W }
  const read = (sym, tf, urgent) => c.getBars(sym, tf, urgent ? { urgent: true } : {}).then((x) => { if (x) cost() })
  for (let i = 0; i < TEXTS.length; i++) {
    const t = TEXTS[i]
    noteTypedNames({ top: t.top, others: t.others })
    batchDeviceReads(() => { for (const tf of BOARD) read(t.top, tf, true) })
    for (const s of t.others) read(s, BOARD[0], false)
    if (t.decided) batchDeviceReads(() => { for (const tf of BOARD) read(t.top, tf, true) })
    for (let k = 0; k < 6; k++) await Promise.resolve()
    const step = i < TEXTS.length - 1 ? GAP : ENTER_AFTER
    clock += step
    await vi.advanceTimersByTimeAsync(step)
  }
  entered = true
  noteTypedNames(null)
  inIdle = true
  for (const f of idles.splice(0)) f()
  await vi.advanceTimersByTimeAsync(1000)
  inIdle = false
  vi.useRealTimers()
  c.dispose()
  return { work, workIdle, messages: posted.filter((m) => m.op === 'read' || m.op === 'readBatch').length }
}

afterEach(() => { vi.useRealTimers(); _resetReadSchedule() })

describe('the keystroke harness (a model: see the header)', () => {
  it('answer work in front of the keys and Enter, schedule off vs on', async () => {
    const rows = []
    for (const [cls, DL, W] of [['normal', 30, 2], ['slow', 147, 6]]) {
      const off = await run({ on: false, DL, W })
      const on = await run({ on: true, DL, W })
      rows.push({ cls, DL, W, off, on })
      // never MORE work in front of the keys, and the board's reads in fewer messages
      expect(on.work).toBeLessThanOrEqual(off.work)
      expect(on.messages).toBeLessThan(off.messages)
    }
    const slow = rows.find((r) => r.cls === 'slow')
    expect(slow.on.work, 'on the slow device the typed-through answers leave the keys').toBeLessThan(slow.off.work)
    const table = ['class | dl ms | W ms/answer | OFF work-before-Enter / idle / msgs | ON work-before-Enter / idle / msgs',
      ...rows.map((r) => `${r.cls} | ${r.DL} | ${r.W} | ${r.off.work} / ${r.off.workIdle} / ${r.off.messages} | ${r.on.work} / ${r.on.workIdle} / ${r.on.messages}`)].join('\n')
    console.log(`\n[readSchedule harness]\n${table}\n`)
    if (process.env.HARNESS_OUT) { try { writeFileSync(process.env.HARNESS_OUT, `${table}\n`) } catch { /* optional */ } }
  })
})
