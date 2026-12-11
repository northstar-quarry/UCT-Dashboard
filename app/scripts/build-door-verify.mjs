// app/scripts/build-door-verify.mjs
//
// ⭐⭐ THE DOOR'S SELF-CHECK BUNDLE (2026-12-07): `src/components/chart/builder/doorVerify/doorVerifyProcess.js` into ONE
// self-contained ES module, `dist-server/door-verify.mjs`, that the web pod runs under a bare `node` for a few hundred
// milliseconds per build (`api/services/door_verify_engine.py`). It computes a formula patch or a Pine script on the
// chart's own bars with the BROWSER'S OWN modules (the builder's `applyTurn`, the chart door `memberPaneDefinition`,
// `computeHeadless`), so the check and the chart cannot disagree about what the build draws.
// ⭐ (2026-12-09) The entry is the BUILDER's `doorVerify/doorVerifyProcess.js`: it answers as the engine's
// `doorVerifyEntry.answer` does and adds a Pine script's drawings (`doorVerifyDrawings.js`). The engine's own
// `engine/doorVerify/doorVerifyProcess.js` is no longer bundled.
//
// ⛔ PINNED TO THE SOURCE THE BROWSER SHIPS. Built in the SAME Docker stage, from the SAME tree, as the browser's
// `vite build` (Dockerfile.web), and the manifest records the sha256 of EVERY source module it was built from
// (`inputs`). The server refuses to run a bundle whose recorded inputs are not byte-identical to the shipped source
// (`door_verify_engine.pinned`), and `tests/test_door_verify_bundle.py` builds it and proves that refusal fires.
//   - the member door's WORKER resolutions (`memberDoorWorkerPure.mjs`, the table vite's worker build uses) are applied
//     here too, so the chart door is the worker's own graph, with no React;
//   - `import.meta.env`: the VITE_* names the bundled modules READ, with this process's values (the frontend stage's
//     ARG/ENV, the values the browser build bakes), never a name that looks like a secret (`SECRET_NAME`).
//
//   node scripts/build-door-verify.mjs               -> dist-server/door-verify.mjs (+ door-verify.manifest.json)
//   node scripts/build-door-verify.mjs --out <path>  -> <path> (+ <path minus .mjs>.manifest.json)
import * as esbuild from 'esbuild'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { memberDoorWorkerPureTarget } from './memberDoorWorkerPure.mjs'

const APP_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..')
export const ENTRY = resolve(APP_DIR, 'src', 'components', 'chart', 'builder', 'doorVerify', 'doorVerifyProcess.js')
export const DEFAULT_OUTFILE = resolve(APP_DIR, 'dist-server', 'door-verify.mjs')
/** A VITE_* name that is never baked, whatever reads it. */
export const SECRET_NAME = /TOKEN|KEY|SECRET|PASSWORD|DSN|CREDENTIAL/i
const ASSETS = ['.css', '.png', '.svg', '.webp', '.jpg', '.jpeg', '.gif', '.avif', '.ico', '.woff', '.woff2', '.ttf',
  '.otf', '.mp3', '.mp4', '.webm', '.wav']

const sha = (buf) => createHash('sha256').update(buf).digest('hex')

/** esbuild's form of the worker build's resolution plugin: the same table, the same matcher. */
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

/** The VITE_* names `files` read (`import.meta.env.VITE_X`), sorted, secrets left out. */
export function viteNamesRead(files) {
  const names = new Set()
  for (const f of files) {
    // ⭐⭐ (2026-12-10) EVERY `VITE_*` NAME A SOURCE MENTIONS, not only `import.meta.env.VITE_X`: `runtimePaneGate.js`
    // reads `source.VITE_PINE_RUNTIME_PANE_ENABLED` off a variable holding `import.meta.env`, so the old pattern never
    // baked it and the runtime lane was OFF in this bundle (production included) while the browser's was on.
    for (const m of readFileSync(f, 'utf8').matchAll(/\b(VITE_[A-Z0-9_]+)\b/g)) names.add(m[1])
  }
  return [...names].filter((n) => !SECRET_NAME.test(n)).sort()
}

function options(outfile, define) {
  return {
    entryPoints: [ENTRY], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', minify: false,
    sourcemap: false, metafile: true, logLevel: 'error', absWorkingDir: APP_DIR, jsx: 'automatic',
    loader: { '.js': 'jsx', '.jsx': 'jsx', ...Object.fromEntries(ASSETS.map((e) => [e, 'empty'])) },
    plugins: [workerPure()],
    define: { 'import.meta.env': JSON.stringify(define) },
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  }
}

/** A real source file of the graph (not a package, not esbuild's virtual `<define:...>` module). */
const isSource = (p) => !p.includes('node_modules') && !p.startsWith('<')
const absInput = (p) => (isAbsolute(p) ? p : resolve(APP_DIR, p))

export async function buildDoorVerify({ outfile = DEFAULT_OUTFILE, env = process.env } = {}) {
  mkdirSync(dirname(outfile), { recursive: true })
  const base = { MODE: 'production', DEV: false, PROD: true, SSR: true }
  // pass 1: the module graph, to learn which VITE_* names it reads; pass 2: those names baked with this build's values
  const first = await esbuild.build(options(outfile, base))
  const sources = Object.keys(first.metafile.inputs).filter(isSource).map(absInput)
  const names = viteNamesRead(sources)
  const vite = Object.fromEntries(names.filter((n) => env[n] !== undefined).map((n) => [n, String(env[n])]))
  const result = await esbuild.build(options(outfile, { ...vite, ...base }))
  const inputs = {}
  for (const p of Object.keys(result.metafile.inputs).sort()) {
    if (!isSource(p)) continue
    const abs = absInput(p)
    inputs[relative(resolve(APP_DIR, '..'), abs).split('\\').join('/')] = sha(readFileSync(abs))
  }
  const bytes = readFileSync(outfile)
  const manifest = {
    entry: 'app/src/components/chart/builder/doorVerify/doorVerifyProcess.js',
    bytes: bytes.length, sha256: sha(bytes), modules: Object.keys(result.metafile.inputs).length,
    viteEnvNames: Object.keys(vite), inputs,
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
    const { manifest } = await buildDoorVerify({ outfile })
    console.log(`door-verify: wrote ${outfile} (${manifest.bytes} bytes, ${manifest.modules} modules, `
      + `${Object.keys(manifest.inputs).length} pinned sources, sha256 ${manifest.sha256.slice(0, 12)})`)
  } catch (e) {
    console.error(`door-verify: ${e.message}`)
    process.exitCode = 1
  }
}
