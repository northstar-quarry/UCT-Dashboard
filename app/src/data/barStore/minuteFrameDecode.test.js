// @vitest-environment node
// ⭐ THE PAGE'S MINUTE FILE IS DECODED OFF THE MAIN THREAD, CUT DOWN TO THE HELD SYMBOLS (2026-12-09, #4424).
//   D1 the cut frame IS the decoded frame restricted to the kept symbols: header, blocks (minute, kind), rows, av, daily
//   D2 through the real worker module: the same frame, and the bytes are transferred (not copied)
//   D3 a frame the decoder REFUSES comes back as the same FrameError with its header (the consumer applies a gap)
//   D4 a worker that dies fails the read in flight; later reads are decoded here; no Worker at all: decoded here
//   (D5, the page feed decodes every minute file through it with the held symbols: minuteFeed.page.test.js)
import { describe, it, expect, vi, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { decodeFrame, todayFrames, FrameError, crc32 } from '../../lib/minuteFrames/codec'
import { pickSymbols } from '../../lib/minuteFrames/pickFrame'
import { createFrameDecoder } from './minuteFrameDecode'

const fixture = (n) => new Uint8Array(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/minute_frames', n)))

/** Every row of `f` as [symbol, block minute, block kind, o, h, l, c, v, av], in order. */
function rowsOf(f) {
  const out = []
  for (const b of f.blocks) for (let r = b.start; r < b.end; r++) {
    out.push([f.symbols[f.sym[r]], b.minute, b.kind, f.o[r], f.h[r], f.l[r], f.c[r], f.v[r], f.av ? f.av[r] : null])
  }
  return out
}
const dailyOf = (f) => (f.daily ? Array.from({ length: f.daily.n }, (_, r) => [f.symbols[f.daily.sym[r]], f.daily.o[r],
  f.daily.h[r], f.daily.l[r], f.daily.c[r], f.daily.v[r], f.daily.pc ? f.daily.pc[r] : null]) : null)
const head = (f) => ({ day: f.day, seq: f.seq, prevSeq: f.prevSeq, epoch: f.epoch, minute: f.minute, flags: f.flags,
  complete: f.complete, withAv: f.withAv, dailyStale: f.dailyStale, blocks: f.blocks.map((b) => [b.minute, b.kind]) })

function same(full, cut, keep) {
  expect(head(cut)).toEqual(head(full))
  expect(rowsOf(cut)).toEqual(rowsOf(full).filter((r) => keep.includes(r[0])))
  const d = dailyOf(full)
  expect(dailyOf(cut)).toEqual(d && d.filter((r) => keep.includes(r[0])))
}

/** The real worker module, run in this thread as a Worker-like object (its `self` is ours). */
let workerOnMessage = null
beforeAll(async () => {
  const self = { postMessage: (m, tr) => self.out(m, tr) }
  globalThis.self = self
  await import('./minuteFrameDecode.worker.js')
  workerOnMessage = self.onmessage
  workerOnMessage.self = self
})
function realWorker({ seen = [] } = {}) {
  const w = {
    postMessage(m, transfer) {
      seen.push({ m, transfer })
      queueMicrotask(() => {
        workerOnMessage.self.out = (reply, tr) => { seen.push({ reply, tr }); w.onmessage?.({ data: reply }) }
        workerOnMessage({ data: m })
      })
    },
    terminate: vi.fn(),
  }
  return w
}

describe('D the cut frame', () => {
  it('D1 is the decoded frame restricted to the kept symbols, for every frame of a day and every codec case', () => {
    const keep = ['DENSE', 'THIN']
    let n = 0
    for (const f of todayFrames(fixture('day_regular.today.bin'))) { same(f, pickSymbols(f, keep), keep); n++ }
    expect(n).toBe(960)
    for (const name of ['codec_plain.bin', 'codec_with_av.bin', 'codec_daily.bin', 'codec_daily_prev.bin', 'codec_daily_with_av.bin']) {
      const f = decodeFrame(fixture(name))
      const k = f.symbols.filter((_, i) => i % 2 === 0)
      same(f, pickSymbols(f, k), k)
    }
  })

  it('D2 through the real worker module: the same frame, and the bytes are TRANSFERRED to it', async () => {
    const seen = []
    const d = createFrameDecoder({ makeWorker: () => realWorker({ seen }) })
    const raw = fixture('codec_daily_with_av.bin')
    const full = decodeFrame(raw.slice())
    const keep = full.symbols.slice(0, 3)
    const got = await d.decode(raw, keep)
    same(full, got, keep)
    expect(seen[0].transfer).toEqual([raw.buffer])
    expect(d.stats()).toMatchObject({ worker: 1, inline: false })
  })

  it('D3 a frame the decoder refuses comes back as the same FrameError with its header; damaged bytes without one', async () => {
    const d = createFrameDecoder({ makeWorker: () => realWorker() })
    const raw = fixture('codec_plain.bin')
    const odd = raw.slice()
    odd[5] |= 0x80                                                  // a flag bit this decoder does not know...
    const crc = crc32(odd, 0, odd.length - 4)                       // ...with the publisher's own CRC: refused for good
    for (let k = 0; k < 4; k++) odd[odd.length - 4 + k] = (crc >>> (8 * k)) & 0xff
    const here = (() => { try { decodeFrame(odd.slice()) } catch (e) { return e } })()
    expect(here.frame).toMatchObject({ seq: decodeFrame(raw.slice()).seq })
    const refused = await d.decode(odd, ['A']).catch((e) => e)
    expect(refused).toBeInstanceOf(FrameError)
    expect(refused.message).toBe(here.message)
    expect(refused.frame).toEqual(here.frame)
    const cut = await d.decode(raw.slice(0, 20), ['A']).catch((e) => e)
    expect(cut).toBeInstanceOf(FrameError)
    expect(cut.frame).toBe(null)                                    // asked for again by the consumer
  })

  it('D4 a worker that dies fails the read in flight; later reads are decoded here; no Worker: decoded here', async () => {
    let w
    const d = createFrameDecoder({ makeWorker: () => (w = { postMessage: () => {}, terminate: vi.fn() }) })
    const p = d.decode(fixture('codec_plain.bin'), ['A'])
    w.onerror()
    await expect(p).rejects.toThrow('stopped')
    const f = await d.decode(fixture('codec_plain.bin'), ['A'])
    expect(f.symbols).toEqual(['A'])
    expect(d.stats()).toMatchObject({ inline: true, failed: 1 })
    const none = createFrameDecoder({ makeWorker: null })
    expect((await none.decode(fixture('codec_plain.bin'), ['AA'])).symbols).toEqual(['AA'])
  })
})
