// ── M1 PR4 · THE VERIFICATION SHADOW CENSUS over every corpus (S9: the shadow report before any part enforces) ──────────
//
// A vitest setup file, added BESIDE PR1's ledger/__census__/shadowSetup.js (which sets the ledger to shadow per test) only by
// the shadow-report run (UCT_TEST_VERIFY_OUT=<dir>; never by the normal suite). Per test file it writes ONE content-free JSON
// of verifyCensus(): counts by template, by kind and by cause — never words, refs, tickers or values.
import { afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { verifyCensus } from './verify'

const out = process.env.UCT_TEST_VERIFY_OUT || ''
afterAll(() => {
  if (!out) return
  try {
    fs.mkdirSync(out, { recursive: true })
    const file = String(globalThis.__vitest_worker__?.filepath || globalThis.__vitest_worker__?.current?.file?.filepath || 'unknown')
    const id = crypto.createHash('sha1').update(file).digest('hex').slice(0, 16)
    fs.writeFileSync(path.join(out, `${id}.json`), JSON.stringify({ file: path.basename(file), ...verifyCensus() }))
  } catch { /* diagnostics: never fails a test */ }
})
