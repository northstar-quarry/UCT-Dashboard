// ── A SCRIPTED planner-v2 server for panel tests (test-only module) ────────────────────────────────────────
//
// Stands in for POST /api/agent/turn/stream, /turn/step and /turn/resume (STEP-1) over the panelHarness fetch:
// the test gives it a SCRIPT — step events and the final reply, in order — and it plays the server's part:
// one `step` event, then it WAITS for the browser's step_result before the next; a `proposed` result ends the
// stream as the server does ({t:'paused'} + a paused final) until /turn/resume opens a new one; the last item is
// the final reply. Script items may be functions of the turn so far ({ body, results, board }) — a step whose
// target is a ref the browser only has after an earlier step (a chart made by widget.addCharts) is written that
// way. No model, no network: the script IS the model.
//
//   const srv = installStepServer(p, [ { action, target: (c) => c.body.context.charts[0].ref, args, mode }, { reply: 'Done.' } ])
//   … say('…') …  srv.results  srv.bodies  srv.resumes
// `askEndsTurn`: play turn_v2 with ask_member offered — a group whose result says `asked` ends the turn (an empty answer)
// `pauseError`: the stream that showed a card ends in an ERROR event instead of the paused final (the browser then drops
// the turn it was serving; "do it" resumes the card from what the card itself carries — steps.js resumedTurn)
export function installStepServer(harness, script, { planner = 'v2', board = null, askEndsTurn = false, pauseError = false, config = {} } = {}) {
  const prev = globalThis.fetch
  const srv = { bodies: [], results: [], resumes: [], events: [], turnId: 'v2_test1', idx: 0, steps: 0, stream: null, board, turnSteps: [], pauseError }
  const enc = new TextEncoder()
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } })

  function openStream() {
    let controller
    const body = new ReadableStream({ start(c) { controller = c } })
    srv.stream = {
      emit(ev) { srv.events.push(ev); controller.enqueue(enc.encode(`data: ${JSON.stringify(ev)}\n\n`)) },
      close() { try { controller.close() } catch { /* already closed */ } srv.stream = null },
    }
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }

  const ctx = () => ({ body: srv.bodies[srv.bodies.length - 1], results: srv.results, board: srv.board, srv })

  function next() {
    const raw = script[srv.idx++]
    const item = typeof raw === 'function' ? raw(ctx()) : raw
    if (!item) { srv.stream?.close(); return }
    // V2 STRUCTURED ASK: `{ ask: { text, choices } }` — the server's `clarify` final (turn_v2._final_ask)
    if (item.ask !== undefined) {
      srv.stream.emit({ t: 'final', conversationId: 'ac_1', turnId: 70 + srv.idx, usage: { citations: [] },
        envelope: { disposition: 'clarify', reply: '', question: item.ask, ops: [], unsupported_category: null, planner: 'v2', steps: [] } })
      srv.stream.close()
      return
    }
    if (item.reply !== undefined) {
      // as the server (turn_v2._final): the turn's steps (across its pause) with what each came to
      const steps = srv.turnSteps.map(x => ({ ...x, status: srv.results.find(r => r.id === x.id)?.status || 'sent' }))
      srv.turnSteps = []
      srv.stream.emit({ t: 'final', conversationId: 'ac_1', turnId: 70 + srv.idx, usage: { citations: item.sources || [] },
        envelope: { disposition: 'answer', reply: item.reply, question: null, ops: [], unsupported_category: null, planner: 'v2', steps,
          ...(item.not_done ? { not_done: item.not_done } : {}),
          ...(item.finished ? { finished: true } : {}) } })     // (c2) a reply written with finish_turn (turn_v2._settle_finish)
      srv.stream.close()
      return
    }
    // V2-G2: `{ group: [step, …] }` — ONE plan group (turn_v2._send_group): every step emitted back to back with
    // `group: {id, index, size}`; the server reads all their results before it goes on (or pauses on a card)
    const items = item.group ? item.group.map(x => (typeof x === 'function' ? x(ctx()) : x)) : [item]
    const gid = items.length > 1 ? `g${srv.steps + 1}` : null
    srv.waiting = { left: items.length, proposed: false }
    items.forEach((it, i) => {
      srv.steps += 1
      srv.turnSteps.push({ id: `s${srv.steps}`, action: it.action, target: it.target, mode: it.mode || 'apply' })
      // as the server (routers/uct_agent._with_conversation): every step event names the turn's chat
      srv.stream.emit({ t: 'step', turnId: srv.turnId, conversationId: 'ac_1', id: `s${srv.steps}`, round: srv.steps, action: it.action, target: it.target,
        args: it.args || {}, mode: it.mode || 'apply', ...(gid ? { group: { id: gid, index: i, size: items.length } } : {}),
        ...(it.reference ? { reference: it.reference } : {}),     // (option 3) a declared reference rides on the step
        ...(it.finish ? { finish: true } : {}) })                 // (c2) a step of a response that carried finish_turn
    })
  }

  globalThis.fetch = async (url, init = {}) => {
    const u = String(url)
    const body = init.body ? JSON.parse(init.body) : null
    if (u === '/api/agent/config') return json({ stream: false, nl1: false, data: false, scan: false, data_kinds: [], news: false, planner, ...config })
    if (u === '/api/agent/turn/stream') {
      srv.bodies.push(body)
      const r = openStream()
      // the first event after the headers are out (the reader must be attached before a close)
      setTimeout(next, 0)
      return r
    }
    if (u === '/api/agent/turn/step') {
      srv.results.push(body)
      const w = srv.waiting || { left: 1, proposed: false }
      w.left -= 1
      w.proposed = w.proposed || body.status === 'proposed'
      w.asked = w.asked || body.asked === true
      if (w.left > 0) return json({ ok: true })              // more results of this plan group to come
      if (askEndsTurn && w.asked) {
        srv.endedByAsk = (srv.endedByAsk || 0) + 1
        srv.stream.emit({ t: 'final', conversationId: 'ac_1', turnId: 70 + srv.idx, usage: {},
          envelope: { disposition: 'answer', reply: '', question: null, ops: [], unsupported_category: null, planner: 'v2', steps: [] } })
        srv.stream.close()
      } else if (w.proposed) {
        srv.stream.emit({ t: 'paused', turnId: srv.turnId, id: body.id })
        if (srv.pauseError) srv.stream.emit({ t: 'error', status: 500, detail: 'The connection dropped.' })
        else srv.stream.emit({ t: 'final', conversationId: 'ac_1', turnId: null, usage: {},
          envelope: { disposition: 'answer', reply: '', question: null, ops: [], unsupported_category: null, planner: 'v2', paused: true } })
        srv.stream.close()
      } else {
        setTimeout(next, 0)
      }
      return json({ ok: true })
    }
    if (u === '/api/agent/turn/resume') {
      srv.resumes.push(body)
      const r = openStream()
      setTimeout(next, 0)
      return r
    }
    return prev(url, init)
  }
  srv.uninstall = () => { globalThis.fetch = prev }
  return srv
}
