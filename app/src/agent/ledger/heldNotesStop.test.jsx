// CRITERION F, every ledger mode (owner 12-01): a one-clause NLM-1 reading that STOPS says its held "Nothing to change" notes
// BEFORE its "stopped at" sentence — master's order. No natural one-clause message NLM-1 re-words into a no-op step followed
// by a step that stops was found, so this file drives that shape through the REAL panel with two test seams: NLM-1's rewrite
// of ONE made-up phrase ("NVDA and take that back" → "show NVDA then undo that", a whole reading) and the clause test saying
// ONE clause. It sets no ledger mode: the normal run is `off`, the shadow census `shadow` — both say the stop sentence, so the
// same assertions hold under each.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { cleanup, screen } from '@testing-library/react'
import { registerCatalog } from '../qa/capabilityRegression/testing/registry'
import { replay } from '../qa/capabilityRegression/testing/run'
import { pinClock } from '../qa/capabilityRegression/testing/clock'

const PHRASE = 'NVDA and take that back'
const seam = vi.hoisted(() => ({ one: false, rewrite: false }))
vi.mock('./accountingRun.js', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, oneClauseWords: (w) => (seam.one ? true : orig.oneClauseWords(w)) }
})
vi.mock('../nlm1/followups', async (importOriginal) => {
  const orig = await importOriginal()
  return { ...orig, nlm1Rewrite: (text, o) => (seam.rewrite && text === PHRASE ? { text: 'show NVDA then undo that', rule: 'test-seam' } : orig.nlm1Rewrite(text, o)) }
})
pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup(); seam.one = false; seam.rewrite = false })

const lines = () => [...screen.getByTestId('agent-transcript').children].map(n => n.textContent)

describe('criterion F · a stopped reading says its held notes before the stop sentence', () => {
  for (const [label, rewrite, one, say] of [
    ['typed as two clauses (no hold)', false, false, 'show NVDA then undo that'],
    ['a whole one-clause NLM-1 reading (held, then said at the stop)', true, true, PHRASE],
  ]) {
    it(`${label}: "Nothing to change — Already showing NVDA." BEFORE "Done 1 of 2 steps, then stopped at “undo that”"`, async () => {
      seam.rewrite = rewrite
      seam.one = one
      await replay({ board: 'ONE', steps: [{ say }] }, label)
      const said = lines()
      const note = said.findIndex(t => /Nothing to change — Already showing NVDA\./.test(t))
      const stopped = said.findIndex(t => /Done 1 of 2 steps, then stopped at “undo that”/.test(t))
      expect(note, 'the note is said').toBeGreaterThan(-1)
      expect(stopped, 'the stop sentence is said').toBeGreaterThan(-1)
      expect(note, 'the note comes BEFORE the stop sentence (master order)').toBeLessThan(stopped)
    }, 60000)
  }
})
