/**
 * A DATE LABEL'S UNIX SECOND, PARSED ONCE (2026-12-04, owner's board).
 *
 * Profile (JS self-profiler, owner's real board, 4 timeframe presses): the after-paint block that follows a press was
 * 140-190 ms, ~37% of it `dateLabelToUnix` (regex + split + Date.UTC) under `normT` -> `toBar` -> the local-copy
 * reducers, about 30 passes per press over the same few thousand daily dates. A label's unix second never changes.
 *   U1 dateLabelToUnix answers what it did (the pre-cache function, below) for every day 1900-2100 and for every input
 *      that is not a date label, asked twice (the second answer comes from the cache)
 *   U2 normT answers what it did (the pre-cache function, below) for date labels, longer date strings, numeric strings,
 *      numbers, ms and junk, twice
 *   U3 a label asked again runs no Date.UTC (red before the change)
 */
import { describe, it, expect, vi } from 'vitest'
import { dateLabelToUnix } from './types'
import { normT } from './reducer'

// The functions as they were (9f4eac781e), the reference both must keep answering.
function refDate(iso) {
  if (typeof iso !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return NaN
  const [y, m, d] = iso.split('-').map(Number)
  return Date.UTC(y, m - 1, d) / 1000
}
function refNormT(t, tf) {
  if (typeof t === 'string') {
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return refDate(t.slice(0, 10))
    t = Number(t)
  }
  if (!Number.isFinite(t)) return NaN
  const s = t > 1e11 ? Math.floor(t / 1000) : Math.floor(t)
  if ((tf === 'D' || tf === 'W' || tf === 'M') && s % 86400 !== 0) return 'date-tf-bucket'   // not this test's path
  return s
}
const same = (a, b) => Object.is(a, b) || (Number.isNaN(a) && Number.isNaN(b))

const ODD = ['', '2024', '2024-05', '2024-5-17', '2024-05-1', ' 2024-05-17', '2024-05-17 ', '2024/05/17', 'abcd-ef-gh',
  '2024-13-45', '2024-02-30', '0000-00-00', '9999-12-31', '1716000000', '1716000000000', '-5', 'NaN', 'Infinity',
  null, undefined, 0, 1716000000, NaN, {}, [], true]

describe('a date label\'s unix second, parsed once', () => {
  it('U1 every day 1900-2100 and every non-label answer as before, twice', () => {
    const labels = []
    for (let t = Date.UTC(1900, 0, 1); t <= Date.UTC(2100, 11, 31); t += 86400000) labels.push(new Date(t).toISOString().slice(0, 10))
    expect(labels.length).toBeGreaterThan(73_000)
    for (const pass of ['first', 'second']) {
      for (const x of [...labels, ...ODD]) {
        const got = dateLabelToUnix(x), want = refDate(x)
        if (!same(got, want)) expect([pass, x, got]).toEqual([pass, x, want])
      }
    }
  })

  it('U2 normT answers row times as before, twice', () => {
    const days = ['2024-05-17', '1999-12-31', '2026-12-03']
    const inputs = [...days, ...days.map((d) => d + 'T13:30:00Z'), ...days.map((d) => d + ' 09:30'), ...ODD.filter((x) => typeof x === 'string' || typeof x === 'number'),
      1716000000, 1716000000000, 1716000000.7, '1716000000', '1716000000000', -86400]
    for (const pass of ['first', 'second']) {
      for (const tf of ['5', '60']) {
        for (const x of inputs) {
          const got = normT(x, tf), want = refNormT(x, tf)
          if (!same(got, want)) expect([pass, tf, x, got]).toEqual([pass, tf, x, want])
        }
      }
      for (const x of [...days, ...days.map((d) => d + 'T00:00:00Z')]) {
        const got = normT(x, 'D'), want = refNormT(x, 'D')
        if (!same(got, want)) expect([pass, 'D', x, got]).toEqual([pass, 'D', x, want])
      }
    }
  })

  it('U3 a label asked again runs no Date.UTC', () => {
    const labels = []
    for (let t = Date.UTC(1995, 0, 1); t < Date.UTC(1999, 0, 1); t += 86400000) labels.push(new Date(t).toISOString().slice(0, 10))
    labels.map(dateLabelToUnix)
    const first = labels.map(dateLabelToUnix)
    const spy = vi.spyOn(Date, 'UTC')
    let n = -1, again, rows
    try {
      again = labels.map(dateLabelToUnix)
      rows = labels.map((l) => normT(l, 'D'))
      n = spy.mock.calls.length
    } finally { spy.mockRestore() }
    expect(again).toEqual(first)
    expect(rows).toEqual(first)
    expect(n).toBe(0)
  })
})
