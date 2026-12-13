// app/src/components/chart/builder/pineTranslate/pineTranslateProcess.js
// The proof bundle's process entry (`scripts/build-pine-translate-proof.mjs`): ONE JSON request on stdin, ONE answer
// on stdout, then exit. No logic here: `pineTranslateProof.js` holds it.
//   in   {op: 'engine', pine}                                   -> {ok, serves, lane, guard, reason}
//        {op: 'prove', pine, js, map, sets, captures}           -> the proof record (`prove`)
//        {op: 'facts', pine}                                    -> {inputs, outputs} of the Pine source
// ⛔ NO NETWORK: `fetch` is a refusal in this process.
/* global process */
import { readFileSync, existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { newQuickJSWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core'
import releaseSync from '@jitl/quickjs-wasmfile-release-sync'
import { engineServes, prove } from './pineTranslateProof.js'
import { inputsOf, outputsOf } from './pineSourceFacts.js'

/** The QuickJS wasm the browser's own sandbox runs: next to the bundle when bundled, else from node_modules. */
function wasmPath() {
  const here = dirname(fileURLToPath(import.meta.url))
  const beside = join(here, 'pine-translate-proof.quickjs.wasm')
  if (existsSync(beside)) return beside
  return process.env.UCT_QUICKJS_WASM || null
}

async function quickjs() {
  const at = wasmPath()
  const variant = at ? newVariant(releaseSync.default || releaseSync, { wasmBinary: readFileSync(at) }) : (releaseSync.default || releaseSync)
  return newQuickJSWASMModuleFromVariant(variant)
}

export async function answer(req) {
  if (!req || typeof req !== 'object') return { ok: false, why: 'bad-request' }
  if (req.op === 'engine') return { ok: true, ...engineServes(String(req.pine || '')) }
  if (req.op === 'facts') return { ok: true, inputs: inputsOf(String(req.pine || '')).inputs, outputs: outputsOf(String(req.pine || '')).outputs }
  if (req.op === 'prove') return prove(await quickjs(), req)
  return { ok: false, why: 'unknown-op' }
}

async function main() {
  globalThis.fetch = async () => { throw new Error('pine-translate-proof: no network in this process') }
  let raw = ''
  for await (const chunk of process.stdin) raw += chunk
  let req = null
  try { req = JSON.parse(raw) } catch { req = null }
  let out
  try { out = await answer(req) } catch (err) { out = { ok: false, why: `process-threw: ${String((err && err.message) || err).slice(0, 200)}` } }
  process.stdout.write(JSON.stringify(out), () => process.exit(0))
}

main()
