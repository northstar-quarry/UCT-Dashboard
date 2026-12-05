// SCANNING EVAL (owner 12-05), the panel half: driven ONLY by tools/agent_scan_eval.py, which sets SCAN_EVAL_* and answers
// /api/agent/turn with the SERVER's run_turn (a stubbed model for the free dry run, the real one for the owner's paid run).
// Without SCAN_EVAL_SET this file skips: it never runs in a normal suite and never calls anything.
//
// Per item: a fresh REAL Agent panel (capability-regression mountCase: the faithful Screener engine over the made-up
// T01..T18 universe, saved screens, watchlists) with the REAL Screener field registry as the catalog; each request turn
// is typed into it; the panel routes, reroutes (need_groups), runs ops, shows cards, refusals and questions itself.
// Only the network hop to the model server is replaced. Recorded per turn: routing, envelopes, actions, panel effects,
// latency, and the bridge's per-call tokens and dollars. One JSONL row per item, written as soon as the item ends.
// The set is re-hashed here too: a file that differs from the pinned sha256 is refused. Made-up board, no market data.
import { describe, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { Buffer } from 'node:buffer'
import { fileURLToPath } from 'node:url'
import { screen, fireEvent, waitFor, cleanup } from '@testing-library/react'
import { mountCase, proposalsNow, receiptsNow, refusals } from './capabilityRegression/testing/harness'
import { _resetScreenerCache } from '../capabilities/screener'
import { _resetRecentlyDeleted } from '../capabilities/recentlyDeleted'

vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))

const env = globalThis.process?.env || {}
const SET = env.SCAN_EVAL_SET || ''
const REG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../__fixtures__/program/scores/screener-fields.json')
// the harness catalog's own keys (harness.jsx FIELDS): the registry's other fields are added beside them
const HARNESS_KEYS = new Set(['adr_pct', 'price', 'chg_pct', 'rel_volume', 'days_to_earnings', 'chg_pct_1m', 'chg_pct_3m',
  'dist_52w_high_pct', 'vol_ratio', 'sector', 'industry'])
const TURN_TIMEOUT_MS = 240000

function loadItems() {
  if (!SET) return []
  const bytes = fs.readFileSync(SET)
  const sha = crypto.createHash('sha256').update(bytes).digest('hex')
  if (sha !== env.SCAN_EVAL_SHA) throw new Error(`the set's sha256 ${sha} is not the pinned one: refused`)
  return JSON.parse(bytes.toString('utf8')).items
}
const ITEMS = loadItems()

// made-up values for every added RANGE field, per universe row (deterministic; integers; no market data)
function seedFor(item) {
  const reg = JSON.parse(fs.readFileSync(REG, 'utf8')).fields.filter(f => !HARNESS_KEYS.has(f.key))
  const ranges = reg.filter(f => f.type === 'range').map(f => f.key)
  const h = (s) => { let x = 2166136261; for (const c of s) { x ^= c.charCodeAt(0); x = Math.imul(x, 16777619) >>> 0 } return x }
  const rowValues = (i) => Object.fromEntries(ranges.map(k => [k, (h(`${k}:${i}`) % 121) - 20]))
  const ss = item.board_setup.saved_screens
  const screens = ss ? ss.map((s, i) => ({ id: 100 + i, name: s.name, spec: { filters: s.filters } })) : undefined
  return { fields: reg, rowValues, ...(screens ? { screens } : {}) }
}

function bridge(payload) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload)
    const u = new URL(env.SCAN_EVAL_BRIDGE)
    const req = http.request({ hostname: u.hostname, port: u.port, path: '/turn', method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data), 'x-scan-eval-token': env.SCAN_EVAL_TOKEN } }, (r) => {
      let b = ''
      r.setEncoding('utf8')
      r.on('data', (c) => { b += c })
      r.on('end', () => { try { resolve(JSON.parse(b)) } catch (e) { reject(e) } })
    })
    req.on('error', reject)
    req.setTimeout(TURN_TIMEOUT_MS, () => req.destroy(new Error('bridge timeout')))
    req.end(data)
  })
}

const transcriptText = () => screen.getByTestId('agent-transcript').textContent
const idle = () => waitFor(() => { if (screen.queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: TURN_TIMEOUT_MS, interval: 50 })
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })
let stopped = null

function write(row) { fs.appendFileSync(env.SCAN_EVAL_OUT, `${JSON.stringify(row)}\n`) }

function classOf(envs, errors) {
  const last = envs.filter(e => !(e.need_groups || []).length).at(-1) || envs.at(-1)
  if (errors.some(e => e.status === 400)) return 'refuse'
  if (!last) return errors.length ? 'error' : 'none'
  if (last.disposition === 'unsupported' || last.unsupported_category) return 'refuse'
  if (last.disposition === 'clarify' || last.question) return 'ask'
  if ((last.ops || []).length) return 'tool'
  return 'route'
}

describe.skipIf(!SET)('scanning eval (driven by tools/agent_scan_eval.py)', () => {
  for (const item of ITEMS) {
    it(`item ${item.id}`, async () => {
      const turnsSaid = Array.isArray(item.request) ? item.request : [item.request]
      if (stopped) { write({ id: item.id, observed: { class: 'not_run' }, stopped }); return }
      _resetScreenerCache()
      const m = mountCase(item.board_setup.board, { seed: seedFor(item) })
      _resetScreenerCache(); _resetRecentlyDeleted()
      const { p } = m
      const inner = globalThis.fetch
      const rows = []                      // the conversation's stored rows, as the server keeps them
      let recAt = 0
      let title = null
      let log = []                         // this turn's model exchanges
      const syncRecords = () => {
        for (; recAt < p.st.calls.length; recAt++) {
          const [, url, body] = p.st.calls[recAt]
          if (url !== '/api/agent/record' || !body) continue
          if (body.member) rows.push({ role: 'member', text: body.member, data: { local: true } })
          if (body.outcome) rows.push({ role: 'outcome', text: body.outcome, data: body.outcomeData || null })
        }
      }
      globalThis.fetch = async (url, init = {}) => {
        if (String(url) !== '/api/agent/turn') return inner(url, init)
        const body = init.body ? JSON.parse(init.body) : {}
        syncRecords()
        p.st.calls.push(['POST', '/api/agent/turn', body])
        recAt = p.st.calls.length
        let history = rows.slice()
        const last = history.at(-1)
        if (body.reroute && last && last.role === 'member' && last.text === body.message) history = history.slice(0, -1)
        else rows.push({ role: 'member', text: body.message, data: {} })
        const r = await bridge({ item: item.id, body, history, title })
        const sel = body.routing?.selected || null
        const entry = { reroute: !!body.reroute, selected: sel, calls: r.calls || [], server_ms: r.server_ms }
        log.push(entry)
        if (r.stop) { stopped = r.stop; entry.stop = r.stop; return json({ detail: 'UCT Agent was unavailable for this message.' }, 503) }
        if (r.error_detail || r.error) {
          entry.error = { status: r.status, detail: r.error_detail || r.error }
          rows.push({ role: 'outcome', text: r.error_detail ? `Refused: ${r.error_detail}` : 'UCT Agent was unavailable for this message.', data: { kind: 'error' } })
          return json({ detail: r.error_detail || 'UCT Agent was unavailable for this message.' }, r.status || 503)
        }
        const e = r.envelope || {}
        entry.envelope = { disposition: e.disposition, reply: e.reply, question: e.question, need_groups: e.need_groups || [],
          unsupported_category: e.unsupported_category, ops: (e.ops || []).map(o => ({ action: o.action, target: o.target, args: o.args })) }
        if (!(e.need_groups || []).length) rows.push({ role: 'agent', text: e.reply || e.question?.text || '', data: { envelope: e } })
        if (r.title) title = r.title
        return json({ conversationId: 'ac_1', envelope: e, usage: { research_calls: 0, citations: [] } })
      }
      const box = screen.getByLabelText('Message UCT Agent')
      const turns = []
      try {
        for (const [i, said] of turnsSaid.entries()) {
          if (stopped) break
          log = []
          const since = { calls: p.st.calls.length, receipts: receiptsNow().length, refusals: refusals().length, text: transcriptText().length }
          const t0 = Date.now()
          await idle()
          fireEvent.change(box, { target: { value: said } }); fireEvent.keyDown(box, { key: 'Enter' })
          await idle(); await new Promise(res => setTimeout(res, 0)); await idle()
          const panelMs = Date.now() - t0
          const envs = log.filter(x => x.envelope).map(x => x.envelope)
          const errors = log.filter(x => x.error).map(x => x.error)
          const screener = p.st.calls.slice(since.calls).filter(c => String(c[1]).startsWith('/api/screener')).map(c => `${c[0]} ${String(c[1]).split('?')[0]}`)
          const all = transcriptText()
          const at = all.lastIndexOf(said)
          turns.push({
            turn: i + 1, panel_ms: panelMs, ...(log.some(x => x.stop) ? { stopped_here: true } : {}), exchanges: log.map((x) => { const { calls: _omit, ...rest } = x; return rest }), calls: log.flatMap(x => x.calls),
            class: classOf(envs, errors), actions: envs.flatMap(e => e.ops.map(o => o.action)),
            screener_reached: log.some(x => (x.selected || []).includes('screener')),
            receipts_added: receiptsNow().length - since.receipts, refusals_added: refusals().length - since.refusals,
            proposals_pending: proposalsNow().length, screener_calls: screener,
            shown: (at >= 0 ? all.slice(at + said.length) : all.slice(since.text)).slice(0, 1500),
          })
          if (item.board_setup.approve_cards && i < turnsSaid.length - 1 && proposalsNow().length) {
            fireEvent.click(screen.getAllByRole('button', { name: 'Apply' }).at(-1))
            await idle()
            turns.at(-1).approved = true
            turns.at(-1).receipts_after_apply = receiptsNow().length - since.receipts
          }
        }
      } catch (e) {
        turns.push({ harness_error: String(e?.message || e).slice(0, 300) })
      }
      const final = turns.filter(t => !t.harness_error).at(-1)
      // an item the stop reached (before its last turn, or during any turn) is NOT RUN: never scored on a partial answer
      const observed = stopped && (turns.length < turnsSaid.length || turns.some(t => t.stopped_here)) ? { class: 'not_run', partial: turns.length > 0 }
        : final ? { class: final.class, actions: final.actions, screener_reached: final.screener_reached,
          receipts_added: final.receipts_added, turns_completed: turns.length } : { class: 'error' }
      write({ id: item.id, expected_class: item.expected_class, request: item.request, board: item.board_setup.board, observed, turns, ...(stopped ? { stopped } : {}) })
      globalThis.fetch = inner
      cleanup()
    }, TURN_TIMEOUT_MS * 5)
  }
})
