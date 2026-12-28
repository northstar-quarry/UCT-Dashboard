// Which Quick Answers are offered for what a member types (answerMatch.js): pure, in the browser.
import { describe, expect, it } from 'vitest'
import { suggestFaqs, termsOf } from './answerMatch'

const FAQS = [
  { id: 'chart-blank', q: 'My chart is blank or not loading', keywords: 'chart empty white frozen stuck candles' },
  { id: 'alerts', q: 'How do I set a price alert?', keywords: 'alert notify notification price' },
  { id: 'billing', q: 'How do I change my card or cancel?', keywords: 'billing payment subscription invoice refund' },
  { id: 'watchlist', q: 'Where are my watchlists?', keywords: 'watchlist list symbols flagged' },
]
const ids = (list) => list.map((f) => f.id)

describe('termsOf: the words that carry meaning', () => {
  it('drops the small words, and reads "charts" as "chart" and "loading" as "load"', () => {
    expect(termsOf('The charts are not loading')).toEqual(['chart', 'load'])
  })

  it('reads through punctuation and apostrophes, and keeps each word once, in order', () => {
    expect(termsOf('I can’t see my alerts, ALERTS!')).toEqual(['see', 'alert'])
    expect(termsOf("can't   see\nalerts")).toEqual(['see', 'alert'])
  })

  it('"settings" and "setting" are one word: the plural comes off first, then the -ing', () => {
    expect(termsOf('settings')).toEqual(termsOf('setting'))
    expect(termsOf('listings')).toEqual(termsOf('list'))
  })

  it('leaves a word ending in "ss" whole, and a short "-ing" word too', () => {
    expect(termsOf('class access bring')).toEqual(['class', 'access', 'bring'])
  })

  it('looks at no more than 24 words of a long report', () => {
    const long = Array.from({ length: 40 }, (_, i) => `word${String.fromCharCode(97 + (i % 26))}${i}x`).join(' ')
    expect(termsOf(long)).toHaveLength(24)
  })

  it('nothing typed, or nothing but small words, is no words', () => {
    expect(termsOf('')).toEqual([])
    expect(termsOf(null)).toEqual([])
    expect(termsOf('it is not my on at')).toEqual([])
  })
})

describe('suggestFaqs', () => {
  it('offers the answer that holds two of the typed words', () => {
    expect(ids(suggestFaqs('My chart is not loading', FAQS))).toEqual(['chart-blank'])
  })

  it('one word typed needs only that word', () => {
    expect(ids(suggestFaqs('billing', FAQS))).toEqual(['billing'])
  })

  it('two words typed, one in each of two answers: neither is offered', () => {
    expect(suggestFaqs('chart refund', FAQS)).toEqual([])
  })

  it('a sentence about nothing in the list offers nothing', () => {
    expect(suggestFaqs('The weather today looks wonderful outside', FAQS)).toEqual([])
  })

  it('the answer holding more of the words comes first; then the one holding them in its question; then the list order', () => {
    const faqs = [
      { id: 'kw-two', q: 'Something else entirely', keywords: 'price alert' },
      { id: 'q-two', q: 'Price alert basics', keywords: '' },
      { id: 'three', q: 'Price alert email', keywords: 'phone' },
      { id: 'q-two-later', q: 'Alert on a price', keywords: '' },
    ]
    expect(ids(suggestFaqs('price alert email', faqs, 10))).toEqual(['three', 'q-two', 'q-two-later', 'kw-two'])
  })

  it('gives no more than the limit, three unless told otherwise', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ id: `a${i}`, q: 'Price alert', keywords: '' }))
    expect(suggestFaqs('price alert', many)).toHaveLength(3)
    expect(suggestFaqs('price alert', many, 1)).toHaveLength(1)
    expect(suggestFaqs('price alert', many, 0)).toEqual([])
  })

  it('a report matches whole words only; a search box also matches the start of a word', () => {
    expect(suggestFaqs('watch', FAQS)).toEqual([])
    expect(ids(suggestFaqs('watch', FAQS, 8, { prefix: true }))).toEqual(['watchlist'])
  })

  it('a search box keeps its answers while a longer form of the word is being typed', () => {
    // "loading" is kept as "load": every step on the way to typing it must still find the answer
    for (const typed of ['loa', 'load', 'loadi', 'loadin', 'loading']) {
      expect(ids(suggestFaqs(typed, FAQS, 8, { prefix: true }))).toEqual(['chart-blank'])
    }
    expect(suggestFaqs('loadi', FAQS)).toEqual([])         // a report matches whole words only
  })

  it('⛔ a report needs words that say something: two ordinary ones ("screen", "phone") offer nothing', () => {
    const LIST = [
      ...FAQS,
      { id: 'clip', q: 'How do I save pages from the web or my phone into the Notebook?', keywords: 'clip page phone share notebook' },
      { id: 'page-down', q: 'A whole page (Journal / Charts) will not load', keywords: 'page blank journal load white' },
      { id: 'joystick', q: 'What is the joystick control on my phone screen?', keywords: 'joystick phone screen' },
    ]
    // the final walk 2026-12-28: a report about a filter sheet was offered an answer about something else
    expect(suggestFaqs('The Filters sheet covers half the screen on my phone', LIST)).toEqual([])
    expect(suggestFaqs('The page looks wrong on my phone', LIST)).toEqual([])
    // one word that says something and one ordinary one is still not enough...
    expect(suggestFaqs('The joystick page', LIST)).toEqual([])
    // ...two that say something are, and one of those with two ordinary ones is too
    expect(ids(suggestFaqs('The page is blank when I open the journal on my phone', LIST))).toEqual(['page-down'])
    expect(ids(suggestFaqs('the joystick on my phone screen', LIST))).toEqual(['joystick'])
    // a single ordinary word typed offers nothing; a single word that says something still does
    expect(suggestFaqs('phone', LIST)).toEqual([])
    expect(ids(suggestFaqs('joystick', LIST))).toEqual(['joystick'])
  })

  it('a search box is not held to that: the member chose the words', () => {
    const LIST = [{ id: 'clip', q: 'How do I save pages from the web or my phone into the Notebook?', keywords: 'clip page phone share notebook' }]
    expect(ids(suggestFaqs('phone page', LIST, 8, { prefix: true }))).toEqual(['clip'])
    expect(ids(suggestFaqs('phone', LIST, 8, { prefix: true }))).toEqual(['clip'])
    expect(suggestFaqs('phone page', LIST)).toEqual([])
    expect(ids(suggestFaqs('phone page', LIST, 3, { strict: false }))).toEqual(['clip'])       // and it can be asked for
  })

  it('a list that is not a list, an answer with no id, and nothing typed all give nothing', () => {
    expect(suggestFaqs('price alert', null)).toEqual([])
    expect(suggestFaqs('', FAQS)).toEqual([])
    expect(suggestFaqs('price alert', [null, { q: 'Price alert', keywords: '' }])).toEqual([])
  })
})
