// The Support page's Quick Answers as the Help chunks read them (helpAnswers.js): fetched as code on first use,
// one list, and a vote when one of them answered the question.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const LIST = [
  { id: 'chart-blank', topic: 'charts', q: 'My chart is blank', keywords: 'chart' },
  { id: 'chart-tf', topic: 'charts', q: 'Changing the timeframe', keywords: 'chart' },
  { id: 'billing', topic: 'billing', q: 'Changing my card', keywords: 'billing' },
  { id: 'chart-draw', topic: 'charts', q: 'Drawing on a chart', keywords: 'chart' },
]
const ctl = { fail: false, loads: 0, shape: 'full' }
const supportPage = () => {
  ctl.loads += 1
  if (ctl.fail) throw new Error('Failed to fetch dynamically imported module')
  if (ctl.shape === 'old') return {}
  return {
    visibleFaqs: () => LIST,
    inferSourceTopic: (loc) => (String(loc?.state?.from || '').startsWith('/charts') ? 'charts' : null),
  }
}
async function fresh() {
  vi.resetModules()
  vi.doMock('../../pages/Support', supportPage)
  return import('./helpAnswers')
}

beforeEach(() => { ctl.fail = false; ctl.loads = 0; ctl.shape = 'full' })
afterEach(() => { vi.doUnmock('../../pages/Support'); vi.restoreAllMocks() })

describe('loadAnswers', () => {
  it('gives the page’s own list, and asks for its code once', async () => {
    const { loadAnswers } = await fresh()
    expect(await loadAnswers()).toBe(LIST)
    expect(await loadAnswers()).toBe(LIST)
    expect(ctl.loads).toBe(1)
  })

  it('code that cannot load is no answers, and the next call tries again', async () => {
    ctl.fail = true
    const { loadAnswers } = await fresh()
    expect(await loadAnswers()).toBeNull()
    ctl.fail = false
    vi.doMock('../../pages/Support', supportPage)
    expect(await loadAnswers()).toBe(LIST)
  })

  it('a page from a build that has no such list is no answers', async () => {
    ctl.shape = 'old'
    const { loadAnswers } = await fresh()
    expect(await loadAnswers()).toBeNull()
  })
})

describe('answersForPath: the answers about the page the member is on', () => {
  it('nothing before the answers have loaded', async () => {
    const { answersForPath } = await fresh()
    expect(answersForPath(LIST, '/charts')).toEqual([])
  })

  it('the page’s own topic, by the Support page’s rule, up to the limit', async () => {
    const { answersForPath, loadAnswers } = await fresh()
    const list = await loadAnswers()
    expect(answersForPath(list, '/charts').map((f) => f.id)).toEqual(['chart-blank', 'chart-tf', 'chart-draw'])
    expect(answersForPath(list, '/charts', 2).map((f) => f.id)).toEqual(['chart-blank', 'chart-tf'])
  })

  it('a page with no topic of its own, and a list that is not one, give nothing', async () => {
    const { answersForPath, loadAnswers } = await fresh()
    const list = await loadAnswers()
    expect(answersForPath(list, '/settings')).toEqual([])
    expect(answersForPath(null, '/charts')).toEqual([])
  })
})

describe('voteHelpful: "That answered it"', () => {
  it('is one helpful vote for that answer', async () => {
    const { voteHelpful } = await fresh()
    globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    voteHelpful('chart blank/1')
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    const [url, init] = globalThis.fetch.mock.calls[0]
    expect(url).toBe('/api/auth/faq-vote/chart%20blank%2F1')
    expect(init.method).toBe('POST')
    expect(JSON.parse(init.body)).toEqual({ helpful: true })
  })

  it('a vote that does not arrive changes nothing and throws nothing', async () => {
    const { voteHelpful } = await fresh()
    globalThis.fetch = vi.fn(async () => { throw new Error('offline') })
    expect(() => voteHelpful('billing')).not.toThrow()
    globalThis.fetch = vi.fn(() => { throw new Error('no fetch') })
    expect(() => voteHelpful('billing')).not.toThrow()
  })
})
