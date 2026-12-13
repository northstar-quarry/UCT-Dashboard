// app/scripts/build-pine-translate-proof.mjs
//
// ⭐⭐ THE PROVEN-TRANSLATION BUNDLE (2026-12-12): `src/components/chart/builder/pineTranslate/pineTranslateProcess.js`
// into ONE self-contained ES module, `dist-server/pine-translate-proof.mjs`, that the web pod runs under a bare `node`
// (`api/services/pine_translate.py`). It holds a model's JavaScript translation of a Pine script to the bar-by-bar
// engine's own values (the chart door `memberPaneDefinition` + `computeHeadless`, a partial run where the engine refuses
// statements) and runs the JavaScript in the browser's OWN QuickJS build (`jsLane/jsRun.js`, its wasm copied beside the
// bundle), so the proof and the chart cannot disagree about either side.
//
// ⛔ PINNED as `door-verify` is (`build-door-verify.mjs`): built in the same Docker stage, from the same tree and the same
// VITE_* values; the manifest records the sha256 of every source module AND of the wasm, and the server refuses a bundle
// whose recorded inputs are not byte-identical to what is shipped beside it (`pine_translate.pinned`).
//
//   node scripts/build-pine-translate-proof.mjs               -> dist-server/pine-translate-proof.mjs (+ .manifest.json, .quickjs.wasm)
//   node scripts/build-pine-translate-proof.mjs --out <path>
import * as esbuild from 'esbuild'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve, relative, isAbsolute, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { memberDoorWorkerPureTarget } from './memberDoorWorkerPure.mjs'
import { viteNamesRead } from './build-door-verify.mjs'

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ENTRY = resolve(APP_DIR, 'src', 'components', 'chart', 'builder', 'pineTranslate', 'pineTranslateProcess.js')
export const DEFAULT_OUTFILE = resolve(APP_DIR, 'dist-server', 'pine-translate-proof.mjs')
const ASSETS = ['.css', '.png', '.svg', '.webp', '.jpg', '.jpeg', '.gif', '.avif', '.ico', '.woff', '.woff2', '.ttf',
  '.otf', '.mp3', '.mp4', '.webm', '.wav']
const sha = (buf) => createHash('sha256').update(buf).digest('hex')

function workerPure() {
  return {
    name: 'uct-member-door-worker-pure',
    setup(build) {
      build.onResolve({ filter: /.*/ }, async (args) => {
        const target = memberDoorWorkerPureTarget(args.path, args.importer)
        if (!target) return null
        const r = await build.resolve(target, { resolveDir: args.resolveDir, kind: args.kind })
        return r.errors.length ? { errors: r.errors } : { path: r.path }
      })
    },
  }
}

function options(outfile, define) {
  return {
    entryPoints: [ENTRY], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', minify: false,
    sourcemap: false, metafile: true, logLevel: 'error', absWorkingDir: APP_DIR, jsx: 'automatic',
    loader: { '.js': 'jsx', '.jsx': 'jsx', '.wasm': 'empty', ...Object.fromEntries(ASSETS.map((e) => [e, 'empty'])) },
    plugins: [workerPure()],
    define: { 'import.meta.env': JSON.stringify(define) },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  }
}

const isSource = (p) => !p.includes('node_modules') && !p.startsWith('<')
const absInput = (p) => (isAbsolute(p) ? p : resolve(APP_DIR, p))

export function quickjsWasm() {
  const req = createRequire(join(APP_DIR, 'package.json'))
  return join(dirname(req.resolve('@jitl/quickjs-wasmfile-release-sync/package.json')), 'dist', 'emscripten-module.wasm')
}

export async function buildPineTranslateProof({ outfile = DEFAULT_OUTFILE, env = process.env } = {}) {
  mkdirSync(dirname(outfile), { recursive: true })
  const base = { MODE: 'production', DEV: false, PROD: true, SSR: true }
  const first = await esbuild.build(options(outfile, base))
  const names = viteNamesRead(Object.keys(first.metafile.inputs).filter(isSource).map(absInput))
  const vite = Object.fromEntries(names.filter((n) => env[n] !== undefined).map((n) => [n, String(env[n])]))
  const result = await esbuild.build(options(outfile, { ...vite, ...base }))
  const wasmOut = outfile.replace(/\.mjs$/, '') + '.quickjs.wasm'
  copyFileSync(quickjsWasm(), wasmOut)
  const inputs = {}
  for (const p of Object.keys(result.metafile.inputs).sort()) {
    if (!isSource(p)) continue
    const abs = absInput(p)
    inputs[relative(resolve(APP_DIR, '..'), abs).split('\\').join('/')] = sha(readFileSync(abs))
  }
  const bytes = readFileSync(outfile)
  const manifest = {
    entry: 'app/src/components/chart/builder/pineTranslate/pineTranslateProcess.js',
    bytes: bytes.length, sha256: sha(bytes), wasmSha256: sha(readFileSync(wasmOut)),
    modules: Object.keys(result.metafile.inputs).length, viteEnvNames: Object.keys(vite), inputs,
  }
  const manifestFile = outfile.replace(/\.mjs$/, '') + '.manifest.json'
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 1)}\n`)
  return { outfile, manifestFile, manifest }
}

function isMain() {
  if (!process.argv[1]) return false
  const argv1 = pathToFileURL(resolve(process.argv[1])).href
  return process.platform === 'win32' ? import.meta.url.toLowerCase() === argv1.toLowerCase() : import.meta.url === argv1
}

if (isMain()) {
  try {
    const args = process.argv.slice(2)
    const i = args.indexOf('--out')
    const outfile = i >= 0 && args[i + 1] ? resolve(args[i + 1]) : DEFAULT_OUTFILE
    const { manifest } = await buildPineTranslateProof({ outfile })
    console.log(`pine-translate-proof: wrote ${outfile} (${manifest.bytes} bytes, ${manifest.modules} modules, `
      + `${Object.keys(manifest.inputs).length} pinned sources, sha256 ${manifest.sha256.slice(0, 12)})`)
  } catch (e) {
    console.error(`pine-translate-proof: ${e.message}`)
    process.exitCode = 1
  }
}
