#!/usr/bin/env node
// Ratchet the PHRASE-READER FREEZE ceilings DOWN (docs/agent/PHRASE_FREEZE.md).
// Runs src/agent/qa/phraseFreeze.test.js in its ratchet mode: every ceiling in phraseFreeze.baseline.json that the code is
// now under is lowered to the measurement; nothing is ever raised (it refuses while any metric is over its ceiling), and
// it refuses under CI. Commit the rewritten baseline in the same PR as the code that shrank.
//   (app/) node src/agent/qa/phraseFreezeRatchet.mjs
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

if (process.env.CI) {
  console.error('phrase-freeze-ratchet: refused under CI (the baseline is only lowered by hand, in a reviewed PR)')
  process.exit(1)
}
const app = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
// one file at a time: each rewrites the same baseline (its own metrics only)
for (const file of ['src/agent/qa/phraseFreeze.test.js', 'src/agent/qa/phraseFreeze.routing.test.js']) {
  const r = spawnSync('npx', ['vitest', 'run', file], {
    cwd: app,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, UPDATE_PHRASE_FREEZE: '1' },
  })
  if (r.status !== 0) process.exit(r.status ?? 1)
}
