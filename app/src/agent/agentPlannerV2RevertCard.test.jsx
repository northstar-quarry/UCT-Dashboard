// ── P0.2 on PLANNER v2 (AUDIT 11-29, option (b)): NO SILENT REVERT on the v2 step loop too ───────────────────────────────
//
// The script IS the model (testing/stepServer.js plays the server's STEP-1 loop). A step whose op puts a chart the LAST turn
// changed back exactly as it was is never run on the model's word: v1's revert card is put up (Apply / Just the rest /
// Cancel; useAgent v2RevertCard → deixis.chartRevertCard), nothing changes before the member's pick, and the pick runs exactly
// the ops the card showed (chooseTarget's revertChoice). The exemptions are v1's: a revert-only plan whose words NAME the action,
// and an explicit, licensed "put … back". Planner v2 stays OFF in production: only these tests' scripted config says 'v2'.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { cleanup, screen, waitFor, fireEvent } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { setupPanel, TWO } from './testing/panelHarness'
import { installStepServer } from './testing/stepServer'
import { _resetAgentConfig } from './agentClient'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
registerBuiltins()

let p, srv
beforeEach(() => { _resetAgentConfig(); p = setupPanel() })
afterEach(() => { srv?.uninstall?.(); vi.restoreAllMocks(); cleanup() })

const settled = async () => { await waitFor(() => { if (screen.queryByTestId('agent-typing') || srv.stream) throw new Error('busy') }, { timeout: 15000 }) }
const tfOf = (board, id) => board.state.widgets.find(w => w.id === id)?.opts?.tf || 'D'
const symOf = (board, id) => board.host.charts.read(id).symbol
const ref = (i) => (c) => c.body.context.charts[i].ref
const tf = (i, timeframe) => (c) => ({ action: 'chart.setTimeframe', target: ref(i)(c), args: { timeframe }, mode: 'apply' })
const sym = (i, symbol) => (c) => ({ action: 'chart.setSymbol', target: ref(i)(c), args: { symbol }, mode: 'apply' })
const choiceLabels = () => [...document.querySelectorAll('button')].map(b => b.textContent.trim()).filter(t => /^(Apply|Cancel|Just )/.test(t))
const revertCardUp = () => /back the way it was before my last change/.test(screen.getByTestId('agent-transcript').textContent)
const pick = async (name) => { fireEvent.click(screen.getAllByRole('button', { name }).at(-1)); await settled() }

describe('P0.2 on planner v2: a model-planned revert is the revert card, never silent', () => {
  it('a revert-only plan ("that\'s wrong" → the timeframe back): the card (Apply / Cancel), NOTHING changed; Apply runs exactly it', async () => {
    srv = installStepServer(p, [tf(0, 'W'), { reply: 'Weekly.' }, tf(0, 'D'), { reply: '' }])
    const { say, board } = p.mount(...TWO())
    await say('retune the left panel to weekly')
    await settled()
    expect(tfOf(board, 'cl')).toBe('W')
    await say("that's wrong")
    await settled()
    expect(revertCardUp()).toBe(true)
    expect(choiceLabels()).toEqual(['Apply', 'Cancel'])
    expect(tfOf(board, 'cl')).toBe('W')                       // nothing changed before the pick
    expect(srv.results.at(-1).status).not.toBe('done')         // the step reports UCT asked first
    await pick('Apply')
    expect(tfOf(board, 'cl')).toBe('D')
  }, 30000)

  it('a revert that RIDES with another change: Apply / Just the rest / Cancel; "Just …" runs only the rest', async () => {
    srv = installStepServer(p, [tf(0, 'W'), { reply: 'Weekly.' }, { group: [tf(0, 'D'), tf(1, 'M')] }, { reply: '' }])
    const { say, board } = p.mount(...TWO())
    await say('retune the left panel to weekly')
    await settled()
    await say('hmm, sort the panels out for me')
    await settled()
    expect(revertCardUp()).toBe(true)
    const labels = choiceLabels()
    expect(labels[0]).toBe('Apply')
    expect(labels.some(l => /^Just /.test(l))).toBe(true)
    expect(labels.at(-1)).toBe('Cancel')
    expect([tfOf(board, 'cl'), tfOf(board, 'cr')]).toEqual(['W', 'D'])   // nothing ran
    await pick(labels.find(l => /^Just /.test(l)))
    expect([tfOf(board, 'cl'), tfOf(board, 'cr')]).toEqual(['W', 'M'])   // only the rest
  }, 30000)

  it('Cancel on the card changes nothing', async () => {
    srv = installStepServer(p, [sym(0, 'TSLA'), { reply: 'TSLA.' }, sym(0, 'NVDA'), { reply: '' }])
    const { say, board } = p.mount(...TWO())
    await say('put TSLA on the left panel')
    await settled()
    expect(symOf(board, 'cl')).toBe('TSLA')
    await say('no, fix that')
    await settled()
    expect(revertCardUp()).toBe(true)
    await pick('Cancel')
    expect(symOf(board, 'cl')).toBe('TSLA')
  }, 30000)

  // the X/R correction families (vague corrections whose plan reverts the last change): v2 shows ZERO silent reverts
  for (const words of ["that's wrong", 'fix that', 'try again', 'no, not like that', 'hmm, that is not what I wanted']) {
    it(`X/R family on v2: "${words}" with a reverting plan → the card, the board unchanged`, async () => {
      srv = installStepServer(p, [sym(0, 'META'), { reply: 'META.' }, sym(0, 'NVDA'), { reply: '' }])
      const { say, board } = p.mount(...TWO())
      await say('show META on the left panel')
      await settled()
      expect(symOf(board, 'cl')).toBe('META')
      await say(words)
      await settled()
      expect(revertCardUp(), 'the revert card').toBe(true)
      expect(symOf(board, 'cl'), 'no silent revert').toBe('META')
    }, 30000)
  }

  it('the exemptions are v1\'s: an explicit, licensed "put NVDA back" runs at once (no card)', async () => {
    srv = installStepServer(p, [sym(0, 'META'), { reply: 'META.' }, sym(0, 'NVDA'), { reply: '' }])
    const { say, board } = p.mount(...TWO())
    await say('show META on the left panel')
    await settled()
    await say('put NVDA back on the left panel')
    await settled()
    expect(revertCardUp()).toBe(false)
    expect(symOf(board, 'cl')).toBe('NVDA')
  }, 30000)

  it('a step that reverts nothing runs as before (no card)', async () => {
    srv = installStepServer(p, [tf(0, 'W'), { reply: 'Weekly.' }, tf(1, 'M'), { reply: '' }])
    const { say, board } = p.mount(...TWO())
    await say('retune the left panel to weekly')
    await settled()
    await say('and the right one monthly')
    await settled()
    expect(revertCardUp()).toBe(false)
    expect([tfOf(board, 'cl'), tfOf(board, 'cr')]).toEqual(['W', 'M'])
  }, 30000)
})
