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
// ⭐ (2026-12-28) AND ONE LIST IS ANOTHER MODULE'S. `import()` of a module in FILES_ONLY gets the list of the module it stands for, its styles
// included: the browser fetches those files and runs none of them (src/lib/fetchOnly.js).
// ⛔ A BUILD IN WHICH THAT DID NOT WORK FAILS. The head start would fetch nothing, the page would look the same, and nobody would see it. So: the
// stand and the module it stands for must each be in a chunk, and in the FINISHED code of every chunk that asks for the stand, its list
// must name every script the module's own `import()` beside it names. That last one is read back from what Vite wrote, so a Vite that no longer
// asks this file for its lists, or writes them another way, stops the build too.
//
// ⛔ ONLY A STATIC IMPORT PROVES A FILE IS LOADED. A file reached through an `import()` stays in the list.

import path from 'node:path'

/** the empty module -> the module whose files its `import()` fetches */
export const FILES_ONLY = Object.freeze({
  'src/components/chart/pane/chartPaneFiles.js': 'src/components/chart/pane/ChartPane.jsx',
})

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

/** The files that `import()` of `target` fetches with it, read from a chunk's finished code: [] when it names none, null when the
 *  code has no such `import()`. Vite writes the names once, at the top of the chunk, and each list as numbers into them. */
export function listedFor(code, target) {
  const names = /\bm\.f\s*=\s*(\[[^\]]*\])/.exec(code)
  const files = names ? JSON.parse(names[1]) : []
  const base = target.split('/').pop().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const at = new RegExp(`\\bimport\\(\\s*["'\`](?:[^"'\`]*/)?${base}["'\`]\\s*\\)`).exec(code)
  if (!at) return null
  const rest = code.slice(at.index + at[0].length)
  const own = rest.split(/\bimport\(/, 1)[0]   // (up to the next `import()`: its list is its own)
  const list = /__vite__mapDeps\(\[([\d,\s]*)\]\)/.exec(own)
  return list ? list[1].split(',').filter((n) => n.trim()).map((n) => files[Number(n)]) : []
}

/** Is this the app's own build? It takes `index.html`: said by its input, or by none (Vite's own default). A harness names another page. */
export function buildsTheApp(config) {
  const input = config?.build?.rollupOptions?.input
  const pages = !input ? ['index.html'] : typeof input === 'string' ? [input] : Object.values(input)
  const root = config?.root || process.cwd()
  return pages.some((p) => path.resolve(root, p) === path.resolve(root, 'index.html'))
}

export function leanPreload({ filesOnly = FILES_ONLY } = {}) {
  let imports = new Map()
  let entries = []
  let closures = new Map()
  let stands = new Map()   // the stand's file -> the file of the module it stands for
  let css = new Map()
  let theApp = true   // (until the config says otherwise: the strict one)
  const closureOf = (file) => {
    if (!closures.has(file)) closures.set(file, staticClosure(imports, file))
    return closures.get(file)
  }
  return {
    plugin: {
      name: 'uct-lean-preload',
      apply: 'build',
      configResolved(config) { theApp = buildsTheApp(config) },
      // before Vite's own generateBundle, which writes the lists
      generateBundle: {
        order: 'pre',
        handler(_options, bundle) {
          const chunks = Object.values(bundle).filter((c) => c.type === 'chunk')
          imports = new Map(chunks.map((c) => [c.fileName, c.imports]))
          entries = chunks.filter((c) => c.isEntry).map((c) => c.fileName)
          closures = new Map()
          css = new Map(chunks.map((c) => [c.fileName, [...(c.viteMetadata?.importedCss || [])]]))
          const holding = (mod) => chunks.find((c) => (c.moduleIds || []).some((id) => id.split('\\').join('/').endsWith(`/${mod}`)))
          stands = new Map()
          // ⛔ ONLY A HARNESS MAY HOLD NEITHER OF THE TWO, and it is one because it names another page than index.html (buildsTheApp). In the app's own
          // build "neither is there" is the silent failure this check is for: a Vite whose module ids read otherwise looks just like it.
          for (const [stand, real] of Object.entries(filesOnly)) {
            if (!theApp && !holding(stand) && !holding(real)) { console.log(`[uct] leanPreload: a build of another page, without ${real}: nothing to hand over`); continue }
            const [s, r] = [stand, real].map((mod) => {
              const c = holding(mod)
              if (!c) throw new Error(`[uct] leanPreload: ${stand} stands for ${real}, and no chunk of this build holds ${mod}`)
              return c
            })
            stands.set(s.fileName, r.fileName)
          }
        },
      },
      // after every generateBundle: the code as it is served
      writeBundle(_options, bundle) {
        for (const [stand, real] of stands) {
          const askers = Object.values(bundle).filter((c) => c.type === 'chunk' && (c.dynamicImports || []).includes(stand))
          const wrong = (why) => new Error(`[uct] leanPreload: ${stand} must fetch the files of ${real}, and ${why}`)
          if (!askers.length) throw wrong('nothing in this build asks for it')
          for (const c of askers) {
            const scripts = (target) => listedFor(c.code, target)?.filter((f) => /\.m?js$/.test(f))
            const [got, want] = [scripts(stand), scripts(real)]
            if (!want?.length) throw wrong(`${c.fileName} names no file for ${real} itself, so there is nothing to compare with`)
            const missing = want.filter((f) => !got?.includes(f))
            if (missing.length) throw wrong(`in ${c.fileName} it lacks ${missing.length} of ${want.length} (${missing.slice(0, 3).join(', ')})`)
            console.log(`[uct] leanPreload: in ${c.fileName}, ${stand} fetches ${got.length - 1} scripts; ${real} names ${want.length}`)
          }
        }
      },
    },
    /** Vite's `build.modulePreload.resolveDependencies`. */
    resolveDependencies(target, deps, { hostId, hostType }) {
      // ⛔ one entry only: with two, "the entry has loaded" would be true of neither for sure
      if (hostType !== 'js' || !imports.has(hostId)) return deps
      const own = closureOf(hostId)
      const entry = entries.length === 1 ? closureOf(entries[0]) : new Set()
      const absent = (d) => !own.has(d) && !entry.has(d)
      if (!stands.has(target)) return deps.filter(absent)
      const files = [...closureOf(stands.get(target))].filter(absent)
      return [target, ...files, ...new Set(files.flatMap((f) => css.get(f) || []))]
    },
  }
}
