// app/src/components/chart/engine/jsLane/jsSandbox.js
//
// The JavaScript lane's sandbox on the page's own thread: the run itself (`jsRun.js`) and its loader.
// ⛔ Loaded on demand (`loadSandbox`): the wasm is fetched only when a script-lane indicator is first computed, never on
// a page's first open. ⛔ The background worker (`jsWorker.js`) imports `jsRun.js` and never this file: a worker is built as
// one file, which cannot split the loader's own `import()`.
export * from './jsRun.js'

let modulePromise = null
/** The QuickJS module, loaded once per page (or test process). */
export function loadSandbox() {
  if (!modulePromise) {
    modulePromise = (async () => {
      const [{ newQuickJSWASMModuleFromVariant }, variantMod] = await Promise.all([
        import('quickjs-emscripten-core'),
        import('@jitl/quickjs-wasmfile-release-sync'),
      ])
      return newQuickJSWASMModuleFromVariant(variantMod.default || variantMod)
    })()
    modulePromise.catch(() => { modulePromise = null })
  }
  return modulePromise
}
