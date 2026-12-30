// Posts from X inside the phone apps (lib/xPosts.js): the rule, and the four posts hooks that ask it, against a fake
// network. A browser and the desktop app are the control in every case: they ask exactly what they always asked.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { showXPosts } from './xPosts'
import { showXPosts as bridgeRule } from './nativeBridge'
import useTweetFeed from '../hooks/useTweetFeed'
import useTickerTweets from '../hooks/useTickerTweets'
import useBatchTweetCounts from '../hooks/useBatchTweetCounts'
import useTapeFeed from '../hooks/useTapeFeed'
import { isMutedRow } from '../alerts2/inboxKinds'

const IOS = { platform: 'ios', bridgeVersion: 13, capabilities: [], billingMode: 'none' }
const ANDROID = { ...IOS, platform: 'android' }
const DESKTOP = { bridgeVersion: 1, capabilities: [] }

const realFetch = globalThis.fetch
afterEach(() => {
  cleanup()
  delete window.uctNative
  delete window.uctDesktop
  globalThis.fetch = realFetch
})

/** A network that answers every read with an empty list and keeps each address it was asked for. */
function network() {
  const asked = []
  globalThis.fetch = vi.fn(async (url) => {
    asked.push(String(url))
    return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  return asked
}

const TICKERS = ['NVDA', 'AMD']
function AllFour() {
  useTweetFeed({ hours: 12, limit: 50 })
  useTweetFeed({ hours: 168, limit: 150, official: true })
  useTickerTweets('NVDA', { hours: 24 })
  useBatchTweetCounts(TICKERS)
  useTapeFeed()
  return null
}

async function askedBy(ui) {
  const asked = network()
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>{ui}</SWRConfig>)
  await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
  return [...new Set(asked)].sort()
}

const EVERY_READ = [
  '/api/tweets/feed?hours=12&limit=50',
  '/api/tweets/feed?hours=168&limit=150&official=1',
  '/api/tweets/has-tweets-batch?tickers=AMD,NVDA&hours=24',
  '/api/tweets/tape?hours=12&limit=15',
  '/api/tweets/ticker/NVDA?hours=24',
]

describe('the rule: posts from X are not shown inside the phone apps', () => {
  it('shown in a browser', () => {
    expect(showXPosts()).toBe(true)
  })

  it('not shown in the iPhone / iPad app, nor in the Android app', () => {
    window.uctNative = IOS
    expect(showXPosts()).toBe(false)
    window.uctNative = ANDROID
    expect(showXPosts()).toBe(false)
  })

  it('CONTROL: shown in the desktop app', () => {
    window.uctDesktop = DESKTOP
    expect(showXPosts()).toBe(true)
  })

  it('there is no switch: nothing the shell says about itself turns the posts on', () => {
    window.uctNative = { ...IOS, xPosts: true, showXPosts: true, capabilities: ['x-posts', 'posts'], billingMode: 'web' }
    expect(showXPosts()).toBe(false)
    expect(showXPosts.length, 'the rule takes no argument a caller could override it with').toBe(0)
  })

  it('lib/xPosts.js is the bridge rule itself, not a second copy', () => {
    expect(showXPosts).toBe(bridgeRule)
  })
})

describe('the four posts hooks ask the rule themselves', () => {
  it('CONTROL: in a browser each hook asks for its posts, as before', async () => {
    expect(await askedBy(<AllFour />)).toEqual(EVERY_READ)
  })

  it('CONTROL: in the desktop app too', async () => {
    window.uctDesktop = DESKTOP
    expect(await askedBy(<AllFour />)).toEqual(EVERY_READ)
  })

  it('inside the iPhone app not one request leaves', async () => {
    window.uctNative = IOS
    expect(await askedBy(<AllFour />)).toEqual([])
  })

  it('inside the Android app not one request leaves', async () => {
    window.uctNative = ANDROID
    expect(await askedBy(<AllFour />)).toEqual([])
  })

  it('inside the app a hook answers with no data and no error: a surface has nothing to draw', async () => {
    window.uctNative = IOS
    const seen = []
    function Probe() {
      seen.push([useTweetFeed(), useTickerTweets('NVDA'), useBatchTweetCounts(TICKERS), useTapeFeed()]
        .map((r) => [r.data, r.error]))
      return null
    }
    await askedBy(<Probe />)
    expect(seen.at(-1)).toEqual([[undefined, undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined]])
  })
})

describe('the alert lists (the bells, the pop-up, the count)', () => {
  const POST = { id: 1, type: 'news_match', title: 'Tweet: NVDA', data: { tweet_url: 'https://x.com/a/status/1' } }
  const HEADLINE = { id: 2, type: 'news_match', title: 'News: NVDA', data: {} }
  it('CONTROL, in a browser and the desktop app: an alert about a post is an alert like any other', () => {
    expect(isMutedRow([], POST)).toBe(false)
    window.uctDesktop = DESKTOP
    expect(isMutedRow([], POST)).toBe(false)
    expect(isMutedRow(['other'], POST)).toBe(true)
  })
  it.each([['iPhone and iPad', IOS], ['Android', ANDROID]])('inside the %s app: it is left out, the headline stays', (_n, bridge) => {
    window.uctNative = bridge
    expect(isMutedRow([], POST)).toBe(true)
    expect(isMutedRow([], HEADLINE)).toBe(false)
  })
})
