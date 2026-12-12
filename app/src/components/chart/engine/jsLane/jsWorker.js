// app/src/components/chart/engine/jsLane/jsWorker.js
//
// The JavaScript lane's background worker (`jsWorkerClient.js` starts it): QuickJS, the prelude, and one run per message.
/* global self */
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import variant from '@jitl/quickjs-wasmfile-release-sync'
import { answerJob } from './jsWorkerCore.js'

const ready = newQuickJSWASMModuleFromVariant(variant)
self.onmessage = async (ev) => {
  let out
  try { out = answerJob(await ready, ev.data) } catch (e) { out = { id: ev.data.id, crashed: String((e && e.message) || e) } }
  self.postMessage(out, out.columns ? [...new Set(Object.values(out.columns).map((c) => c.buffer))] : [])
}
