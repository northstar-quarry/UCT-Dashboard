// app/src/components/chart/builder/doorVerify/doorVerifyProcess.js
// The bundle's process entry (`scripts/build-door-verify.mjs`, since 2026-12-09): read one request, write one answer,
// exit. No logic here: `doorVerifyDrawings.js` holds it (the engine's answer plus a Pine script's drawings), and its
// tests import that module without running this one.
/* global process */ // (a bare `node` process: the bundle's entry, never a browser module)
import { main } from './doorVerifyDrawings.js'

main().catch((err) => {
  process.stdout.write(JSON.stringify({ ok: false, skip: 'process-threw', why: String((err && err.message) || err).slice(0, 200) }))
})
