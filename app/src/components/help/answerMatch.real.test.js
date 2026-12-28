// "This might answer it" against the REAL Quick Answers (pages/Support.jsx FAQS): what a member's report is
// offered, and what it is not. answerMatch.test.js holds the rule on a small made-up list; this file holds it on
// the list members read, so an answer reworded later cannot bring the unrelated offers back without a red test.
import { describe, expect, it } from 'vitest'
import { FAQS, visibleFaqs } from '../../pages/Support'
import { suggestFaqs } from './answerMatch'

const offered = (typed) => suggestFaqs(typed, visibleFaqs(FAQS), 3).map((f) => f.q)

describe('a report is offered an answer only when the answer is about it', () => {
  it.each([
    // the final walk 2026-12-28: two ordinary words used to be enough
    'The Filters sheet covers half the screen on my phone',
    'The filter list jumps back to the top every time I tick a box.',
    'The Columns button does nothing the first time I click it. The recording shows it.',
    'The numbers on the breadth page look wrong today',
    'Let me save a set of filters as a preset on the Screener.',
  ])('nothing for: %s', (typed) => {
    expect(offered(typed)).toEqual([])
  })

  it('a blank page on a phone is offered the page answer and not the Notebook clipper', () => {
    const got = offered('The page is blank when I open the journal on my phone')
    expect(got.length).toBeGreaterThan(0)
    expect(got[0]).toMatch(/whole page/i)
    expect(got.join(' ')).not.toMatch(/save pages from the web/i)
  })

  it.each([
    ['The alert sound plays twice on my phone when a price alert fires.', /price alerts/i],
    ['I cannot log in, the password reset email never arrives', /password/i],
    ['How do I cancel my subscription?', /cancel/i],
    ['How do I connect my broker account', /brokerage/i],
    ['Where do I find my notes in the notebook', /notes|notebook/i],
  ])('still offered: %s', (typed, about) => {
    expect(offered(typed)[0]).toMatch(about)
  })
})
