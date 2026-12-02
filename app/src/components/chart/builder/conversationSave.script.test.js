// ⭐ (2026-12-01) A stand-in the dock drew is stored through the one writer, as a NEW definition.
import { describe, it, expect, vi } from 'vitest'
import { storeScriptDefinition } from './conversationSave'
import { definitionFromScript } from './authoring/jsScriptAnswer'

const meta = { name: 'My trade entries and exits', pane: 'price', inputs: {}, outputs: { stop: { type: 'line', label: 'Stop', color: '#f23645' } } }
const def = () => definitionFromScript({ source: "indicator({ name: 'x', pane: 'price', outputs: { stop: { type: 'line' } }, compute() { return { stop: 1 } } })", name: 'My trade entries and exits' }, meta, { id: 'u_aaaaaaaaaaaa' })

describe('storeScriptDefinition', () => {
  it('stores a new definition (no id to replace) and returns the stored document', async () => {
    const save = vi.fn(async () => ({ ok: true, row: { def_id: 'u_bbbbbbbbbbbb', version: 1, rev: 3 } }))
    const out = await storeScriptDefinition(def(), { save })
    expect(save).toHaveBeenCalledTimes(1)
    expect(save.mock.calls[0][1]).toBeNull()          // never an existing definition's id
    expect(out.ok).toBe(true)
    expect(out.storedDoc.id).toBe('u_bbbbbbbbbbbb')
    expect(out.storedDoc.compute.rev).toBe(3)
  })
  it('a refused store is said, and nothing is returned to draw', async () => {
    const out = await storeScriptDefinition(def(), { save: async () => ({ ok: false, error: 'no' }) })
    expect(out).toMatchObject({ ok: false, stage: 'store' })
  })
  it('a document the registry refuses never reaches the store', async () => {
    const save = vi.fn()
    const out = await storeScriptDefinition({ id: 'bad' }, { save })
    expect(out).toMatchObject({ ok: false, stage: 'validate' })
    expect(save).not.toHaveBeenCalled()
  })
})
