// (2026-12-30) One indicator may read 40 other symbols: its requests go out a few at a time, never all at once.
import { describe, it, expect, beforeEach } from 'vitest'
import { AT_ONCE, clearSecondaryBars, ensureAll, fetchSecondaryBars } from './secondaryBars'

const NAMES = Array.from({ length: 40 }, (_, i) => `AA${String.fromCharCode(65 + Math.floor(i / 26))}${String.fromCharCode(65 + (i % 26))}`)
const PAYLOAD = { bars: [{ t: '2026-12-29', o: 1, h: 2, l: 1, c: 2, v: 10 }] }
const settle = () => new Promise((r) => setTimeout(r, 0))

/** A door that answers only when told to. */
function door() {
  const open = []
  const asked = []
  return { asked, open, get: (url) => { asked.push(url); return new Promise((resolve, reject) => open.push({ resolve, reject })) } }
}

beforeEach(() => clearSecondaryBars())

describe('the requests of a chart that reads many symbols', () => {
  it('AO1 ⭐ twelve at a time, in order, and every one is answered', async () => {
    const d = door()
    ensureAll(NAMES, 'D', 300, d.get)
    await settle()
    expect(d.asked).toHaveLength(AT_ONCE)
    let done = 0
    while (done < NAMES.length) {
      expect(d.asked.length - done).toBeLessThanOrEqual(AT_ONCE)
      d.open[done].resolve(PAYLOAD)
      done += 1
      await settle()
    }
    expect(d.asked.map((u) => u.match(/AA[A-Z]{2}/)[0])).toEqual(NAMES)
    expect([...ensureAll(NAMES, 'D', 300, d.get).values()].every((e) => e.status === 'available')).toBe(true)
  })
  it('AO2 one that fails or is aborted gives its place to the next', async () => {
    const d = door()
    ensureAll(NAMES.slice(0, AT_ONCE + 2), 'D', 300, d.get)
    await settle()
    d.open[0].reject(new Error('HTTP 503'))
    d.open[1].reject(Object.assign(new Error('gone'), { canceled: true }))
    await settle()
    expect(d.asked).toHaveLength(AT_ONCE + 2)
  })
  it('AO3 a cleared chart starts afresh: nothing left waiting is asked, and an old answer frees no place', async () => {
    const old = door()
    ensureAll(NAMES, 'D', 300, old.get)
    await settle()
    clearSecondaryBars()
    const d = door()
    ensureAll(NAMES, 'D', 300, d.get)
    old.open.forEach((o) => o.resolve(PAYLOAD))
    await settle()
    expect(old.asked).toHaveLength(AT_ONCE)
    expect(d.asked).toHaveLength(AT_ONCE)
    d.open[0].resolve(PAYLOAD)                     // the place it frees is this chart's, never the old one's
    await settle()
    expect(old.asked).toHaveLength(AT_ONCE)
    expect(d.asked).toHaveLength(AT_ONCE + 1)
  })
  it('AO4 control: a chart that reads a few asks for them all at once, as it always did', async () => {
    const d = door()
    NAMES.slice(0, AT_ONCE).forEach((n) => fetchSecondaryBars(n, 'D', 300, d.get))
    await settle()
    expect(d.asked).toHaveLength(AT_ONCE)
  })
})
