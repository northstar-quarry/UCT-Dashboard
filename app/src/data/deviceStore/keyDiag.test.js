// deviceStore/keyDiag: the summary a switch record carries (`dev`). Pure.
//   KS1 the asker is the last pre-Enter ask BEFORE the first answer (a later ask is not the one that answered)
//   KS2 a repeated string event is counted, not stored again; the ledger is bounded per key
//   KS3 off: nothing is noted, the summary is null
import { describe, it, expect, afterEach } from 'vitest'
import { setKeyDiag, noteKeyDiag, keyDiagSummary, keyDiagLog, KEY_DIAG_EVENTS } from './keyDiag'

afterEach(() => setKeyDiag(null))

describe('keyDiag summary', () => {
  it('KS1 the asker is the ask before the first answer; times are relative to the commit', () => {
    setKeyDiag(true)
    noteKeyDiag('K_5', 'ask', 'linked')
    noteKeyDiag('K_5', 'answer', { how: 'full', rows: 30, local: [0, 0], inv: null })
    noteKeyDiag('K_5', 'ask', 'typed')
    noteKeyDiag('K_5', 'read', { ms: 70, n: 1000 })
    noteKeyDiag('K_5', 'refused', 'join:answered')
    const s = keyDiagSummary('K_5', 1e12)
    expect(s.asker).toBe('linked')
    expect(s.readMs).toBe(70)
    expect(s.refused).toBe('join:answered')
    expect(s.had).toBe(true)
    expect(s.answerT).toBeLessThan(0)
    expect(s.log.map((e) => e.k)).toEqual(['ask', 'answer', 'ask', 'read', 'refused'])
  })

  it('KS2 a repeat is counted; the ledger keeps the newest KEY_DIAG_EVENTS', () => {
    setKeyDiag(true)
    noteKeyDiag('K_60', 'no-read', 'answered')
    noteKeyDiag('K_60', 'no-read', 'answered')
    expect(keyDiagLog('K_60')).toHaveLength(1)
    expect(keyDiagLog('K_60')[0].x).toBe(2)
    for (let i = 0; i < KEY_DIAG_EVENTS + 5; i++) noteKeyDiag('K_60', 'read', { ms: i, n: 1 })
    expect(keyDiagLog('K_60')).toHaveLength(KEY_DIAG_EVENTS)
  })

  it('KS3 off: nothing noted, no summary', () => {
    setKeyDiag(false)
    noteKeyDiag('K_1', 'ask', 'typed')
    expect(keyDiagLog('K_1')).toEqual([])
    expect(keyDiagSummary('K_1')).toBe(null)
  })
})
