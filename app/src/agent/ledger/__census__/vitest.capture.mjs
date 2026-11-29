// S1 capture config: the app's own vitest config plus captureSetup.js (and, with UCT_TEST_LEDGER=shadow, the shadow census).
// Copy this file and captureSetup.js into a merge-base checkout (same relative paths) to capture master.
import { fileURLToPath } from 'node:url'
import base from '../../../../vite.config.js'

const setups = Array.isArray(base.test.setupFiles) ? base.test.setupFiles : [base.test.setupFiles]
export default { ...base, root: fileURLToPath(new URL('../../../../', import.meta.url)), test: { ...base.test, setupFiles: [...setups, './src/agent/ledger/__census__/captureSetup.js'] } }
