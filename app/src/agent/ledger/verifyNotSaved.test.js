// M1 PR4 · V5 (AUDIT 11-29, the shadow diagnosis cause F): a step that is on screen but NOT saved (applied-unsaved) lands no
// commitPlan read-back by design. It reads "On screen, NOT saved" from saved:'no' — never a mismatch, never "verified".
import { it, expect } from 'vitest'
import { verifyRow, templateOf, isMismatch } from './verify'

const row = (step) => ({ id: 'r-ns', mode: 'shadow', steps: [step] })

it('applied-unsaved with nothing landed: saved no, not checked, not a mismatch → verify.notSaved', () => {
  const vs = verifyRow(row({ id: 's1', saved: false, outcome: { outcome: 'done', cause: 'applied', kinds: ['applied-unsaved'] } }), {}, [])
  expect(vs).toEqual([{ step: 's1', checked: false, inPlace: true, onTarget: true, saved: 'no' }])
  expect(templateOf(vs[0])).toBe('verify.notSaved')
  expect(isMismatch(vs[0])).toBe(false)
})

it('CONTROL: a SAVED applied step with nothing landed is still a mismatch (nothing on the board to re-read)', () => {
  const vs = verifyRow(row({ id: 's1', outcome: { outcome: 'done', cause: 'applied', kinds: ['applied'] } }), {}, [])
  expect(vs[0]).toMatchObject({ checked: true, inPlace: false, noLanding: true, saved: 'yes' })
  expect(isMismatch(vs[0])).toBe(true)
})
