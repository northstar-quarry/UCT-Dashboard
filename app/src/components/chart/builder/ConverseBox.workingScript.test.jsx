// ⭐⭐ (review of #3762) THE EDITOR'S ASK TAB OVER A SAVED SCRIPT, in jsdom with the real box:
//   * M3: no "Continue «name» in this conversation" for a saved script (it would put the script on this formula bench,
//     and "Save changes" would write a formula over it); a formula keeps it (CONTROL);
//   * the working-script path: with the editor's script handed in (`workingScript`), a turn goes to the door WITH it,
//     so the door's script lane edits it; without it nothing extra goes (CONTROL).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react'
import { parseFormula } from '../engine/ast/parse'
import { clearUserDefinitions } from '../engine/nativeRegistry'
import { applyPatch } from './authoring'

vi.mock('./editor/PreviewPane', () => ({ default: () => null }))

import ConverseBox from './ConverseBox'

const C = 'uct.authoring.patch/1'
const PINE = '//@version=5\nindicator("Sum")\nvar float s = 0.0\ns := s + close\nplot(s, title="Sum")\n'
const RUNTIME = {
  id: 'u_00000000r001', version: 3, schemaVersion: 1,
  meta: { name: 'Bar By Bar Sum', lane: 'runtime', runtimeLanguage: 'pine' },
  placement: { target: 'pane' },
  compute: { kind: 'runtime', fn: 'runtime:u_00000000r001', rev: 1, source: PINE, outputs: { value: 0 } },
  plots: [{ key: 'value', label: 'Sum', style: 'line' }],
}
const formula = () => ({
  ...applyPatch(null, { contract: C, baseRevision: 0, ops: [{ op: 'create', name: 'x', outputs: [{ tree: parseFormula('close > open').ast }] }] }).definition,
  id: 'u_eeeeeeeeeeee', version: 1,
})
const answer = () => vi.fn(async () => ({ ok: true, disposition: 'answer', turn: 'noop', reply: 'Nothing in the script changed.', notUnderstood: [], unavailable: [] }))
const flush = async () => { await act(async () => { for (let i = 0; i < 6; i += 1) await Promise.resolve() }) }
async function say(text) {
  fireEvent.change(screen.getByLabelText(/^Describe it$|^Change it$/), { target: { value: text } })
  fireEvent.click(screen.getByTestId('converse-send'))
  await flush()
}

beforeEach(() => { clearUserDefinitions() })
afterEach(() => { cleanup(); clearUserDefinitions() })

describe('a saved script on the editor\'s Ask tab (M3)', () => {
  it('offers no "Continue in this conversation" and no "cannot edit" note', () => {
    render(<ConverseBox sym="SPY" tf="D" converse={answer()} editing={{ defId: RUNTIME.id, version: 3, prior: RUNTIME }} />)
    expect(screen.queryByTestId('converse-open-editing')).toBeNull()
    expect(screen.queryByTestId('converse-not-editable')).toBeNull()
  })
  it('CONTROL: a formula keeps its Continue button', () => {
    const prior = formula()
    render(<ConverseBox sym="SPY" tf="D" converse={answer()} editing={{ defId: prior.id, version: 1, prior }} />)
    expect(screen.getByTestId('converse-open-editing')).toBeTruthy()
  })
})

describe('the working-script path', () => {
  const script = { lane: 'pine', source: PINE, name: 'Bar By Bar Sum' }
  it('a turn goes to the door with the editor\'s script, and the box accepts a script answer', async () => {
    const converse = answer()
    render(<ConverseBox sym="SPY" tf="D" converse={converse} onOpenScript={() => {}} workingScript={script}
      editing={{ defId: RUNTIME.id, version: 3, prior: RUNTIME }} />)
    await say('make the line orange')
    expect(converse).toHaveBeenCalledTimes(1)
    const args = converse.mock.calls[0][0]
    expect(args.message).toBe('make the line orange')
    expect(args.script).toEqual(script)
    expect(args.gateCtx.showsScripts).toBe(true)
  })
  it('CONTROL: with no script handed in (or no opener), nothing extra goes', async () => {
    const converse = answer()
    render(<ConverseBox sym="SPY" tf="D" converse={converse} onOpenScript={() => {}}
      editing={{ defId: RUNTIME.id, version: 3, prior: RUNTIME }} />)
    await say('make the line orange')
    expect(converse.mock.calls[0][0].script).toBeUndefined()
    cleanup()
    const converse2 = answer()
    render(<ConverseBox sym="SPY" tf="D" converse={converse2} workingScript={script}
      editing={{ defId: RUNTIME.id, version: 3, prior: RUNTIME }} />)
    await say('make the line orange')
    expect(converse2.mock.calls[0][0].script).toBeUndefined()
  })
})
