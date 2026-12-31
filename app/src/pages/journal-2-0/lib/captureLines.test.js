// Every line a capture can be answered with is told apart: it worked, or nothing was saved.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CAPTURE_TARGETS } from './captureTargets'
import { captureWorked } from './captureLines'
import { sendCaptureToJournal } from './sendToJournal'
import { STILL_SYNCING_MESSAGE } from './offline/noteHasUnsentWork'

let ok
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => ({ note: { id: 'n2', title: 'AMD' } }) })))
  vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn(async () => { if (!ok) throw new Error('blocked') }) } })
})
afterEach(() => vi.unstubAllGlobals())
const send = (target) => sendCaptureToJournal('chart', { symbol: 'AMD', tf: 'D' }, { label: 'AMD', target })

describe.each(Object.keys(CAPTURE_TARGETS))('sent to %s', (target) => {
  it.each([true, false])('it worked: %s', async (works) => {
    ok = works
    for (const last of [null, { id: 'n1', ts: Date.now(), title: 'Tuesday' }]) {      // with a note that was open lately, and without
      localStorage.setItem('uct.jw.lastNote', JSON.stringify(last))
      const line = await send(target)
      expect(line).toBeTruthy()
      expect(captureWorked(line), line).toBe(works)
    }
  })
})

it('a note whose words are still on their way takes nothing: that is not "saved"', () => {
  expect(captureWorked(STILL_SYNCING_MESSAGE)).toBe(false)
})
