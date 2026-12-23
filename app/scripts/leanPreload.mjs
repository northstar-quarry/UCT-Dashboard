// A PAGE'S PRELOAD LIST NAMES ONLY WHAT IS NOT LOADED YET.
//
// For every `import()`, Vite writes the files the target needs into the chunk that asks for it, so they are fetched together
// instead of one after another. Vite lists ALL of them, including the ones that must already be there: a chunk runs only
// after its own static imports have loaded, and every chunk runs after the entry's have. Naming those again fetches nothing
// (the preload helper skips a file whose link exists, and the browser has the module), but each name is bytes in the entry
// and in every chunk that opens something on demand.
//
// So each list keeps the files outside the asking chunk's static closure and outside the entry's. CSS is never passed here
// (Vite adds it back itself), and index.html's own preloads are left alone: those run before anything has loaded.
//
// ⛔ ONLY A STATIC IMPORT PROVES A FILE IS LOADED. A file reached through an `import()` stays in the list.

/** Every file `from` loads before it runs: itself and its static imports, all the way down. */
export function staticClosure(imports, from) {
  const seen = new Set()
  const stack = [from]
  while (stack.length) {
    const file = stack.pop()
    if (seen.has(file)) continue
    seen.add(file)
    stack.push(...(imports.get(file) || []))
  }
  return seen
}

export function leanPreload() {
  let imports = new Map()
  let entries = []
  let closures = new Map()
  const closureOf = (file) => {
    if (!closures.has(file)) closures.set(file, staticClosure(imports, file))
    return closures.get(file)
  }
  return {
    plugin: {
      name: 'uct-lean-preload',
      apply: 'build',
      // before Vite's own generateBundle, which writes the lists
      generateBundle: {
        order: 'pre',
        handler(_options, bundle) {
          const chunks = Object.values(bundle).filter((c) => c.type === 'chunk')
          imports = new Map(chunks.map((c) => [c.fileName, c.imports]))
          entries = chunks.filter((c) => c.isEntry).map((c) => c.fileName)
          closures = new Map()
        },
      },
    },
    /** Vite's `build.modulePreload.resolveDependencies`. */
    resolveDependencies(_target, deps, { hostId, hostType }) {
      // ⛔ one entry only: with two, "the entry has loaded" would be true of neither for sure
      if (hostType !== 'js' || !imports.has(hostId)) return deps
      const own = closureOf(hostId)
      const entry = entries.length === 1 ? closureOf(entries[0]) : new Set()
      return deps.filter((d) => !own.has(d) && !entry.has(d))
    },
  }
}
