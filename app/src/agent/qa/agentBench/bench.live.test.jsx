// AGENT BENCH, the panel half: driven ONLY by tools/agent_bench.py (BENCH_* set). Without BENCH_SET this file skips.
//
// Per item: a fresh REAL Agent panel over the capability-regression fixture workspace (mountCase; the REAL Screener
// registry as the catalogue); each turn's words are typed in; the panel's fast paths, readers, NL layer, context,
// routing and reroute are the product's. /api/agent/turn and /api/agent/record are forwarded to the REAL server router
// running in the bench process (the model there is the bench caller). After each turn (and its `then`): the full
// workspace (workspace.js), the panel facts, the structured outcomes the panel recorded (/api/agent/record outcomeData),
// the planned ops (the envelopes), routing, data reads, latency. One JSONL row per item, written as it ends. Made-up data.
import { describe, it, vi } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import crypto from 'node:crypto'
import { Buffer } from 'node:buffer'
import { screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { mountCase, BOARDS, chartsOf, resolveOps } from '../capabilityRegression/testing/harness'
import { _resetScreenerCache } from '../../capabilities/screener'
import { _resetRecentlyDeleted } from '../../capabilities/recentlyDeleted'
import { groupOfAction } from '../../routing'
import { lastTurns, _resetTurns } from '../../trace'
import { workspaceOf, panelOf } from './workspace'
import './boards'

vi.mock('../../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const env = globalThis.process?.env || {}
const SET = env.BENCH_SET || ''
const TURN_MS = 240000
function loadDoc() {
  if (!SET) return { items: [] }
  const bytes = fs.readFileSync(SET)
  const sha = crypto.createHash('sha256').update(bytes).digest('hex')
  if (sha !== env.BENCH_SET_SHA) throw new Error('the set is not the pinned one: refused')
  return JSON.parse(bytes.toString('utf8'))
}
const DOC = loadDoc()

function post(path, payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload)
    const u = new URL(env.BENCH_URL)
    const req = http.request({ hostname: u.hostname, port: u.port, path, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-bench-nonce': env.BENCH_NONCE } }, (r) => {
      let b = ''
      r.setEncoding('utf8')
      r.on('data', (c) => { b += c })
      r.on('end', () => { try { resolve(JSON.parse(b)) } catch (e) { reject(e) } })
    })
    req.on('error', reject)
    req.setTimeout(TURN_MS, () => req.destroy(new Error('bench server timeout')))
    req.end(data)
  })
}
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
const idle = () => waitFor(() => { if (screen.queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: TURN_MS, interval: 50 })
const settle = async () => { await idle(); await new Promise(r => setTimeout(r, 0)); await idle() }
const transcript = () => screen.getByTestId('agent-transcript').textContent
const counts = () => ({ questions: screen.queryAllByTestId('agent-question').length, receipts: screen.queryAllByTestId('agent-receipt').length,
  cards: screen.queryAllByTestId('agent-proposal').filter(e => e.getAttribute('data-status') === 'pending').length })
const undoable = () => screen.queryAllByTestId('agent-receipt').some(e => e.getAttribute('data-undoable') === 'true')
const canon = (f) => ({ key: f.key ?? f.field ?? null, op: f.op ?? null, min: f.min ?? null, max: f.max ?? null, value: f.value ?? null, values: f.values ?? null })
const parseArgs = (s) => { try { return s ? JSON.parse(s) : null } catch { return null } }
let stopped = null

function chartRef(m, ref) {
  const charts = chartsOf(m.board)
  if (/^\d+$/.test(String(ref))) return charts[Number(ref) - 1]?.id || null
  const hit = charts.filter(w => `Chart (${m.board.host.charts.read(w.id).symbol})` === ref)
  return hit.length === 1 ? hit[0].id : null
}

describe.skipIf(!SET)('agent bench (driven by tools/agent_bench.py)', () => {
  for (const item of DOC.items) {
    it(`item ${item.id}`, async () => {
      const write = (row) => fs.appendFileSync(env.BENCH_RAW, `${JSON.stringify(row)}\n`)
      if (stopped) { write({ id: item.id, status: 'NOT_RUN', stopped, why: ['budget'] }); return }
      const go = await post('/item', { id: item.id })
      if (go.stopped) { stopped = go.stopped; write({ id: item.id, status: 'NOT_RUN', stopped, why: ['budget'] }); return }
      const s = item.setup
      // setup.lists REPLACE the board's saved watchlists (the board spec's third element), for this mount only
      const orig = BOARDS[s.board]
      if (s.lists) {
        BOARDS[s.board] = () => { const [w, g, extra = {}] = orig(); return [w, g, { ...extra, watchlists: s.lists.map((l, i) => ({ id: `bl${i + 1}`, name: l.name, symbols: l.symbols })) }] }
      }
      _resetScreenerCache(); _resetTurns()
      let m
      try {
        m = mountCase(s.board, { seed: s.saved_screens ? { screens: s.saved_screens.map((x, i) => ({ id: 100 + i, name: x.name, spec: { filters: x.filters } })) } : {} })
      } finally { BOARDS[s.board] = orig }
      _resetScreenerCache(); _resetRecentlyDeleted()
      if (s.selected_chart != null) m.p.select(chartRef(m, s.selected_chart))
      const inner = globalThis.fetch
      let log = null
      const oracleGroups = Object.fromEntries((item.turns || []).flatMap(t => (t.oracle_plan?.ops || []).map(o => [o.action, groupOfAction(o.action)])))
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url)
        const body = init.body ? JSON.parse(init.body) : null
        if (log && u === '/api/agent/data') log.data_reads += 1
        if (log && u === '/api/screener/scan' && body) log.last_run = { filters: (body.filters || []).map(canon), sort: body.sort || null }
        if (u !== '/api/agent/turn' && u !== '/api/agent/record') return inner(url, init)
        if (log && u === '/api/agent/record' && body?.outcomeData) log.outcomes.push({ kind: body.outcomeData.kind || null, actions: body.outcomeData.actions || [], path: body.telemetry?.path || null })
        if (log && u === '/api/agent/turn') log.offered.push({ reroute: !!body.reroute, selected: body.routing?.selected || null })
        const turnIndex = log ? log.turn : 0
        // ORACLE: this turn's correct plan, its symbolic targets ("$charts[0]", "$board" ...) resolved against THIS request's context
        const plan = u === '/api/agent/turn' && turnIndex ? item.turns[turnIndex - 1]?.oracle_plan : null
        const oraclePlan = plan ? { ...plan, ops: resolveOps(plan.ops || [], body) } : null
        const r = await post('/proxy', { item: item.id, path: u, body, turn: turnIndex, oracle_plan: oraclePlan, oracle_groups: oracleGroups })
        if (r.stop) stopped = r.stop
        if (log && u === '/api/agent/turn') {
          log.model_calls += 1
          const e = r.json?.envelope
          if (r.status !== 200) log.error_status = r.status
          else if (e && !(e.need_groups || []).length) {
            log.reply_text = e.reply || e.question?.text || ''
            for (const o of e.ops || []) {
              const ctx = Object.values(body.context || {}).flatMap(v => (Array.isArray(v) ? v : [v])).find(x => x && x.ref === o.target) || null
              // a chart target: the j-th context chart is the j-th chart the host lists (the provider maps them in order)
              const j = (body.context?.charts || []).findIndex(x => x && x.ref === o.target)
              const chartId = j >= 0 ? (m.h?.charts?.list?.() || [])[j]?.ref ?? null : null
              log.planned_ops.push({ action: o.action, target: o.target, target_id: chartId, target_name: ctx?.name ?? null,
                target_ctx: ctx ? { label: ctx.label ?? null, symbol: ctx.symbol ?? null, name: ctx.name ?? null } : null, args: o.args ?? parseArgs(o.args_json) })
            }
          }
        }
        return json(r.json || {}, r.status || 500)
      }
      const box = screen.getByLabelText('Message UCT Agent')
      const turns = []
      const start = workspaceOf(m)
      try {
        for (const [i, t] of item.turns.entries()) {
          if (stopped) break
          log = { turn: i + 1, data_reads: 0, outcomes: [], offered: [], model_calls: 0, planned_ops: [], reply_text: '', last_run: null, error_status: null }
          const before = workspaceOf(m)
          const c0 = counts()
          const textAt = transcript().length
          const t0 = Date.now()
          await idle()
          fireEvent.change(box, { target: { value: t.say } }); fireEvent.keyDown(box, { key: 'Enter' })
          await settle()
          const panelMs = Date.now() - t0
          const c1 = counts()
          const all = transcript()
          const at = all.lastIndexOf(t.say)
          const shown = (at >= 0 ? all.slice(at + t.say.length) : all.slice(textAt)).slice(0, 2000)
          const pendingActions = c1.cards ? log.planned_ops.map(o => o.action) : []
          const th = t.then
          if (th === 'apply' && c1.cards) { fireEvent.click(screen.getAllByRole('button', { name: 'Apply' }).at(-1)); await settle() }
          if (th === 'dismiss' && c1.cards) { fireEvent.click(screen.getAllByRole('button', { name: 'Dismiss' }).at(-1)); await settle() }
          if (th === 'undo') { fireEvent.change(box, { target: { value: 'undo' } }); fireEvent.keyDown(box, { key: 'Enter' }); await settle() }
          if (th && typeof th === 'object' && th.choose) {
            const b = screen.queryAllByRole('button', { name: th.choose }).at(-1)
            if (b) { fireEvent.click(b); await settle() } else log.then_missing = th.choose
          }
          const after = workspaceOf(m)
          const c2 = counts()
          const path = log.outcomes.find(o => o.path)?.path || lastTurns().at(-1)?.path || null
          turns.push({
            turn: i + 1, panel_ms: panelMs, path, model_calls: log.model_calls, offered: log.offered, data_reads: log.data_reads,
            before, after, changed: JSON.stringify(before) !== JSON.stringify(after),
            panel_after: { ...panelOf(), undo_available: undoable(), pending_cards: c2.cards, pending_cards_added: Math.max(0, c1.cards - c0.cards), pending_actions: c2.cards ? pendingActions : [] },
            questions_added: Math.max(0, c1.questions - c0.questions), receipts_added: c2.receipts - c0.receipts,
            outcomes: log.outcomes, planned_ops: log.planned_ops, planned_actions: log.planned_ops.map(o => o.action),
            reply_text: log.reply_text, shown, last_run: log.last_run, error_status: log.error_status, then_missing: log.then_missing || null,
          })
        }
      } catch (e) {
        turns.push({ harness_error: String(e?.message || e).slice(0, 300) })
      }
      log = null
      globalThis.fetch = inner
      const harnessError = turns.find(t => t.harness_error)
      write({ id: item.id, status: harnessError ? 'HARNESS_ERROR' : stopped && turns.length < item.turns.length ? 'NOT_RUN' : 'run',
        ...(harnessError ? { why: [harnessError.harness_error] } : {}), ...(stopped ? { stopped } : {}),
        start, data_read: turns.some(t => t.data_reads > 0), turns: turns.filter(t => !t.harness_error) })
      cleanup()
    }, TURN_MS * 8)
  }
})
