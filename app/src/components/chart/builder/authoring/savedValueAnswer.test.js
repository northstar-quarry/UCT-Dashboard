// app/src/components/chart/builder/authoring/savedValueAnswer.test.js
//
// ⭐ 2026-11-30 (live check) — "what does my saved indicator ATR Extension say on NVDA", typed into Create Indicator,
// is answered with the H15 capability's own answer (`agent/capabilities/definitionValue.answerValue`), never refused
// and never computed a second way.
//
// CLAIMED:
//   * only the dock tells the door it accepts the hand-off (`answersSavedValues: true` → `saved_value` in `accepts`);
//   * the door's `saved_value` is read as the member's two words, and anything malformed is no hand-off;
//   * a hand-off is answered with the capability's text, line for line, and NOT with the door's placeholder reply;
//     nothing about the working indicator changes;
//   * WITHOUT an injected answer it is the capability itself that answers (its refusal by name, read from the member's
//     own list): one answer path for the Compass and the dock;
//   * an answer that cannot be produced at all is said, never a blank.
// The server's half is `tests/test_door_saved_indicator_value.py`. Mutation-proved: ci/mutants/labels-columns-ask.json.
import { describe, it, expect, afterEach } from 'vitest'
import { newAuthoringState } from './index'
import { modelTurn, SAVED_VALUE_UNREAD } from './authoringSession'
import { converseBody, savedValueOf, ACCEPTS_SAVED_VALUE } from './converseClient'
import { setDefinitionValueDeps, REFUSALS } from '../../../../agent/capabilities/definitionValue'
import HOOK_SRC from '../studio/useIndicatorConversation.js?raw'

const PLACEHOLDER = 'Reading your saved indicator “ATR Extension” on NVDA.'
const handOff = (extra = {}) => async () => ({
  ok: true, disposition: 'answer', reply: PLACEHOLDER, turn: 'saved_value',
  envelope: { contract: 'uct.authoring.patch/1', baseRevision: 0, ops: [], disposition: 'answer', reply: PLACEHOLDER },
  savedValue: { indicator: 'ATR Extension', ticker: 'NVDA' }, notUnderstood: [], unavailable: [], ...extra,
})

afterEach(() => { setDefinitionValueDeps(null) })

describe('who asks for the hand-off', () => {
  it('only a window that says it answers one', () => {
    const state = newAuthoringState()
    expect(converseBody({ message: 'x', state, gateCtx: { answersSavedValues: true } }).accepts).toContain(ACCEPTS_SAVED_VALUE)
    expect(converseBody({ message: 'x', state, gateCtx: { showsScripts: true } }).accepts).not.toContain(ACCEPTS_SAVED_VALUE)
    expect(converseBody({ message: 'x', state }).accepts).not.toContain(ACCEPTS_SAVED_VALUE)
    expect(converseBody({ message: 'x', state, gateCtx: { answersSavedValues: 'yes' } }).accepts).not.toContain(ACCEPTS_SAVED_VALUE)
    // the dock is that window
    expect(HOOK_SRC).toMatch(/answersSavedValues: true/)
  })

  it('the hand-off as the server sent it, and nothing malformed', () => {
    expect(savedValueOf({ saved_value: { indicator: ' ATR Extension ', ticker: 'NVDA' } })).toEqual({ savedValue: { indicator: 'ATR Extension', ticker: 'NVDA' } })
    for (const bad of [null, {}, { saved_value: 'x' }, { saved_value: { indicator: 'A' } }, { saved_value: { indicator: '', ticker: 'NVDA' } },
      { saved_value: { indicator: 'x'.repeat(81), ticker: 'NVDA' } }, { saved_value: { indicator: 'A', ticker: 'ABCDEFGHIJKLM' } }]) {
      expect(savedValueOf(bad)).toEqual({})
    }
  })
})

describe('the answer', () => {
  it('is the capability\'s, line for line, never the door\'s placeholder; nothing changes', async () => {
    const st = newAuthoringState()
    const asked = []
    const out = await modelTurn(st, () => st, 'what does my saved indicator ATR Extension say on NVDA', {
      converse: handOff(),
      answerSavedValue: async (args) => { asked.push(args); return { text: 'Your “ATR Extension” on NVDA, on the newest closed daily bar:\n• ATR Extension: 2.31 (on the 2026-11-27 close).' } },
    })
    expect(asked).toEqual([{ indicator: 'ATR Extension', ticker: 'NVDA' }])
    expect(out).toMatchObject({ ok: true, state: null, changed: false })
    expect(out.entries[0].lines).toEqual(['Your “ATR Extension” on NVDA, on the newest closed daily bar:', '• ATR Extension: 2.31 (on the 2026-11-27 close).'])
    expect(out.entries[0].lines.join('\n')).not.toContain(PLACEHOLDER)
    expect(out.entries[0]).toMatchObject({ role: 'uct', kind: 'answer', savedValue: true })
  })

  it('a refusal string from it is said as it is', async () => {
    const st = newAuthoringState()
    const out = await modelTurn(st, () => st, 'q', { converse: handOff(), answerSavedValue: async () => REFUSALS.notFound('ATR Extension') })
    expect(out.entries[0].lines).toEqual([REFUSALS.notFound('ATR Extension')])
  })

  it('WITHOUT an injected answer, the H15 capability itself answers (its own refusal, from the member\'s own list)', async () => {
    const read = []
    setDefinitionValueDeps({
      readRows: async () => { read.push('rows'); return { ok: true, rows: [] } },
      readCatalog: async () => { read.push('catalog'); return { ok: true, columns: [] } },
      readColumns: async () => { throw new Error('nothing is computed for an indicator the member does not have') },
    })
    const st = newAuthoringState()
    const out = await modelTurn(st, () => st, 'q', { converse: handOff() })
    expect(out.entries[0].lines).toEqual([REFUSALS.notFound('ATR Extension')])
    expect(read).toContain('rows')
  })

  it('an answer that cannot be produced at all is said, never a blank', async () => {
    const st = newAuthoringState()
    const out = await modelTurn(st, () => st, 'q', { converse: handOff(), answerSavedValue: async () => { throw new Error('x') } })
    expect(out.entries[0].lines).toEqual([SAVED_VALUE_UNREAD])
  })

  it('CONTROL: an answer with no hand-off is the assistant\'s reply, as before', async () => {
    const st = newAuthoringState()
    const out = await modelTurn(st, () => st, 'q', { converse: handOff({ savedValue: undefined }), answerSavedValue: async () => 'never' })
    expect(out.entries[0].lines[0]).toBe(PLACEHOLDER)
  })
})
