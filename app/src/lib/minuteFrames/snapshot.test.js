// @vitest-environment node
// THE DAY SNAPSHOT's reader (snapshot.js) against the bytes the PYTHON writer made (api/services/minute_snapshot.py,
// tests/minute_snapshot_fixture.py): a snapshot must give, row for row and bit for bit, what codec.js reads from the
// day file it was made of.
//   N1 every fixture snapshot: the header is the head's entry, the chain is the day file's frames, each symbol's rows
//      are its records in the order the frames carried them (the same floats), its daily row the publisher's newest,
//      and each symbol sits in the shard its name hashes to (the device computes it from its own spelling)
//   N2 the gaps a chain shows fall among a symbol's rows where they fell among its frames (`markers`), and the rows of
//      a frame the reader refuses are left out (`skip`)
//   N3 bytes that are not the section asked for are refused: a flipped byte, another snapshot's chain, another shard
//   N4 a head entry this reader cannot use is not used (snapMeta: null)
//   N5 the tests' own writer (testing/snapWriter.js) writes what the Python writer writes: every section, inflated, the
//      same bytes
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { todayFrames, FLAG_AV, NO_SEQ, FrameError } from './codec'
import { snapMeta, snapHeader, headerMatches, inflateSection, decodeChain, decodeShard, chainFrame, shardOf, normSym, GAP_ROW } from './snapshot'
import { writeSnapshot } from './testing/snapWriter'

const fixture = (name) => new Uint8Array(fs.readFileSync(new URL(`../../../../tests/fixtures/minute_frames/${name}`, import.meta.url)))
const CASES = JSON.parse(fs.readFileSync(new URL('../../../../tests/fixtures/minute_frames/snap_cases.json', import.meta.url), 'utf8'))
const NAMES = ['rich', 'regular', 'halfday', 'daily']
const u32 = (b, p) => (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216

function rawFrames(today) {
  const out = []
  let pos = 16
  while (pos < today.length - 12) { const len = u32(today, pos); out.push(today.subarray(pos + 4, pos + 4 + len)); pos += 4 + len }
  return out
}

/** sym -> flat [minute, kind, o, h, l, c, v, av] of every record of the day file, in order, and each row's frame index. */
function rowsOfToday(today) {
  const by = new Map()
  const frames = []
  let fi = 0
  for (const f of todayFrames(today)) {
    frames.push({ day: f.day, seq: f.seq, prevSeq: f.prevSeq, epoch: f.epoch, minute: f.minute, flags: f.flags })
    for (const blk of f.blocks) {
      for (let r = blk.start; r < blk.end; r++) {
        const sym = f.symbols[f.sym[r]]
        let e = by.get(sym)
        if (!e) { e = { rows: [], fis: [] }; by.set(sym, e) }
        e.rows.push(blk.minute, blk.kind, f.o[r], f.h[r], f.l[r], f.c[r], f.v[r], f.av ? f.av[r] : NaN)
        e.fis.push(fi)
      }
    }
    fi++
  }
  return { by, frames }
}

async function open(name) {
  const c = CASES.cases[name]
  const bytes = fixture(c.file)
  const meta = snapMeta({ snap: c.snap })
  const header = snapHeader(bytes.subarray(0, meta.hdr))
  const chain = decodeChain(await inflateSection(bytes.subarray(meta.hdr, meta.hdr + meta.chain)))
  const shard = async (k, o = {}) => decodeShard(await inflateSection(bytes.subarray(meta.offs[k], meta.offs[k] + meta.lens[k])), chain, { k, ...o })
  return { c, bytes, meta, header, chain, shard }
}

const same = (a, b) => a.length === b.length && a.every((x, i) => Object.is(x, b[i]))

describe('a snapshot is the day file, symbol by symbol', () => {
  for (const name of NAMES) {
    it(`N1 ${name}: header, chain, every symbol's rows and daily row, each in its shard`, async () => {
      const S = await open(name)
      expect(S.meta).not.toBeNull()
      expect(S.meta.n).toBe(CASES.n_shards)
      expect(headerMatches(S.header, S.meta)).toBe(true)
      const today = fixture(S.c.today)
      const want = rowsOfToday(today)
      expect(S.chain.frames).toEqual(want.frames)
      expect(S.chain.seq).toBe(S.c.snap.seq)
      expect(S.header.day).toBe(want.frames[0].day)
      const seen = new Map()
      const dailyGot = {}
      let rows = 0
      for (let k = 0; k < S.meta.n; k++) {
        const sh = await S.shard(k)
        expect(sh.k).toBe(k)
        for (const s of sh.symbols) {
          expect(shardOf(s.sym, S.meta.n), s.sym).toBe(k)
          expect(S.c.shardOf[s.sym], `${s.sym}: the Python writer's shard`).toBe(k)
          seen.set(s.sym, s)
          rows += s.n
          if (s.daily) dailyGot[s.sym] = [s.daily.o, s.daily.h, s.daily.l, s.daily.c, s.daily.v, ...('pc' in s.daily ? [s.daily.pc] : [])]
        }
      }
      expect(rows).toBe(S.c.rows)
      expect(rows, 'NON-VACUITY').toBeGreaterThan(1000)
      expect([...seen.keys()].filter((s) => seen.get(s).rows).sort()).toEqual([...want.by.keys()].sort())
      for (const [sym, e] of want.by) expect(same(seen.get(sym).rows, e.rows), `${sym}: its rows, bit for bit`).toBe(true)
      expect(dailyGot).toEqual(S.c.daily)
    })
  }

  it('N1 the rich day carries an av on almost every row, a symbol with a daily row and no minute, and prev closes', async () => {
    const S = await open('rich')
    expect(S.chain.frames.every((f) => f.flags & FLAG_AV)).toBe(true)
    expect(S.chain.frames[0].prevSeq).toBe(NO_SEQ)
    expect(new Set(S.chain.frames.map((f) => f.epoch)).size).toBe(2)
    const only = (await S.shard(shardOf('ONLYDAY', S.meta.n))).symbols.find((s) => s.sym === 'ONLYDAY')
    expect(only.rows).toBeNull()
    expect(only.daily).toEqual({ o: 12.5, h: 12.75, l: 12.25, c: 12.5, v: 8, pc: null })
    const eee = (await S.shard(shardOf('EEE', S.meta.n))).symbols.find((s) => s.sym === 'EEE')
    const avs = eee.rows.filter((_x, i) => i % 8 === 7)
    expect(avs.some(Number.isNaN) && avs.some(Number.isFinite)).toBe(true)
    expect(normSym('brk-b')).toBe('BRKB')
    expect(shardOf('BRK-B', 256)).toBe(shardOf('brk.b', 256))
    expect([shardOf('AAPL', 256), shardOf('NVDA', 256), shardOf('BRK-B', 256), shardOf('A', 256), shardOf('ZZZZZZZZZZ', 256)]).toEqual([11, 214, 8, 204, 245])
  })

  it('N2 gap markers fall where the gaps fell among a symbol\'s frames; a refused frame\'s rows are left out', async () => {
    const S = await open('rich')
    const today = fixture(S.c.today)
    const want = rowsOfToday(today)
    const k = shardOf('AAA', S.meta.n)
    const e = want.by.get('AAA')
    // three gaps: before frame 0's rows, after frame 10's rows (an incomplete minute), before frame 40's
    const markers = [[-0.5, 0], [10.5, 1], [39.5, 2]]
    const got = (await S.shard(k, { markers })).symbols.find((s) => s.sym === 'AAA').rows
    const exp = []
    let mi = 0
    for (let r = 0; r < e.fis.length; r++) {
      while (mi < markers.length && markers[mi][0] < e.fis[r]) { exp.push(GAP_ROW, markers[mi][1], 0, 0, 0, 0, 0, 0); mi++ }
      exp.push(...e.rows.slice(r * 8, r * 8 + 8))
    }
    expect(mi).toBe(3)
    expect(same(got, exp)).toBe(true)
    expect(got.slice(0, 2)).toEqual([GAP_ROW, 0])
    // a gap after its last row still closes its rows; a symbol with no row gets none
    const late = [[1e6, 7]]
    const tail = (await S.shard(k, { markers: late })).symbols.find((s) => s.sym === 'AAA').rows
    expect(tail.slice(-8)).toEqual([GAP_ROW, 7, 0, 0, 0, 0, 0, 0])
    const kOnly = shardOf('ONLYDAY', S.meta.n)
    expect((await S.shard(kOnly, { markers: late })).symbols.find((s) => s.sym === 'ONLYDAY').rows).toBeNull()
    // skip: the rows of frames 3 and 4 are not given
    const skip = new Uint8Array(S.chain.frames.length)
    skip[3] = 1
    skip[4] = 1
    const cut = (await S.shard(k, { skip })).symbols.find((s) => s.sym === 'AAA')
    const keep = []
    for (let r = 0; r < e.fis.length; r++) if (e.fis[r] !== 3 && e.fis[r] !== 4) keep.push(...e.rows.slice(r * 8, r * 8 + 8))
    expect(keep.length).toBeLessThan(e.rows.length)
    expect(same(cut.rows, keep)).toBe(true)
    expect(cut.n).toBe(keep.length / 8)
    // accept: a refused symbol's rows are not built, its columns are still read past (the next symbol is whole)
    const none = (await S.shard(k, { accept: (s) => s !== 'AAA' })).symbols
    expect(none.find((s) => s.sym === 'AAA').rows).toBeNull()
    for (const s of none) if (s.sym !== 'AAA' && want.by.has(s.sym)) expect(same(s.rows, want.by.get(s.sym).rows)).toBe(true)
    // a chain entry is the frame the consumer checks, with no rows; one with a flag this reader does not know is refused
    const f = chainFrame(S.chain.frames[5])
    expect(f).toMatchObject({ seq: S.chain.frames[5].seq, withAv: true, complete: true, blocks: [], daily: null })
    expect(chainFrame({ ...S.chain.frames[5], flags: 0x41 })).toMatchObject({ refused: true, seq: S.chain.frames[5].seq })
    expect(S.chain.frames.some((x) => chainFrame(x).hasDaily) && S.chain.frames.some((x) => !chainFrame(x).complete)).toBe(true)
  })

  it('N3 a damaged section, another snapshot\'s chain and another shard are refused', async () => {
    const S = await open('rich')
    const k = shardOf('AAA', S.meta.n)
    const raw = await inflateSection(S.bytes.subarray(S.meta.offs[k], S.meta.offs[k] + S.meta.lens[k]))
    const bad = raw.slice()
    bad[bad.length >> 1] ^= 0x10
    expect(() => decodeShard(bad, S.chain, { k })).toThrow(/crc/)
    expect(() => decodeShard(raw, S.chain, { k: k + 1 })).toThrow(/not the shard asked for/)
    expect(() => decodeShard(raw, { ...S.chain, seq: S.chain.seq - 1 }, { k })).toThrow(/not this chain/)
    expect(() => decodeShard(raw, { ...S.chain, frames: S.chain.frames.slice(1) }, { k })).toThrow(/not this chain/)
    expect(() => decodeShard(raw.subarray(0, raw.length - 9), S.chain, { k })).toThrow(FrameError)
    const chainRaw = await inflateSection(S.bytes.subarray(S.meta.hdr, S.meta.hdr + S.meta.chain))
    const badChain = chainRaw.slice()
    badChain[22] ^= 1
    expect(() => decodeChain(badChain)).toThrow(/crc/)
    const head = S.bytes.slice(0, S.meta.hdr)
    head[30] ^= 1
    expect(() => snapHeader(head)).toThrow(/crc/)
    expect(() => snapHeader(S.bytes.subarray(0, 40))).toThrow(/truncated/)
    await expect(inflateSection(raw)).rejects.toThrow(/not gzip/)
  })

  it('N4 a head entry of another shape is not used', () => {
    const ok = CASES.cases.rich.snap
    expect(snapMeta({ snap: ok })).not.toBeNull()
    const bad = [
      null, { ...ok, v: 2 }, { ...ok, seq: -1 }, { ...ok, seq: 1.5 }, { ...ok, name: 'today.bin' }, { ...ok, name: '../x/snap-0404-1795000000000.bin' },
      { ...ok, name: `snap-${String(ok.seq + 1).padStart(4, '0')}-1795000000000.bin` }, { ...ok, hdr: ok.hdr + 4 }, { ...ok, chain: 0 },
      { ...ok, shards: [] }, { ...ok, shards: ok.shards.map((x, i) => (i === 3 ? 0 : x)) }, { ...ok, shards: ok.shards.slice(1) },
      { ...ok, bytes: ok.bytes + 1 }, { ...ok, shards: 'x' },
    ]
    for (const s of bad) expect(snapMeta({ snap: s }), JSON.stringify(s)?.slice(0, 80)).toBeNull()
    expect(snapMeta({})).toBeNull()
    expect(snapMeta(null)).toBeNull()
    const m = snapMeta({ snap: ok })
    expect(m.offs[0]).toBe(ok.hdr + ok.chain)
    expect(m.offs[m.n - 1] + m.lens[m.n - 1]).toBe(ok.bytes)
  })

  for (const name of NAMES) {
    it(`N5 ${name}: the tests' writer writes the Python writer's sections`, async () => {
      const S = await open(name)
      const w = writeSnapshot(rawFrames(fixture(S.c.today)), { epoch: S.header.epoch })
      expect(w.meta.seq).toBe(S.meta.seq)
      const inflate = (u) => new Uint8Array(zlib.gunzipSync(u))
      expect(Buffer.from(w.raw.chain).equals(Buffer.from(inflate(S.bytes.subarray(S.meta.hdr, S.meta.hdr + S.meta.chain))))).toBe(true)
      for (let k = 0; k < S.meta.n; k++) {
        const theirs = inflate(S.bytes.subarray(S.meta.offs[k], S.meta.offs[k] + S.meta.lens[k]))
        expect(Buffer.from(w.raw.shards[k]).equals(Buffer.from(theirs)), `shard ${k}`).toBe(true)
      }
      // ...and what it assembles is a snapshot this reader takes
      const meta = snapMeta({ snap: w.meta })
      expect(headerMatches(snapHeader(w.bytes.subarray(0, meta.hdr)), meta)).toBe(true)
    })
  }
})
