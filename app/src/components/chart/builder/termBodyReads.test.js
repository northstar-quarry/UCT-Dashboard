// ⛔ (TERM-033, 2026-12-02) THE BUILDER'S DOORS NEVER FOLD A FAILURE INTO `null`. The swallowed-fetch census
// (lib/swallowedFetch.census.test.js) went red on master with three body reads and three compute loads written
// `.catch(() => null)`. What each now does, with a control:
//   B1 the comment thread's read: a success whose body cannot be read THROWS (the thread shows its error, never "no
//      comments"); a refusal throws the server's sentence
//   B2 a comment write the server took (its status) whose body cannot be read answers WRITE_BODY_UNREAD (the caller's
//      reload reads the truth), never a thrown "did not go through"
//   B3 the TradingView report: filed by its status; an unreadable answer is FILED_BODY_UNREAD; a refusal its sentence
//   B4 a mark check whose engine chunk failed to load says so (LOAD_FAILED), never "the check is still loading"
import { describe, it, expect, vi, afterEach } from 'vitest'
import { commentsDoor, WRITE_BODY_UNREAD } from './comments/barCommentsDoor'
import { fileTvReport, FILED_BODY_UNREAD } from './inspect/TvCompareRow'
import { LOAD_FAILED } from './inspect/markCompute'
import { checkMarks } from './inspect/expectations'

const unreadable = (status = 200) => ({ ok: status < 400, status, json: async () => { throw new SyntaxError('Unexpected token <') } })
const answer = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

afterEach(() => { vi.unstubAllGlobals() })

describe('TERM-033: the builder doors keep a failure a failure', () => {
  it('B1 the thread read: an unreadable success throws; a refusal throws its sentence; CONTROL a readable answer', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => unreadable()))
    await expect(commentsDoor.list('u_0123456789ab', '100')).rejects.toThrow(/could not be read/)
    vi.stubGlobal('fetch', vi.fn(async () => answer({ detail: 'Comments are off for this indicator.' }, 403)))
    await expect(commentsDoor.list('u_0123456789ab', '100')).rejects.toThrow('Comments are off for this indicator.')
    vi.stubGlobal('fetch', vi.fn(async () => unreadable(500)))
    await expect(commentsDoor.list('u_0123456789ab', '100')).rejects.toThrow('That did not go through. Try again.')
    vi.stubGlobal('fetch', vi.fn(async () => answer({ comments: [] })))
    await expect(commentsDoor.list('u_0123456789ab', '100')).resolves.toEqual({ comments: [] })
  })

  it('B2 a write the server took whose answer cannot be read is WRITE_BODY_UNREAD, never "did not go through"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => unreadable()))
    await expect(commentsDoor.add('u_0123456789ab', '100', 'hi')).resolves.toBe(WRITE_BODY_UNREAD)
    await expect(commentsDoor.remove('u_0123456789ab', 7)).resolves.toBe(WRITE_BODY_UNREAD)
    vi.stubGlobal('fetch', vi.fn(async () => answer({ deleted: true })))
    await expect(commentsDoor.remove('u_0123456789ab', 7)).resolves.toEqual({ deleted: true })
    vi.stubGlobal('fetch', vi.fn(async () => answer({ detail: 'Not found' }, 404)))
    await expect(commentsDoor.remove('u_0123456789ab', 7)).rejects.toThrow('Not found')
  })

  it('B3 the TradingView report: an unreadable acceptance is FILED_BODY_UNREAD; a refusal its sentence; CONTROL a body', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => unreadable()))
    await expect(fileTvReport({})).resolves.toBe(FILED_BODY_UNREAD)
    vi.stubGlobal('fetch', vi.fn(async () => answer({ detail: 'Already filed today.' }, 429)))
    await expect(fileTvReport({})).rejects.toThrow('Already filed today.')
    vi.stubGlobal('fetch', vi.fn(async () => unreadable(502)))
    await expect(fileTvReport({})).rejects.toThrow('It could not be filed. Try again.')
    vi.stubGlobal('fetch', vi.fn(async () => answer({ filed: false })))
    await expect(fileTvReport({})).resolves.toEqual({ filed: false })
  })

  it('B4 a failed engine load is said as such; CONTROL: no compute yet still reads "still loading"', () => {
    const def = { plots: [{ key: 'value' }] }
    const marks = [{ t: '1', output: 'value', expect: true, symbol: 'AAA', tf: 'D' }]
    const bars = [{ t: '1', o: 1, h: 1, l: 1, c: 1, v: 1 }]
    const words = (r) => JSON.stringify(r)
    const failed = checkMarks(def, marks, { bars, symbol: 'AAA', tf: 'D', compute: LOAD_FAILED })
    const loading = checkMarks(def, marks, { bars, symbol: 'AAA', tf: 'D', compute: null })
    expect(words(failed)).toMatch(/could not be loaded/)
    expect(words(failed)).not.toMatch(/still loading/)
    expect(words(loading)).toMatch(/still loading/)
  })
})
