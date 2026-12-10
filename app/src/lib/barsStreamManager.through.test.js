// The server's no-trade watermark on the bars stream (perf/stream-no-trade-watermark, 2026-12-08): stream.py
// `event: through` {e, m, since: {"SYM:TF": ms}} -> getStatus().proof { since, through, lastBarT }.
//   T1  a statement names a pair: its proof, WITHOUT `delivering` (a quiet name sends no frame)
//   T2  lastBarT is THIS connection's own record of frames (a resubscribe inside the debounce keeps the connection)
//   T3  void: {void:true}, the vendor down, a new connection, a closed connection, a malformed frame
//   T4  an older server sends none: proof null, `delivering` and liveSince exactly as before
//   T5  the event never reaches a bar listener and changes no delivery state (an older client has no listener at all:
//       EventSource drops a named event nobody listens to)
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import * as bars from './barsStreamManager'

class MockES {
  static instances = []
  constructor(url) {
    this.url = url; this.listeners = {}; this.onopen = null; this.onerror = null
    this.closed = false; MockES.instances.push(this)
  }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn) }
  close() { this.closed = true }
  _open() { if (this.onopen) this.onopen() }
  _emit(type, data) { (this.listeners[type] || []).forEach(fn => fn({ data: typeof data === 'string' ? data : JSON.stringify(data) })) }
  _error() { if (this.onerror) this.onerror() }
}

beforeEach(() => {
  MockES.instances = []
  global.EventSource = MockES
  try { localStorage.removeItem('uct.barsPool.disabled') } catch { /* ignore */ }
  bars._resetForTests()
})
afterEach(() => bars._resetForTests())

const flush = () => bars._flushRebuild()
const M = 1794493800000
const stmt = (since = { 'ZZA:1': M - 120000 }, m = M) => ({ e: 7, m, since })

function open(pairs = [['ZZA', '1']]) {
  const offs = pairs.map(([s, tf]) => bars.subscribe(s, tf, {}))
  flush()
  const es = MockES.instances.at(-1)
  es._open()
  return { es, offs }
}

describe('the no-trade watermark (event: through)', () => {
  it('T1 a statement naming the pair is its proof, with no frame and not delivering', () => {
    const { es } = open([['ZZA', '1'], ['ZZB', '1']])
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
    es._emit('through', stmt())
    const st = bars.getStatus('ZZA', '1')
    expect(st.delivering).toBe(false)
    expect(st.proof).toEqual({ since: M - 120000, through: M, lastBarT: null })
    expect(bars.getStatus('ZZB', '1').proof, 'a pair the statement does not name').toBe(null)
    es._emit('through', stmt({ 'ZZB:1': M - 60000 }, M + 60000))      // each statement replaces the last
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
    expect(bars.getStatus('ZZB', '1').proof).toEqual({ since: M - 60000, through: M + 60000, lastBarT: null })
  })

  it('T2 lastBarT is this connection\'s own newest frame, kept across a resubscribe on the same connection', () => {
    const { es, offs } = open()
    es._emit('bar', { sym: 'ZZA', tf: '1', bar: { t: M - 60000, c: 1, final: true } })
    es._emit('through', stmt())
    expect(bars.getStatus('ZZA', '1').proof.lastBarT).toBe(M - 60000)
    offs[0]()                                                          // the last subscriber leaves (its _keyState goes)
    bars.subscribe('ZZA', '1', {})                                     // ...and comes back inside the debounce
    flush()
    expect(MockES.instances.at(-1)).toBe(es)                           // the same connection
    expect(bars.getStatus('ZZA', '1').proof.lastBarT, 'a frame this connection delivered was forgotten').toBe(M - 60000)
    es._emit('bar', { sym: 'ZZA', tf: '1', bar: { c: 1 } })            // a frame without a readable bucket start
    expect(bars.getStatus('ZZA', '1').proof.lastBarT).toBe(Number.MAX_SAFE_INTEGER)
  })

  it('T3 void: the server\'s {void:true}, the vendor down, a malformed frame, a closed and a new connection', () => {
    const { es } = open()
    es._emit('through', stmt())
    es._emit('through', { void: true })
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
    es._emit('through', stmt())
    es._emit('status', { live: false })
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
    es._emit('status', { live: true })
    expect(bars.getStatus('ZZA', '1').proof, 'a statement from before the vendor went down came back').toBe(null)
    es._emit('through', stmt())
    es._emit('through', '{not json')
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
    es._emit('through', stmt())
    es._error()                                                         // the connection drops
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
  })

  it('T3b a rebuilt connection starts with no statement', () => {
    const { es } = open()
    es._emit('through', stmt())
    bars.subscribe('ZZB', '1', {})                                     // a new pair: a new connection
    flush()
    const es2 = MockES.instances.at(-1)
    expect(es2).not.toBe(es)
    es2._open()
    expect(bars.getStatus('ZZA', '1').proof).toBe(null)
  })

  it('T4 an older server (no through event): proof null, delivering exactly as before', () => {
    const { es } = open()
    es._emit('bar', { sym: 'ZZA', tf: '1', bar: { t: M, c: 1 } })
    const st = bars.getStatus('ZZA', '1')
    expect(st.delivering).toBe(true)
    expect(st.proof).toBe(null)
    expect(Number.isFinite(st.liveSince)).toBe(true)
  })

  it('T5 a through event reaches no bar listener and changes no delivery state', () => {
    const got = []
    bars.subscribe('ZZA', '1', { onBar: (d) => got.push(d) })
    flush()
    const es = MockES.instances.at(-1)
    es._open()
    const before = bars.getStatus('ZZA', '1')
    es._emit('through', stmt())
    bars._flushBars()
    expect(got).toEqual([])
    const after = bars.getStatus('ZZA', '1')
    expect({ ...after, proof: null }).toEqual({ ...before, proof: null })
    // an older client registered no 'through' listener: the same event is simply not delivered to it
    const old = new MockES('/x')
    old.addEventListener('bar', (e) => got.push(e))
    old._emit('through', stmt())
    expect(got).toEqual([])
  })
})
