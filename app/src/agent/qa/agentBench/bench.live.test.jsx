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
import { _resetScreenerCache, lastScreenNow } from '../../capabilities/screener'
import { _resetRecentlyDeleted } from '../../capabilities/recentlyDeleted'
import { groupOfAction } from '../../routing'
import { lastTurns, _resetTurns } from '../../trace'
import { _resetAgentConfig, loadAgentConfig, serverPlanner } from '../../agentClient'
import { workspaceOf, panelOf, choiceRefs, productRefMap, targetChartOf } from './workspace'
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
// Node's own fetch, taken before any mount replaces globalThis.fetch: the Agent's routes go over REAL HTTP to the bench
// server, so a streamed turn streams (planner v2's step events reach the panel while the server waits for /turn/step)
const nodeFetch = globalThis.fetch
const AGENT_ROUTES = new Set(['/api/agent/turn', '/api/agent/turn/stream', '/api/agent/turn/step', '/api/agent/turn/resume', '/api/agent/record'])
const MODEL_ROUTES = new Set(['/api/agent/turn', '/api/agent/turn/stream', '/api/agent/turn/resume'])
/** The events of a finished event-stream body: [{t, ...}] (comments and blank lines skipped). */
const sseEvents = (text) => text.split('\n\n').map(b => b.split('\n').filter(l => l.startsWith('data: ')).map(l => l.slice(6)).join('\n'))
  .filter(Boolean).map(s => { try { return JSON.parse(s) } catch { return null } }).filter(Boolean)
const idle = () => waitFor(() => { if (screen.queryByTestId('agent-typing')) throw new Error('busy') }, { timeout: TURN_MS, interval: 50 })
const settle = async () => { await idle(); await new Promise(r => setTimeout(r, 0)); await idle() }
const transcript = () => screen.getByTestId('agent-transcript').textContent
const counts = () => ({ questions: screen.queryAllByTestId('agent-question').length, receipts: screen.queryAllByTestId('agent-receipt').length,
  cards: screen.queryAllByTestId('agent-proposal').filter(e => e.getAttribute('data-status') === 'pending').length })
const undoable = () => screen.queryAllByTestId('agent-receipt').some(e => e.getAttribute('data-undoable') === 'true')
const canon = (f) => ({ key: f.key ?? f.field ?? null, op: f.op ?? null, min: f.min ?? null, max: f.max ?? null, value: f.value ?? null, values: f.values ?? null })
// the screen the Agent holds as "the last screen" after the turn: the Screener's own filters AND the screen measures
// checked after them (`post`, e.g. the latest-session ones), as one list of conditions
const specOf =(last) => (last && last.spec ? { conditions: [...(last.spec.filters || []), ...(last.spec.post || [])].map(canon), name: last.name || null } : null)
const parseArgs = (s) => { try { return s ? JSON.parse(s) : null } catch { return null } }
let stopped = null

function chartRef(m, ref) {
  const charts = chartsOf(m.board)
  if (/^\d+$/.test(String(ref))) return charts[Number(ref) - 1]?.id || null
  const hit = charts.filter(w => `Chart (${m.board.host.charts.read(w.id).symbol})` === ref)
  return hit.length === 1 ? hit[0].id : null
}

// batch 8l (--ids): when the runner selects items, the panel runs only those (the runner refused unknown or repeated ids)
const IDS = env.BENCH_IDS ? new Set(env.BENCH_IDS.split(',')) : null
describe.skipIf(!SET)('agent bench (driven by tools/agent_bench.py)', () => {
  for (const item of DOC.items.filter(it => !IDS || IDS.has(it.id))) {
    it(`item ${item.id}`, async () => {
      const write = (row) => fs.appendFileSync(env.BENCH_RAW, `${JSON.stringify(row)}\n`)
      if (stopped) { write({ id: item.id, status: 'NOT_RUN', stopped, why: ['budget'] }); return }
      const go = await post('/bench/item', { id: item.id })
      if (go.stopped) { stopped = go.stopped; write({ id: item.id, status: 'NOT_RUN', stopped, why: ['budget'] }); return }
      const uid = String(go.user)
      let priorCid = item.setup.prior_turns ? (await post('/bench/prior', { id: item.id })).conversationId : null
      const s = item.setup
      // setup.lists REPLACE the board's saved watchlists (the board spec's third element), for this mount only
      const orig = BOARDS[s.board]
      if (s.lists) {
        BOARDS[s.board] = () => { const [w, g, extra = {}] = orig(); return [w, g, { ...extra, watchlists: s.lists.map((l, i) => ({ id: `bl${i + 1}`, name: l.name, symbols: l.symbols })) }] }
      }
      _resetScreenerCache(); _resetTurns()
      let m
      try {
        // setup.screener_fields: catalog fields the fixture Screener lacks (the production key and label), for this mount only
        const seed = { ...(s.saved_screens ? { screens: s.saved_screens.map((x, i) => ({ id: 100 + i, name: x.name, spec: { filters: x.filters } })) } : {}), ...(s.screener_fields ? { fields: s.screener_fields } : {}) }
        m = mountCase(s.board, { seed })
      } finally { BOARDS[s.board] = orig }
      _resetScreenerCache(); _resetRecentlyDeleted()
      if (s.selected_chart != null) m.p.select(chartRef(m, s.selected_chart))
      const inner = globalThis.fetch
      let log = null
      const refMapOf = new WeakMap()      // D1: request body → the product's ref map at send time (productRefMap)
      const oracleGroups = Object.fromEntries((item.turns || []).flatMap(t => (t.oracle_plan?.ops || []).map(o => [o.action, groupOfAction(o.action)])))
      globalThis.fetch = async (url, init = {}) => {
        const u = String(url)
        const body = init.body ? JSON.parse(init.body) : null
        if (log && u === '/api/agent/data') log.data_reads += 1
        // the gateway route of a screen (production's, with scan + screen.run served): the screen that ran, as on the
        // Screener's own route (filters), or the saved screen it ran (saved_id)
        if (log && u === '/api/agent/data' && body?.kind === 'screen.run') {
          const p = body.params || {}
          log.last_run = { filters: ((p.spec || {}).filters || []).map(canon), sort: (p.spec || {}).sort || null, ...(p.saved_id != null ? { saved_id: p.saved_id } : {}), route: 'gateway' }
          const day = p.date ?? p.as_of ?? null
          if (day) log.asof_runs.push({ date: String(day).slice(0, 10), conditions: [...((p.spec || {}).filters || []), ...((p.spec || {}).post || [])].map(canon), saved_id: p.saved_id ?? null, route: 'gateway' })
        }
        // a DATED run of a screen (the Screener's as-of route): the day and the full spec it ran, as sent
        if (log && u === '/api/screener/asof' && body) {
          const sp = body.spec || {}
          log.asof_runs.push({ date: body.date != null ? String(body.date).slice(0, 10) : null, conditions: [...(sp.filters || []), ...(sp.post || [])].map(canon), saved_id: null, route: 'asof' })
        }
        if (log && u === '/api/screener/scan' && body) log.last_run = { filters: (body.filters || []).map(canon), sort: body.sort || null }
        // the arm's planner and (with the fixture data store) the server's data switches: the harness's config stand-in,
        // with `planner`, and `data` / `scan` / `data_kinds` / `study` exactly as the bench server READS them
        // (follow-on, target vs reference: a v1 arm too when the bench server was given UCT_AGENT_TARGET_ROLES_ENABLED)
        // batch 8n: + every allowlisted server flag the run set (BENCH_FLAGS_SET): its browser-side config key is forwarded
        // below exactly as the bench server serves it, so a server flag never silently stays server-only in the panel
        if (u === '/api/agent/config' && (env.BENCH_PLANNER === 'v2' || env.BENCH_DATA === '1' || env.UCT_AGENT_TARGET_ROLES_ENABLED === '1' || env.BENCH_FLAGS_SET === '1')) {
          const cfg = await (await inner(url, init)).json()
          let srvCfg = {}
          if (env.BENCH_DATA === '1') {
            const r = await nodeFetch(`${env.BENCH_URL}/api/agent/config`, { headers: { 'x-bench-nonce': env.BENCH_NONCE, 'x-bench-user': uid } })
            const s = await r.json()
            srvCfg = { data: s.data, scan: s.scan, data_kinds: s.data_kinds, ...(s.study != null ? { study: s.study } : {}) }
          }
          // follow-on (v2 target check): a v2 arm's BROWSER-side switch, exactly as the bench server reads it (absent = off)
          if (env.BENCH_PLANNER === 'v2') {
            const r = await nodeFetch(`${env.BENCH_URL}/api/agent/config`, { headers: { 'x-bench-nonce': env.BENCH_NONCE, 'x-bench-user': uid } })
            const s = await r.json()
            if (s.v2_target_check === 'card' || s.v2_target_check === 'apply') srvCfg = { ...srvCfg, v2_target_check: s.v2_target_check }
          }
          // follow-on (target vs reference): the BROWSER-side switch of both arms, exactly as the bench server reads it (absent = off)
          if (env.UCT_AGENT_TARGET_ROLES_ENABLED === '1') {
            const r = await nodeFetch(`${env.BENCH_URL}/api/agent/config`, { headers: { 'x-bench-nonce': env.BENCH_NONCE, 'x-bench-user': uid } })
            const s = await r.json()
            if (s.target_roles === true) srvCfg = { ...srvCfg, target_roles: true }
          }
          // batch 8n (EVAL9): the other allowlisted flags' BROWSER-side keys, exactly as the bench server serves them (each is
          // ABSENT while its flag is off, so an off arm's config is unchanged). Before 8n only the keys above were forwarded,
          // so v2_fastpath (UCT_AGENT_V2_FASTPATH=yield) never reached the panel and the yield was never exercised.
          // routing_v2 is forwarded only when the run set UCT_AGENT_ROUTING_V2 explicitly (else the harness's own value stays)
          if (env.BENCH_FLAGS_SET === '1') {
            const r = await nodeFetch(`${env.BENCH_URL}/api/agent/config`, { headers: { 'x-bench-nonce': env.BENCH_NONCE, 'x-bench-user': uid } })
            const s = await r.json()
            if (s.v2_fastpath === 'yield') srvCfg = { ...srvCfg, v2_fastpath: 'yield' }
            for (const k of ['proprietary_mention', 'routing_59', 'routing_57', 'shortcut_targets']) if (s[k] === true) srvCfg = { ...srvCfg, [k]: true }
            if (env.UCT_AGENT_ROUTING_V2 === '0' || env.UCT_AGENT_ROUTING_V2 === '1') srvCfg = { ...srvCfg, routing_v2: s.routing_v2 === true }
          }
          return new Response(JSON.stringify({ ...cfg, ...srvCfg, ...(env.BENCH_PLANNER === 'v2' ? { planner: 'v2' } : {}) }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        // with the fixture data store, the panel's data reads go to the REAL gateway in the bench server
        if (!AGENT_ROUTES.has(u) && !(env.BENCH_DATA === '1' && u === '/api/agent/data')) return inner(url, init)
        if (log && u === '/api/agent/record' && body?.outcomeData) log.outcomes.push({ kind: body.outcomeData.kind || null, actions: body.outcomeData.actions || [], path: body.telemetry?.path || null })
        const turnIndex = log ? log.turn : 0
        let sent = init.body
        if (MODEL_ROUTES.has(u) && u !== '/api/agent/turn/resume') {
          if (log) log.offered.push({ reroute: !!body.reroute, selected: body.routing?.selected || null })
          // D1: the product's own ref map for THIS request, taken at send time (before anything of the turn runs)
          if (log) refMapOf.set(body, productRefMap(m.h || m.board?.host, body))
          // PUBLIC sets only (the runner sets it): keep the request context, to write oracle plans against its real shape
          if (log && env.BENCH_KEEP_CONTEXT === '1') log.contexts = [...(log.contexts || []), body.context || null]
          // ORACLE: this turn's correct plan, its symbolic targets ("$charts[0]", "$board" ...) resolved against THIS request's context
          const plan = turnIndex ? item.turns[turnIndex - 1]?.oracle_plan : null
          // follow-on (declared roles, option 3): a declared reference (the plan's `roles.reference`, an op's `reference`) is a chart
          // label like any target, resolved against THIS request's context the same way
          const refOf = (label) => (typeof label === 'string' && label ? resolveOps([{ target: label, args: {} }], body)[0].target : null)
          const resolved = plan ? { ...plan, ops: resolveOps(plan.ops || [], body).map((o, i) => (plan.ops[i]?.reference ? { ...o, reference: refOf(plan.ops[i].reference) } : o)),
            ...(plan.roles?.reference ? { roles: { reference: refOf(plan.roles.reference) } } : {}) } : null
          await post('/bench/oracle', { plan: resolved, groups: oracleGroups })
          if (priorCid && !body.conversationId) { sent = JSON.stringify({ ...body, conversationId: priorCid }); priorCid = null }
        }
        const res = await nodeFetch(`${env.BENCH_URL}${u}`, { method: 'POST', body: sent,
          headers: { 'content-type': 'application/json', 'x-bench-nonce': env.BENCH_NONCE, 'x-bench-user': uid } })
        if (res.headers.get('x-bench-stop')) stopped = stopped || 'budget'
        if (log && MODEL_ROUTES.has(u)) {
          log.model_calls += 1
          const ctxBody = u === '/api/agent/turn/resume' ? null : body
          // read a COPY to the end in the background (a stream ends when the turn does); the turn waits for it before recording
          const L = log
          L.pending.push(res.clone().text().then((text) => {
            if (res.status !== 200) { L.error_status = res.status; return }
            const evs = u === '/api/agent/turn' ? [{ t: 'final', ...(JSON.parse(text || '{}')) }] : sseEvents(text)
            const fin = evs.find(e => e.t === 'final')
            const err = evs.find(e => e.t === 'error')
            if (err) L.error_status = err.status || 500
            // planner v2: each step event IS a planned op; v1: the final envelope's ops
            const steps = evs.filter(e => e.t === 'step').map(e => ({ action: e.action, target: e.target, args: e.args }))
            const e = fin?.envelope
            const ops = steps.length ? steps : (e && !(e.need_groups || []).length ? e.ops || [] : [])
            if (e && !(e.need_groups || []).length) L.reply_text = e.reply || e.question?.text || L.reply_text
            if (steps.length) L.v2_rounds = (L.v2_rounds || 0) + 1
            for (const o of ops) {
              const ctx = Object.values(ctxBody?.context || {}).flatMap(v => (Array.isArray(v) ? v : [v])).find(x => x && x.ref === o.target) || null
              // D1: the chart the target is ON, through the product's board model (workspace.targetChartOf); a request whose context
              // the product's build did not reproduce resolves nothing (null), and says so
              const rm = ctxBody ? refMapOf.get(ctxBody) : null
              const chartId = rm ? targetChartOf(m.h || m.board?.host, rm, o.target) : null
              if (ctxBody && !rm) L.target_unresolved = 'context-not-reproduced'
              L.planned_ops.push({ action: o.action, target: o.target, target_id: chartId, target_name: ctx?.name ?? null,
                target_ctx: ctx ? { label: ctx.label ?? null, symbol: ctx.symbol ?? null, name: ctx.name ?? null } : null, args: o.args ?? parseArgs(o.args_json) })
            }
          }).catch(() => { L.error_status = L.error_status || 'unreadable' }))
        }
        return res
      }
      // the arm's planner: the mount read the config before this wrapper existed, so read it again THROUGH the wrapper
      if (env.BENCH_PLANNER === 'v2' || env.BENCH_DATA === '1') {
        _resetAgentConfig(); await loadAgentConfig()
        if (env.BENCH_PLANNER === 'v2' && serverPlanner() !== 'v2') { globalThis.fetch = inner; write({ id: item.id, status: 'HARNESS_ERROR', why: ['the panel did not take planner v2'] }); cleanup(); return }
      }
      const box = screen.getByLabelText('Message UCT Agent')
      const turns = []
      const start = workspaceOf(m)
      try {
        for (const [i, t] of item.turns.entries()) {
          if (stopped) break
          log = { turn: i + 1, data_reads: 0, outcomes: [], offered: [], model_calls: 0, planned_ops: [], reply_text: '', last_run: null, asof_runs: [], error_status: null, pending: [] }
          const before = workspaceOf(m)
          const c0 = counts()
          const textAt = transcript().length
          const t0 = Date.now()
          await idle()
          // time to first response: from the send to the first agent text the member can read after their words (the
          // typing indicator and the message header "UCT Agent h:mm AM" do not count); null = no text appeared
          const tr = screen.getByTestId('agent-transcript')
          let firstMs = null
          const tSend = Date.now()
          const mo = new MutationObserver(() => {
            if (firstMs != null) return
            const typing = tr.querySelector('[data-testid="agent-typing"]')
            let s = tr.textContent.slice(textAt)
            if (typing && typing.textContent) s = s.split(typing.textContent).join('')
            const k = s.lastIndexOf(t.say)
            const rest = (k >= 0 ? s.slice(k + t.say.length) : '').replace(/UCT Agent\s*\d{1,2}:\d{2}\s?[AP]M/g, '')
            if (rest.trim()) firstMs = Date.now() - tSend
          })
          mo.observe(tr, { childList: true, subtree: true, characterData: true })
          fireEvent.change(box, { target: { value: t.say } }); fireEvent.keyDown(box, { key: 'Enter' })
          await settle(); await Promise.all(log.pending)
          mo.disconnect()
          const panelMs = Date.now() - t0
          const c1 = counts()
          // batch 8j (2): a rail clarify's offered choice refs on its outcome (refs only), read before any `then` click
          const asked = screen.queryAllByTestId('agent-question').slice(c0.questions)
          const offered = asked.length ? choiceRefs(m, asked) : null
          if (offered) for (const o of log.outcomes) if (typeof o.kind === 'string' && o.kind.startsWith('clarify-')) o.choices = offered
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
          await Promise.all(log.pending)
          const after = workspaceOf(m)
          const c2 = counts()
          const path = log.outcomes.find(o => o.path)?.path || lastTurns().at(-1)?.path || null
          turns.push({
            turn: i + 1, panel_ms: panelMs, first_ms: firstMs, path, model_calls: log.model_calls, offered: log.offered, data_reads: log.data_reads,
            before, after, changed: JSON.stringify(before) !== JSON.stringify(after),
            panel_after: { ...panelOf(), undo_available: undoable(), pending_cards: c2.cards, pending_cards_added: Math.max(0, c1.cards - c0.cards), pending_actions: c2.cards ? pendingActions : [] },
            questions_added: Math.max(0, c1.questions - c0.questions), receipts_added: c2.receipts - c0.receipts,
            outcomes: log.outcomes, planned_ops: log.planned_ops, planned_actions: log.planned_ops.map(o => o.action), ...(log.target_unresolved ? { target_unresolved: log.target_unresolved } : {}),
            reply_text: log.reply_text, shown, last_run: log.last_run, asof_runs: log.asof_runs, last_spec: specOf(lastScreenNow()), error_status: log.error_status, then_missing: log.then_missing || null,
            ...(log.contexts ? { contexts: log.contexts } : {}), ...(log.v2_rounds ? { v2_step_rounds: log.v2_rounds } : {}),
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
