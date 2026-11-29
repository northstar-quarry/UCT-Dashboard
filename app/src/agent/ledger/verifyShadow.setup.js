// ── M1 PR4 · THE VERIFICATION SHADOW CENSUS over every corpus (S9: the shadow report before any part enforces) ──────────
//
// NOT in vite.config.js (byte-identical to master): listed only in the census-only config,
// ledger/__census__/census.config.mjs (vitest 4 has no --setupFiles flag; M1-HOOKS.md rev 6):
//   UCT_TEST_LEDGER=shadow UCT_TEST_LEDGER_OUT=<dir> UCT_TEST_VERIFY_OUT=<dir> npx vitest run <files> --config src/agent/ledger/__census__/census.config.mjs
// SELF-GATING: a NO-OP unless UCT_TEST_VERIFY_OUT is set — nothing is imported, nothing registers, no hook runs. With it set
// (beside PR1's __census__/shadowSetup.js), each test file writes ONE content-free JSON of verifyCensus(): counts by template,
// by kind and by mismatch cause, and the verifier's own cost per row — never words, refs, tickers or values.
const OUT = globalThis.process?.env?.UCT_TEST_VERIFY_OUT || ''

if (OUT) {
  const { afterAll } = await import('vitest')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const crypto = await import('node:crypto')
  const { verifyCensus } = await import('./verify')
  afterAll(() => {
    try {
      fs.mkdirSync(OUT, { recursive: true })
      const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
      const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)
      fs.writeFileSync(path.join(OUT, `${id}.json`), JSON.stringify({ file: path.basename(file), ...verifyCensus() }))
    } catch { /* diagnostics: never fails a test */ }
  })
}
