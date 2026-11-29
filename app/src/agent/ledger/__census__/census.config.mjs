// M1 · the census / capture runs ONLY (never the normal suite): master's vite.config.js, unchanged, plus the two self-gating
// setup files. vitest 4 has no --setupFiles flag, so this is passed with --config:
//   UCT_TEST_LEDGER=shadow UCT_TEST_LEDGER_OUT=<dir> npx vitest run src/agent --config src/agent/ledger/__census__/census.config.mjs
//   UCT_TEST_CAPTURE_DIR=<dir>                       npx vitest run src/agent --config src/agent/ledger/__census__/census.config.mjs
// (at a merge base, copy this file and captureSetup.js to the same paths; shadowSetup.js is a no-op without UCT_TEST_LEDGER)
import { fileURLToPath } from 'node:url'
import base from '../../../../vite.config.js'

const app = fileURLToPath(new URL('../../../../', import.meta.url))
const setups = Array.isArray(base.test.setupFiles) ? base.test.setupFiles : [base.test.setupFiles]
export default {
  ...base,
  root: app,
  test: { ...base.test, setupFiles: [...setups, './src/agent/ledger/__census__/shadowSetup.js', './src/agent/ledger/__census__/captureSetup.js'] },
}
