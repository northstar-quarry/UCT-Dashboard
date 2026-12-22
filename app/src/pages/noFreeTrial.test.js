// Owner decision 2026-12-19: NO free trial anywhere, and the web and the iOS app must
// say the same thing. This rail reads every surface that sold the old 7-day trial and
// fails on any offer of one. "There is no free trial" (Terms) is allowed; an offer is not.
// Mutation proof: put "Start free trial" back on Landing's sticky CTA -> RED.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP = resolve(__dirname, '..', '..')
const SURFACES = [
  'index.html',
  'src/pages/Landing.jsx',
  'src/pages/Pricing.jsx',
  'src/pages/Subscribe.jsx',
  'src/pages/Terms.jsx',
  'src/pages/Compare.jsx',
]
const OFFERS = [
  /(?<!no )free trial/i,
  /\$0 today/i,
  /\b7-day (?:full-access )?trial\b/i,
  /\bstart (?:the |your )?trial\b/i,
  /\bafter the trial\b/i,
  /\buntil the trial ends\b/i,
]

describe('no free trial is offered on any web surface', () => {
  for (const file of SURFACES) {
    it(file, () => {
      const text = readFileSync(resolve(APP, file), 'utf8')
      for (const offer of OFFERS) expect(text, `${file} still offers a trial: ${offer}`).not.toMatch(offer)
    })
  }

  it('the rail can see an offer', () => {
    expect('Start your 7-day free trial').toMatch(OFFERS[0])
    expect('There is no free trial.').not.toMatch(OFFERS[0])
  })
})
