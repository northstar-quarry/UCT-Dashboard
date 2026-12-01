// Research S4-2 (C:/w/RESEARCH-S4-BROWSER-DESIGN.md): the browser carries a study step's server result REFS (never
// values) on the local outcome row (outcomeData.study_refs) and on planner v2's isolated step result. No study
// capability exists yet (S4-3): these tests register stand-ins. With no refs, every body is exactly as before.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { registerBuiltins } from './builtins'
import { registerCapability } from './capabilities'
import { makeBoard } from './__fixtures__/board'
import { outcomeOf } from './steps'
import { studyRefsOf, MAX } from './studyRefs'

vi.mock('../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
import AgentPanel from './AgentPanel'
registerBuiltins()

const R1 = 'rs:t1:n1'
const R2 = 'rs:t1:n2'
const MEMBER_ONLY = '987654.32'

describe('studyRefsOf: value-free refs only', () => {
  it('keeps rs:<turn>:<node> strings, in order, de-duplicated, at most MAX', () => {
    expect(studyRefsOf([R1, R1, R2])).toEqual([R1, R2])
    const many = Array.from({ length: 9 }, (_, i) => `rs:t:n${i}`)
    expect(studyRefsOf(many)).toEqual(many.slice(0, MAX))
  })
  it('drops everything else', () => {
    for (const bad of [null, undefined, R1, 7, {}, [7, null, {}], ['rs:', 'rs:a', 'xs:a:n1', `rs:a:n1 ${MEMBER_ONLY}`, 'rs:a b:n1',
      `rs:${'a'.repeat(81)}:n1`, { ref: R1 }]]) expect(studyRefsOf(bad)).toEqual([])
    expect(studyRefsOf(['junk', R1, { rows: [[MEMBER_ONLY]] }])).toEqual([R1])
  })
})

describe('outcomeOf: the isolated v2 step result carries the refs, never a value', () => {
  const local = (data) => [{ outcome: `Revenue ${MEMBER_ONLY}`, outcomeData: { kind: 'answered', actions: ['breadth.show'], local: true, ...data } }]
  it('an isolated query with refs: result stays null, the refs ride beside it', () => {
    expect(outcomeOf(local({ study_refs: [R1, 'bad', R2] }), { action: 'breadth.show' }))
      .toEqual({ status: 'query', result: null, isolated: true, study_refs: [R1, R2] })
    expect(JSON.stringify(outcomeOf(local({ study_refs: [R1] }), { action: 'breadth.show' }))).not.toContain(MEMBER_ONLY)
  })
  it('no refs (or none valid): exactly today\'s isolated result', () => {
    for (const d of [{}, { study_refs: [] }, { study_refs: ['junk'] }, { study_refs: 'rs:t1:n1' }]) {
      expect(outcomeOf(local(d), { action: 'breadth.show' })).toEqual({ status: 'query', result: null, isolated: true })
    }
  })
  it('a NON-isolated query never carries refs (only a local row may)', () => {
    const b = [{ outcome: '42 stocks match', outcomeData: { kind: 'answered', actions: ['screener.run'], study_refs: [R1] } }]
    expect(outcomeOf(b, { action: 'screener.run' })).toEqual({ status: 'query', result: '42 stocks match' })
  })
})

describe('the executor records a LOCAL answer\'s study refs on its outcome row', () => {
  let envelopes, records
  beforeEach(() => {
    envelopes = []; records = []
    try { localStorage.clear() } catch { /* */ }
    globalThis.fetch = vi.fn(async (url, init = {}) => {
      const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
      if (url === '/api/agent/turn') return json({ conversationId: 'c1', envelope: envelopes.shift()(JSON.parse(init.body)), usage: {} })
      if (url === '/api/agent/record') { records.push(JSON.parse(init.body)); return json({ conversationId: 'c1' }) }
      if (String(url).startsWith('/api/live-prices')) return json({})
      return json({ conversations: [] })
    })
  })
  afterEach(() => { vi.restoreAllMocks() })
  const ARGS = { type: 'object', properties: {}, required: [], additionalProperties: false }
  const reg = (name, localOnly, answer) => registerCapability({ name, surfaces: ['charts'], target: 'market', query: true, localOnly,
    summary: 'test stand-in for a study capability (S4-3)', args: ARGS, answer })
  const mount = () => {
    const board = makeBoard([{ id: 'c1', type: 'chart', x: 0, y: 0, w: 12, h: 20 }], { A: 'AAPL' })
    render(<AgentPanel host={board.host} onClose={() => {}} />)
    const box = screen.getByLabelText('Message UCT Agent')
    return async (t) => { await waitFor(() => expect(box.disabled).toBe(false), { timeout: 6000 }); fireEvent.change(box, { target: { value: t } }); fireEvent.keyDown(box, { key: 'Enter' }) }
  }
  const run = async (name) => {
    const say = mount()
    envelopes.push((b) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
      ops: [{ action: name, target: b.context.stockData[0].ref, args: {} }] }))
    await say('revenue for my list')
    await waitFor(() => expect(records.some(r => r.outcomeData?.kind === 'answered')).toBe(true), { timeout: 6000 })
    return records.find(r => r.outcomeData?.kind === 'answered')
  }

  it('a local study answer: outcomeData.study_refs holds the valid refs; the member still sees the answer', async () => {
    reg('zzz.studyLocal', true, async () => ({ text: `Revenue ${MEMBER_ONLY}`, studyRefs: [R1, 'bad', R1, R2] }))
    const row = await run('zzz.studyLocal')
    expect(row.outcomeData).toMatchObject({ kind: 'answered', actions: ['zzz.studyLocal'], local: true, study_refs: [R1, R2] })
    expect(JSON.stringify(row.outcomeData.study_refs)).not.toContain(MEMBER_ONLY)
    expect(screen.getByTestId('agent-transcript').textContent).toContain(MEMBER_ONLY)    // shown to the member
  })

  it('a NON-local answer\'s refs are never recorded', async () => {
    reg('zzz.studyPublic', false, async () => ({ text: 'Done', studyRefs: [R1] }))
    const row = await run('zzz.studyPublic')
    expect(row.outcomeData).not.toHaveProperty('study_refs')
  })

  it('a local answer with no refs records exactly what it did before (no study_refs key)', async () => {
    reg('zzz.localNoRefs', true, async () => ({ text: 'Local answer' }))
    const row = await run('zzz.localNoRefs')
    expect(row.outcomeData).not.toHaveProperty('study_refs')
    expect(Object.keys(row.outcomeData).sort()).toEqual(['actions', 'kind', 'local', 'requests', 'views'])
  })
})
