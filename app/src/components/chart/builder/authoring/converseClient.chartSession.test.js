// (2026-12-24) The chart's session view on the wire: the door's self-check reads the bars this view draws
// (api/services/door_chart_view.py). Absent = an older client = the chart default on the server.
// Every surface that sends a turn reads the view with the one helper (`chartSession.sessionOfSettings`): the studio,
// the builder sheet's own box (ConverseBox.chartSession.test.jsx) and the Agent's draft turns (below).
import { describe, it, expect, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { converseBody } from './converseClient'
import { newAuthoringState } from './authoringState'
import { sessionOfSettings } from './chartSession'
import { _simulateReload, STORAGE_KEY } from './conversationSessions'
import { openDraft, draftTurn } from '../agentAuthoring'
import { authoringCtx } from '../../../../agent/capabilities/indicatorAuthoring'

const body = (gateCtx) => converseBody({ message: 'RSI 14', state: newAuthoringState(), gateCtx })

describe('chart.session', () => {
  it('rides beside sym and tf for each view', () => {
    expect(body({ symbol: 'AAPL', tf: '60', session: 'extended' }).chart).toEqual({ sym: 'AAPL', tf: '60', session: 'extended' })
    expect(body({ symbol: 'AAPL', tf: '5', session: 'regular' }).chart).toEqual({ sym: 'AAPL', tf: '5', session: 'regular' })
  })

  it('is left out when the window does not know it, or sent something else (control)', () => {
    expect(body({ symbol: 'AAPL', tf: '60' }).chart).toEqual({ sym: 'AAPL', tf: '60' })
    expect(body({ symbol: 'AAPL', tf: '60', session: 'eth' }).chart).toEqual({ sym: 'AAPL', tf: '60' })
    expect(body({ symbol: 'AAPL', tf: '60', session: null }).chart).toEqual({ sym: 'AAPL', tf: '60' })
  })

  it('is the chart view of the settings a surface holds (extended unless turned off)', () => {
    expect(sessionOfSettings({ extendedHoursShading: true })).toBe('extended')
    expect(sessionOfSettings({ extendedHoursShading: false })).toBe('regular')
    expect(sessionOfSettings({})).toBe('extended')            // the chart default
    expect(sessionOfSettings(null)).toBe(null)                 // no settings: nothing said, the server's default
  })

  it('has one source: each surface imports the helper and none restates the rule', () => {
    for (const rel of ['components/chart/builder/studio/IndicatorStudio.jsx', 'components/chart/builder/ConverseBox.jsx',
      'agent/capabilities/indicatorAuthoring.js']) {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf8')
      expect(src, rel).toMatch(/import \{ sessionOfSettings \} from '[^']*\/chartSession'/)
      expect(src, rel).toMatch(/sessionOfSettings\(/)
      expect(src, rel).not.toMatch(/extendedHoursShading/)
    }
  })
})

// ── the Agent's draft turn: the target chart's view, from the settings its snapshot reports ──
const PATCH = 'uct.authoring.patch/1'
function spyConverse() {
  const calls = []
  const converse = async ({ state, gateCtx }) => {
    calls.push(gateCtx)
    return { ok: true, disposition: 'change', turn: 'patch', reply: '',
      envelope: { contract: PATCH, baseRevision: state.revision, assumptions: [], disposition: 'change',
        ops: [{ op: 'create', name: 'RSI 14', placement: 'pane', outputs: [{ key: 'rsi', label: 'RSI 14',
          tree: { type: 'call', name: 'rsi', args: [{ type: 'series', name: 'close' }, { type: 'num', value: 14 }] } }] }] } }
  }
  return { calls, converse }
}
const hostWith = (cs) => ({ charts: { list: () => [{ ref: 'c1', symbol: 'AAPL', tf: '60', ...(cs === undefined ? {} : { cs }) }] } })

describe('the Agent\'s draft turn tells the door the chart\'s view', () => {
  beforeEach(() => {
    _simulateReload()
    try { sessionStorage.removeItem(STORAGE_KEY) } catch { /* */ }
  })

  async function sentFor(cs) {
    const { calls, converse } = spyConverse()
    const ctx = { ...authoringCtx(hostWith(cs), 'c1'), canAuthor: true, definitionRows: [], converse }
    const ref = openDraft({ create: true }, ctx).draftRef
    await draftTurn(ref, 'Build me a momentum line from the closes', { expectedRevision: 0 }, ctx)
    expect(calls.length).toBe(1)
    return converseBody({ message: 'x', state: newAuthoringState(), gateCtx: calls[0] }).chart
  }

  it('a regular-hours chart sends regular, an extended one extended', async () => {
    expect(await sentFor({ extendedHoursShading: false })).toEqual({ sym: 'AAPL', tf: '60', session: 'regular' })
    expect(await sentFor({ extendedHoursShading: true })).toEqual({ sym: 'AAPL', tf: '60', session: 'extended' })
  })

  it('(control) a chart that reports no settings, or no chart, sends no view', async () => {
    expect(await sentFor(undefined)).toEqual({ sym: 'AAPL', tf: '60' })
    expect(authoringCtx({ charts: { list: () => [] } }, 'c1').session).toBeUndefined()
  })
})
