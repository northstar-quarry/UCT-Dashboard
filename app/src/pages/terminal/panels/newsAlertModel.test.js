import { describe, it, expect } from 'vitest'
import {
  WORD_MAX, formRule, fullText, howTold, newsAlertRemoveUrl, newsAlertsRead, quickRule, ruleKey, ruleOf, ruleSource, ruleWords, writeFailure,
} from './newsAlertModel'

const LIMITS = { rules: 25, tickers: 10, keywords: 10, per_hour: 12 }
const body = (predicates, extra = {}) => ({ predicates, limits: LIMITS, cooldown: { checking: true }, ...extra })

describe('news alerts, the pure half', () => {
  it('a rule is its content, however it was written', () => {
    expect(ruleOf({ tickers: ['$zzqb', 'ZZQA', 'zz.b'], keywords: [' Price  Target '], mode: 'ANY' }))
      .toEqual({ tickers: ['ZZ-B', 'ZZQA', 'ZZQB'], keywords: ['price target'], mode: 'any', watchlists: false, tweets: true })
    expect(ruleKey({ tickers: ['ZZQB', 'ZZQA'] })).toBe(ruleKey({ tickers: ['zzqa', 'zzqb'], keywords: [], mode: 'any' }))
    expect(ruleKey({ tickers: ['ZZQA'] })).not.toBe(ruleKey({ tickers: ['ZZQA'], watchlists: true }))
    expect(ruleKey({ tickers: ['ZZQA'] })).not.toBe(ruleKey({ tickers: ['ZZQA'], tweets: false }))
  })

  it('says each alert in words', () => {
    expect(ruleWords({ tickers: ['ZZQA'] })).toBe('names ZZQA')
    expect(ruleWords({ tickers: ['ZZQA', 'ZZQB'], keywords: ['guidance'], mode: 'all' })).toBe('names ZZQA or ZZQB and says "guidance"')
    expect(ruleWords({ tickers: ['ZZQA'], keywords: ['guidance'] })).toBe('names ZZQA, or says "guidance"')
    expect(ruleWords({ watchlists: true })).toBe('names a stock on my watchlists')
  })

  it('speaks of posts on X only where the server watches them, the screen may show them and the alert wants them', () => {
    expect(ruleSource({ tickers: ['ZZQA'] }, true)).toBe('headline or post on X')
    expect(ruleSource({ tickers: ['ZZQA'], tweets: false }, true)).toBe('headline')
    expect(ruleSource({ tickers: ['ZZQA'] }, false)).toBe('headline')
    expect(newsAlertsRead(body([])).posts).toBe(false)
    const v = newsAlertsRead(body([], { limits: { ...LIMITS, tweets: true } }))
    expect(v.posts).toBe(true)
    expect(howTold(v, true)).toMatch(/the UCT phone app does not show them/)
    expect(howTold(v)).not.toMatch(/X/)
    expect(formRule({ stocks: 'ZZQA', tweets: false }).rule.tweets).toBe(false)
  })

  it('offers the alert for what is on screen, and none for a filter an alert cannot hold', () => {
    expect(quickRule({ sym: 'ZZQA' })).toEqual(ruleOf({ tickers: ['ZZQA'] }))
    expect(quickRule({ sym: 'ZZQA', query: 'Guidance' })).toEqual(ruleOf({ tickers: ['ZZQA'], keywords: ['guidance'], mode: 'all' }))
    expect(quickRule({ query: 'rate cut' })).toEqual(ruleOf({ keywords: ['rate cut'] }))
    expect(quickRule({})).toEqual(ruleOf({ watchlists: true }))
    expect(quickRule({ query: 'ai' })).toBeNull()
    expect(quickRule({ sym: 'ZZQA', query: 'x'.repeat(WORD_MAX + 1) })).toBeNull()
  })

  it('reads the form, and says what is wrong before anything is sent', () => {
    const limits = { tickers: 2, keywords: 2 }
    expect(formRule({ stocks: 'zzqa, $ZZQB', words: 'rate cut, halted' }, limits).rule)
      .toEqual({ tickers: ['ZZQA', 'ZZQB'], keywords: ['halted', 'rate cut'], mode: 'any', watchlists: false, tweets: true })
    expect(formRule({ stocks: 'ZZQA', words: 'halted', both: true }).rule.mode).toBe('all')
    expect(formRule({ watchlists: true, words: 'halted', both: true }).rule).toMatchObject({ mode: 'all', watchlists: true })
    expect(formRule({}).problem).toBe('Give at least one stock or one word.')
    expect(formRule({ stocks: 'big-company-name' }).problem).toMatch(/is not a ticker/)
    expect(formRule({ words: 'ai' }).problem).toMatch(/3 to 60 characters/)
    expect(formRule({ stocks: 'A B C' }, limits).problem).toMatch(/at most 2 stocks/)
    expect(formRule({ words: 'one, two, three' }, limits).problem).toMatch(/at most 2 words/)
    expect(formRule({ stocks: 'ZZQA', both: true }).problem).toMatch(/give a stock and a word/)
  })

  it('reads the list, its limits and the pause; another answer is a failure, never "no alerts"', () => {
    const v = newsAlertsRead(body([{ id: 'p1', params: { tickers: ['ZZQA'], keywords: [], mode: 'any' } }, null, {}]))
    expect(v.alerts).toEqual([{ id: 'p1', rule: ruleOf({ tickers: ['ZZQA'] }) }])
    expect(howTold(v)).toMatch(/At most 12 are sent in an hour/)
    expect(howTold(newsAlertsRead(body([], { limits: { ...LIMITS, per_hour: null } })))).not.toMatch(/in an hour/)
    expect(howTold(newsAlertsRead(body([], { cooldown: { checking: false } })))).toMatch(/paused/)
    expect(newsAlertsRead({ detail: 'x' }).state).toBe('failed')
    expect(fullText(v)).toBe('')
    expect(fullText(newsAlertsRead(body([{ id: 'p1' }], { limits: { rules: 1 } })))).toMatch(/You have 1 news alerts, the most allowed/)
  })

  it('a write that did not land is said plainly', () => {
    expect(writeFailure({ status: 401 }, 'saved')).toMatch(/signed out/)
    expect(writeFailure({ status: 404 }, 'removed')).toBe('That alert was already gone.')
    expect(writeFailure({ status: 404 }, 'saved')).toMatch(/switched off/)
    expect(writeFailure({ status: 500 }, 'removed')).toMatch(/could not be removed/)
    expect(writeFailure(new Error('x'), 'saved')).toMatch(/cannot say/)
    expect(newsAlertRemoveUrl('a/b')).toBe('/api/alerts/taxonomy/news-match/a%2Fb')
  })
})
