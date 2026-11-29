// M1 · the census / capture runs ONLY (never the normal suite): master's vite.config.js, unchanged, plus the self-gating
// setup files (PR1's two, PR4's verification census). vitest 4 has no --setupFiles flag, so this is passed with --config:
//   UCT_TEST_LEDGER=shadow UCT_TEST_LEDGER_OUT=<dir> npx vitest run src/agent --config src/agent/ledger/__census__/census.config.mjs
//   UCT_TEST_CAPTURE_DIR=<dir>                       npx vitest run src/agent --config src/agent/ledger/__census__/census.config.mjs
//   (+ UCT_TEST_ACCOUNTING_OUT=<dir> beside UCT_TEST_LEDGER=shadow: M1 PR3's accounting shadow report)
// (at a merge base, copy this file and captureSetup.js to the same paths; shadowSetup.js is a no-op without UCT_TEST_LEDGER)
import { fileURLToPath } from 'node:url'
import base from '../../../../vite.config.js'

const app = fileURLToPath(new URL('../../../../', import.meta.url))
const setups = Array.isArray(base.test.setupFiles) ? base.test.setupFiles : [base.test.setupFiles]
export default {
  ...base,
  root: app,
  test: { ...base.test, setupFiles: [...setups, './src/agent/ledger/__census__/shadowSetup.js', './src/agent/ledger/__census__/captureSetup.js',
    // PR4: the verification census (self-gating: a no-op unless UCT_TEST_VERIFY_OUT is set)
    './src/agent/ledger/verifyShadow.setup.js',
    // M1 PR3: what the accounting WOULD say (self-gating: a no-op, no imports, unless UCT_TEST_ACCOUNTING_OUT is set)
    './src/agent/ledger/__census__/accountingShadowSetup.js'] },
}
