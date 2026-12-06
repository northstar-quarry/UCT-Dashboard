// ── M1 PR3 · THE ACCOUNTING SHADOW REPORT (S9: before PR3 enforces anything) ─────────────────────────────────────────────
//
// Runs beside PR1's shadowSetup.js (UCT_TEST_LEDGER=shadow): for every row the suite produced, what PR3's accounting
// WOULD have said under `on` — content-free (counts, template ids, step ids; never words): whether the block would show,
// its templates, steps never acted on (silent drops made visible), would-be dependency stops, remainder lines (the S3
// false-positive count), and S2 violations (an unsaved step in a block that says all done). One JSON per test file in
// UCT_TEST_ACCOUNTING_OUT.
//
// SELF-GATING: may be listed as a literal in vite.config's setupFiles (the CI evidence rail reads only literals), so it
// can be loaded by every run — and with UCT_TEST_ACCOUNTING_OUT unset it does NOTHING: no hook is registered and no ledger
// module is imported (its imports are dynamic, inside the guard), so a normal run is exactly as without it.
import { afterEach, afterAll } from 'vitest'

const out = globalThis.process?.env?.UCT_TEST_ACCOUNTING_OUT || ''

if (out) {
  const fs = (await import('node:fs')).default
  const path = (await import('node:path')).default
  const crypto = (await import('node:crypto')).default
  const { ledgerCensus } = await import('../ledger')
  const { accountingSide } = await import('../accountingRun')
  const acc = { tests: 0, rows: 0, multiStep: 0, shown: 0, templates: {}, notActedOn: 0, notActedOnRows: 0, notPlanned: 0, partialPlanned: 0, dependencyWould: 0, remainderRows: 0, remainderSpans: 0, s2Violations: 0, finals: {}, samples: [] }

  afterEach((ctx) => {
    acc.tests += 1
    const name = crypto.createHash('sha1').update(String(ctx?.task?.name || '')).digest('hex').slice(0, 10)
    for (const r of ledgerCensus().rows) {
      acc.rows += 1
      if ((r.steps || []).length >= 2) acc.multiStep += 1
      const side = accountingSide(r.id)
      const v = side?.view
      acc.dependencyWould += (side?.shadow || []).filter(x => x.would === 'dependency-stop').length
      if (!v) continue
      if (v.shown) acc.shown += 1
      acc.finals[v.final || 'none'] = (acc.finals[v.final || 'none'] || 0) + 1
      const ts = v.templates || []
      for (const t of ts) acc.templates[t] = (acc.templates[t] || 0) + 1
      const nao = ts.filter(t => t === 'not-acted-on').length
      acc.notActedOn += nao
      acc.notPlanned += ts.filter(t => t === 'not-planned').length      // PR-A: a plan with no op left, said (shadow attribution)
      acc.partialPlanned += ts.filter(t => t === 'partial-planned').length      // PR-B: fewer changes planned than declared, said
      if (nao) { acc.notActedOnRows += 1; if (acc.samples.length < 30) acc.samples.push({ test: name, kind: 'not-acted-on', paths: r.paths, steps: r.steps.map(s => [s.spanSource, s.outcome?.outcome || null, s.outcome?.kinds || []]) }) }
      if (v.remainder) { acc.remainderRows += 1; acc.remainderSpans += v.remainder; if (acc.samples.length < 30) acc.samples.push({ test: name, kind: 'remainder', paths: r.paths, n: v.remainder }) }
      if (r.steps.some(s => s.saved === false) && /All \d+ steps done/.test(String(v.text || ''))) acc.s2Violations += 1
    }
  })
  afterAll(() => {
    try {
      fs.mkdirSync(out, { recursive: true })
      const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
      const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)
      fs.writeFileSync(path.join(out, `${id}.json`), JSON.stringify({ file: path.basename(file), ...acc }))
    } catch { /* diagnostics only */ }
  })
}
