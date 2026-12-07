// app/src/components/chart/engine/doorVerify/doorVerifyProcess.js
// The bundle's process entry (`scripts/build-door-verify.mjs`): read one request, write one answer, exit.
// No logic here: `doorVerifyEntry.js` holds it, and its tests import that module without running this one.
import { main } from './doorVerifyEntry.js'

main().catch((err) => {
  process.stdout.write(JSON.stringify({ ok: false, skip: 'process-threw', why: String((err && err.message) || err).slice(0, 200) }))
})
