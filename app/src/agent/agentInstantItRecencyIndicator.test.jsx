// #4171 blind-review pins (R3b): "make it a 9" (resolveReference EDIT_IT) points back when it binds the conversation's indicator,
// so a following "make it a …" still binds the SAME indicator even when the middle turn changed nothing (a no-op or a refused edit).
// Through the REAL panel and the REAL Indicators interface (the Gate C host), no model.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { mergeChartSettings, CHART_DEFAULTS } from '../components/chart/chartDefaults'
import { adoptOverlayAverages } from '../components/chart/maAdoption'
import { AuthContext } from '../context/AuthContext'
import { registerBuiltins } from './builtins'
import { setOwnedDefinitionSource, _resetProposedPlans } from './capabilities/indicatorEdits'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

let turns
beforeEach(() => {
  turns = []
  setOwnedDefinitionSource(() => []); _resetProposedPlans()
  try { localStorage.clear() } catch { /* */ }
  globalThis.fetch = vi.fn(async (url, init = {}) => {
    const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } })
    if (url === '/api/agent/turn' || url === '/api/agent/turn/stream') { turns.push(JSON.parse(init.body)); return json({ detail: 'no model in this test' }, 503) }
    if (url === '/api/agent/record') return json({ conversationId: 'ac_1' })
    if (url === '/api/agent/config') return json({ stream: false })
    if (String(url).startsWith('/api/user-definitions')) return json({ definitions: [] })
    return json({ conversations: [] })
  })
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

const load = (cs) => { const m = mergeChartSettings(JSON.stringify(cs || {})); return adoptOverlayAverages(m) || m }
function makeHost() {
  const store = { c1: {} }                                    // a default chart: EMA 9, EMA 20, SMA 50, SMA 200 (ovl:*)
  const read = (ref) => (ref in store ? { ref, label: 'Chart (QQQ)', position: null, symbol: 'QQQ', tf: 'D', stored: store[ref], cs: load(store[ref]), linkedCount: 0 } : null)
  return {
    store,
    charts: {
      list: () => Object.keys(store).map(read), read,
      commit: (ref, patch) => { store[ref] = JSON.parse(JSON.stringify(patch.settings)); return true },
      canManageIndicators: () => true, canCreateIndicator: () => true, openCreateIndicator: () => ({ ok: true }),
    },
    persist: async () => ({ ok: true }),
    otherWidgets: () => [],
  }
}
const mas = (h) => (load(h.store.c1).indicatorInstances || []).filter(i => i && !i.deleted && i.defId === 'movingAverage')
// the averages the CONVERSATION added (the chart's own defaults are ovl:*)
const live = (h) => mas(h).filter(i => !String(i.instanceId).startsWith('ovl:'))
const ovl = (h, id) => mas(h).find(i => i.instanceId === id)

function mount(h, name) {
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <AuthContext.Provider value={{ isPaid: true, user: { id: 1, role: 'admin' }, loading: false }}>
        <AgentPanel host={h} onClose={() => {}} />
      </AuthContext.Provider>
    </SWRConfig>,
  )
  const box = screen.getByLabelText('Message UCT Agent')
  const say = async (t) => {
    await waitFor(() => { expect(box.disabled).toBe(false); expect(document.querySelector('[data-testid=agent-typing]')).toBeNull() }, { timeout: 8000 })
    fireEvent.change(box, { target: { value: t } })
    fireEvent.keyDown(box, { key: 'Enter' })
    await waitFor(() => expect(box.value).toBe(''), { timeout: 4000 })
    await waitFor(() => expect(document.querySelector('[data-testid=agent-typing]')).toBeNull(), { timeout: 8000 })
  }
  const transcript = () => screen.getByTestId('agent-transcript').textContent
  const save = () => {
    const dir = globalThis.process?.env?.AGENT_TRANSCRIPT_OUT
    if (!dir) return
    const items = [...screen.getByTestId('agent-transcript').children].map(el => el.textContent.replace(/\s+/g, ' ').trim()).filter(Boolean)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, `${name}.txt`), items.join('\n'))
  }
  return { say, transcript, save }
}

const asked = (t) => /Which (?:one|indicator|chart)|which do you mean/i.test(t)
describe('a pronoun "make it a N" BOUND keeps the thread live even when its turn commits nothing (R3b: EDIT_IT → noteEngaged)', () => {
  it('add a 21 EMA → "make it a 21" (a no-op) → "make it a 30" edits the SAME indicator, no question', async () => {
    const h = makeHost()
    const { say, transcript } = mount(h, 'r3b-noop')
    await say('add a 21 ema')
    await waitFor(() => expect(live(h)).toHaveLength(1))
    const id = live(h)[0].instanceId
    await say('make it a 21')
    expect(live(h)[0].inputs.period).toBe(21)
    await say('make it a 30')
    await waitFor(() => expect(live(h)[0].inputs.period).toBe(30))
    expect(live(h)).toHaveLength(1)
    expect(live(h)[0].instanceId).toBe(id)
    expect(asked(transcript())).toBe(false)
    expect(turns).toHaveLength(0)
  }, 60000)
  it('add a 21 EMA → a REFUSED edit ("make it a 0") → "make it a 30" edits the SAME indicator, no question', async () => {
    const h = makeHost()
    const { say, transcript } = mount(h, 'r3b-refused')
    await say('add a 21 ema')
    await waitFor(() => expect(live(h)).toHaveLength(1))
    const id = live(h)[0].instanceId
    await say('make it a 0')
    expect(live(h)[0].inputs.period).toBe(21)
    await say('make it a 30')
    await waitFor(() => expect(live(h)[0].inputs.period).toBe(30))
    expect(live(h)).toHaveLength(1)
    expect(live(h)[0].instanceId).toBe(id)
    expect(asked(transcript())).toBe(false)
    expect(turns).toHaveLength(0)
  }, 60000)
})
