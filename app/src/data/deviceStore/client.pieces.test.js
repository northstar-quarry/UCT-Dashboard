// @vitest-environment node
// THE PIECE SWITCH ON THE PAGE (2026-12-12, client.js PIECES_KEY, piece.js). In a browser whose switch is on ('1' on, '0'
// off, anything else the default: ON since 2026-12-13, #5195) every read asks the leader for the edge's piece; the leader
// waits for it only on the member's own (URGENT) read and only starts it, inside a budget, for a background one.
// (2026-12-14) The cases below name the browser's key themselves (a stubbed localStorage): "off" was written when the
// default was off and read it from no key at all, so flipping PIECES_DEFAULT turned it red without touching its subject.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { createDeviceClient, piecesOn, PIECES_KEY, PIECES_DEFAULT } from './client'

function manualWorker() {
  const w = { onmessage: null, onerror: null, posted: [], terminate: vi.fn() }
  w.postMessage = (m) => { w.posted.push(m) }
  w.reads = () => w.posted.filter((m) => m.op === 'read')
  return w
}
const boot = (opts = {}) => {
  const w = manualWorker()
  return { w, c: createDeviceClient({ makeWorker: () => w, afterPaint: () => {}, ...opts }) }
}
/** This browser's localStorage holding only `PIECES_KEY` = `piece` (null: the key unset); the client's other keys unset. */
const storageWithPiece = (piece) => {
  const getItem = vi.fn((k) => (k === PIECES_KEY ? piece : null))
  vi.stubGlobal('localStorage', { getItem, setItem: () => {}, removeItem: () => {} })
  return getItem
}
afterEach(() => { vi.unstubAllGlobals() })

describe('the piece switch', () => {
  it('is ON by default; "1" on, "0" off, anything else the default', () => {
    expect(PIECES_KEY).toBe('uct.deviceStore.piece')
    expect(PIECES_DEFAULT).toBe(true)
    const at = (v) => piecesOn({ read: () => v })
    expect(at(null)).toBe(true)
    expect(at('1')).toBe(true)
    expect(at('0')).toBe(false)
    expect(at('true')).toBe(true)
    expect(piecesOn({ dflt: true, read: () => null })).toBe(true)
    expect(piecesOn({ dflt: true, read: () => '0' })).toBe(false)
    expect(piecesOn({ read: () => { throw new Error('no storage') } })).toBe(true)
    expect(piecesOn({ dflt: false, read: () => null })).toBe(false)
  })

  it('on: every read carries piece: true (the leader waits for it only on an urgent one)', () => {
    const { w, c } = boot({ pieces: () => true })
    c.getBars('SMALL', '5', { urgent: true })
    c.getBars('OTHER', '5')
    const [u, b] = w.reads()
    expect(u).toMatchObject({ sym: 'SMALL', tf: '5', urgent: true, piece: true })
    expect(b.sym).toBe('OTHER')
    expect(b.urgent).toBeUndefined()
    expect(b.piece).toBe(true)
  })

  it("off (this browser's key '0'): no read carries piece", () => {
    const getItem = storageWithPiece('0')
    const { w, c } = boot()
    c.getBars('SMALL', '5', { urgent: true })
    expect(getItem, 'NON-VACUITY: the client read the key').toHaveBeenCalledWith(PIECES_KEY)
    expect(w.reads()[0].urgent).toBe(true)
    expect(w.reads()[0].piece).toBeUndefined()
  })

  it('the default (the key unset): every read carries piece', () => {
    const getItem = storageWithPiece(null)
    const { w, c } = boot()
    c.getBars('SMALL', '5', { urgent: true })
    c.getBars('OTHER', '5')
    expect(getItem, 'NON-VACUITY: the client read the key').toHaveBeenCalledWith(PIECES_KEY)
    expect(w.reads().map((r) => r.piece)).toEqual([true, true])
  })
})
