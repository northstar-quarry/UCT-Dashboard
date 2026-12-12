// SHORTCUT TARGETS · OVER-FIRE MEASUREMENT (AUDIT-1 3 / AUDIT-2 3, 12-09): the whole public capability-regression corpus
// (every final-state phrasing, all four slices) through the real panel with the shortcut-target flag ON. Every
// `shortcut:yield` a phrasing meets is recorded by test name — how many legitimate shortcuts now hand the turn to the planner,
// and which. A measurement, not a CI pin: it runs only with SHORTCUT_OVERFIRE=1 (path for the record: SHORTCUT_OVERFIRE_OUT).
// The flag is the server's (agentClient.serverShortcutTargets); here it is forced on for every case; nothing else changes.
import { describe, it, vi, afterEach, afterAll, expect } from 'vitest'
import fs from 'node:fs'
import { cleanup } from '@testing-library/react'
import { registerCatalog } from './testing/registry'
import { finalStateSuite, SLICES } from './testing/finalState'
import { pinClock } from './testing/clock'

const ON = (globalThis.process?.env?.SHORTCUT_OVERFIRE || '').trim() === '1'
pinClock()
vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
vi.mock('../../agentClient', async (importOriginal) => ({ ...(await importOriginal()), serverShortcutTargets: () => true }))
vi.mock('../../trace', async (importOriginal) => {
  const m = await importOriginal()
  return { ...m, mark: (phase, detail = null) => { if (phase === 'shortcut:yield') (globalThis.__SCT_OVERFIRE ||= []).push([expect.getState().currentTestName, String(detail)]); return m.mark(phase, detail) } }
})
await registerCatalog()
afterEach(() => { vi.restoreAllMocks(); cleanup() })
afterAll(() => {
  const out = globalThis.process?.env?.SHORTCUT_OVERFIRE_OUT
  if (ON && out) fs.writeFileSync(out, JSON.stringify(globalThis.__SCT_OVERFIRE || [], null, 1))
})
if (ON) { for (let k = 0; k < SLICES; k++) finalStateSuite(k) } else describe.skip('shortcut-target over-fire', () => { it('runs with SHORTCUT_OVERFIRE=1', () => {}) })
