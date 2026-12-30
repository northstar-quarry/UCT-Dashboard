// news.latest inside the phone apps (lib/xPosts.js): a post from X never reaches the UCT Agent's news answer. The
// news store's `social` rows are those posts. Inside the app the read names every other class, so the server sends
// none; a row that came anyway is dropped before the answer is built; and the gateway's read, which cannot leave them
// out, is never taken there. A browser is the control: the same request and the same rows as before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

let served = false
const gateway = vi.fn(async () => ({ text: 'THE GATEWAY ANSWER' }))
vi.mock('./capabilities/marketDataFacts', async (importOriginal) => ({
  ...(await importOriginal()),
  kindServed: (kind) => served && kind === 'news.company',
  answerNewsServed: (...args) => gateway(...args),
}))

import { getCapability } from './capabilities'
import { registerBuiltins } from './builtins'
import { NEWS_CLASSES_NO_POSTS } from './capabilities/news'
import { NEWS_CLASSES_NO_POSTS as DOCK_CLASSES } from '../pages/charts/widgets/dockPrefetch'

registerBuiltins()

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const ANDROID = { ...IOS, platform: 'android' }
const iso = (hoursAgo) => new Date(Date.now() - hoursAgo * 3600000).toISOString()
const NEWS = { id: 1, headline: 'NVIDIA unveils new data-center chip', source: 'Reuters', source_class: 'journalism', url: 'https://r/1', published_at: iso(2), sentiment: 'bullish' }
const FILING = { id: 3, headline: 'NVIDIA files its annual report', source: 'SEC', source_class: 'primary', url: 'https://sec/3', published_at: iso(30), sentiment: '' }
const POST = { id: 2, headline: 'NVIDIA SAID TO BE IN TALKS TO BUY A RIVAL', source: '@DeItaone', source_class: 'social', url: 'https://x.com/DeItaone/status/2', published_at: iso(1), sentiment: 'bullish' }
const STORE = [POST, NEWS, FILING]

let calls, obeys
const realFetch = globalThis.fetch
beforeEach(() => {
  calls = []; obeys = true; served = false; gateway.mockClear()
  // the route as the server answers it (api/routers/company_news.py): a `source_class` list keeps only those classes
  globalThis.fetch = vi.fn(async (url) => {
    const u = String(url); calls.push(u)
    const classes = new URL(u, 'http://x').searchParams.get('source_class')
    const items = classes && obeys ? STORE.filter((i) => classes.split(',').includes(i.source_class)) : STORE
    return new Response(JSON.stringify({ symbol: 'NVDA', items, has_more: false }), { status: 200, headers: { 'content-type': 'application/json' } })
  })
})
afterEach(() => {
  delete window.uctNative
  delete window.uctDesktop
  globalThis.fetch = realFetch
})

const ask = () => getCapability('news.latest').answer(null, { symbol: 'nvda', limit: null })
/** Everything of an answer a member or the model could be handed, as one text. */
const everything = (a) => JSON.stringify(a)

describe('news.latest and posts from X', () => {
  it('CONTROL, in a browser: the request it always made, and the post among the headlines', async () => {
    const a = await ask()
    expect(calls).toEqual(['/api/company-news/NVDA?limit=8'])
    expect(a.table.rows.map((r) => r.source)).toEqual(['@DeItaone', 'Reuters', 'SEC'])
    expect(a.present.headlines).toHaveLength(3)
    expect(everything(a)).toContain('NVIDIA SAID TO BE IN TALKS')
  })

  it('CONTROL: in the desktop app too', async () => {
    window.uctDesktop = { bridgeVersion: 1, capabilities: [] }
    const a = await ask()
    expect(calls).toEqual(['/api/company-news/NVDA?limit=8'])
    expect(a.table.rows).toHaveLength(3)
  })

  it.each([['the iPhone app', IOS], ['the Android app', ANDROID]])('inside %s: the posts are not asked for, and none is in the answer', async (_name, bridge) => {
    window.uctNative = bridge
    const a = await ask()
    expect(calls).toEqual(['/api/company-news/NVDA?limit=8&source_class=primary,wire,journalism'])
    expect(a.table.rows.map((r) => r.source)).toEqual(['Reuters', 'SEC'])
    expect(a.present.headlines.map((h) => h.title)).toEqual(['NVIDIA unveils new data-center chip', 'NVIDIA files its annual report'])
    expect(a.text).toMatch(/^Latest 2 headlines UCT has for NVDA/)
    expect(everything(a)).not.toMatch(/DeItaone|IN TALKS TO BUY|x\.com/)
  })

  it('inside the app: a server that sends the posts anyway still gets none of them into the answer', async () => {
    window.uctNative = IOS
    obeys = false
    const a = await ask()
    expect(a.table.rows.map((r) => r.source)).toEqual(['Reuters', 'SEC'])
    expect(a.text).toMatch(/^Latest 2 headlines/)
    expect(everything(a)).not.toMatch(/DeItaone|IN TALKS TO BUY|x\.com/)
  })

  it('inside the app: a stock with nothing but posts has no stored news, said plainly', async () => {
    window.uctNative = IOS
    STORE.splice(0, STORE.length, POST)
    try {
      const a = await ask()
      expect(a.text).toBe('UCT has no stored news for NVDA.')
      expect(everything(a)).not.toMatch(/DeItaone|IN TALKS TO BUY/)
    } finally {
      STORE.splice(0, STORE.length, POST, NEWS, FILING)
    }
  })
})

describe('the gateway read of the news store (it has no way to leave the posts out)', () => {
  it('CONTROL, in a browser: taken when the server serves it, as before', async () => {
    served = true
    const a = await ask()
    expect(gateway).toHaveBeenCalledWith('NVDA', null)
    expect(a.text).toBe('THE GATEWAY ANSWER')
    expect(calls).toEqual([])
  })

  it('inside the app: never taken; the route is asked instead, without the posts', async () => {
    served = true
    window.uctNative = IOS
    const a = await ask()
    expect(gateway).not.toHaveBeenCalled()
    expect(calls).toEqual(['/api/company-news/NVDA?limit=8&source_class=primary,wire,journalism'])
    expect(a.table.rows.map((r) => r.source)).toEqual(['Reuters', 'SEC'])
  })
})

describe('one list of classes', () => {
  it('the Agent and the news list name the same classes, and "social" is not one of them', () => {
    expect(NEWS_CLASSES_NO_POSTS).toBe(DOCK_CLASSES)
    expect(NEWS_CLASSES_NO_POSTS.split(',')).toEqual(['primary', 'wire', 'journalism'])
  })
})
