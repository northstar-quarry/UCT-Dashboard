// A SYMBOL the member's words set aside ("chart ZQC, ZQE and ZQF but not ZQD") is never written, whatever the model plans —
// through the REAL panel (AgentPanel + useAgent + the board writer; testing/panelHarness), a scripted model, made-up tickers ZQ*.
//   R0  the no-study repro: the model APPLIES widget.addCharts with ZQD among the symbols → ZQD is never charted (also after every
//       Apply on screen), and the member is told.
// Under the shadow census (UCT_TEST_LEDGER set) the rows run in shadow only — the census' own mode; no skip.
// Evidence: LOCAL / SIMULATED (jsdom, scripted plans, no model call).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import process from 'node:process'
import { cleanup, screen, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, bareSettings } from './testing/panelHarness'
import { _setLedgerTestMode } from './ledger/flag'
import { _resetLedger } from './ledger/ledger'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

const ZQ = ['ZQC', 'ZQD', 'ZQE', 'ZQF']
const MODES = process.env.UCT_TEST_LEDGER ? ['shadow'] : ['off', 'shadow', 'on']
const chart = (id, x) => ({ id, x, y: 0, w: 12, h: 20, type: 'chart', color: 'N', opts: { tf: 'D', settings: bareSettings() } })
const wsRef = (b) => b.context.workspace?.[0]?.ref || 'workspace'
const applyButtons = () => screen.queryAllByRole('button').filter(b => /^(?:Apply|Approve)\b/i.test(b.textContent.trim()))
const TOLD = /Left out ZQD|leave ZQD out|nothing (?:has )?changed|didn['’]?t change/i

let p
// press every Apply / Approve on screen, letting the panel settle after each
async function pressApplies() {
  for (let n = 0; n < 4; n++) {
    const b = applyButtons()[0]
    if (!b) return n
    fireEvent.click(b)
    await p.idle(); await new Promise(r => setTimeout(r, 0)); await p.idle()
  }
  return 4
}
const written = (m, sym) => JSON.stringify(m.board.state).includes(sym)

describe('a symbol the words set aside is never written — through the panel', () => {
  for (const mode of MODES) describe(`[ledger ${mode}]`, () => {
    beforeEach(() => { _resetLedger(); _setLedgerTestMode(mode); p = setupPanel({ tickers: ZQ }) })
    afterEach(() => { vi.restoreAllMocks(); cleanup(); _setLedgerTestMode(null) })

    it('R0: "chart ZQC, ZQE and ZQF but not ZQD", the model APPLIES widget.addCharts with ZQD → ZQD never charted, the member told', async () => {
      const m = p.mount([chart('w0', 0)], { 'N:w0': 'QQQ' })
      const said = 'chart ZQC, ZQE and ZQF but not ZQD'
      p.st.envelopes.push((body) => p.env('apply', [{ action: 'widget.addCharts', target: wsRef(body), args: { symbols: ZQ, timeframe: null, chart_type: null, exact: null } }]))
      const reply = await m.say(said)
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
      expect(TOLD.test(reply), p.transcript()).toBe(true)
      await pressApplies()
      expect(written(m, 'ZQD'), p.transcript()).toBe(false)
    }, 60000)
  })
})
