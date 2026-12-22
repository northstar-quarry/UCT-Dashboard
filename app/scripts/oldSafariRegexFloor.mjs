// THE iOS 16.0 REGEX FLOOR, ENFORCED BY THE BUILD (2026-12-22).
//
// The phone app's oldest supported iPhone runs iOS 16.0 (the shell's deployment target). Safari learned regex
// lookbehind, `(?<=…)` and `(?<!…)`, in 16.4. esbuild's `target: safari16` does not remove one: it rewrites a regex
// LITERAL that uses it into `new RegExp("…")`, so the build is green and the pattern throws on the phone, when the
// chunk loads if it is compiled at module level. A pattern kept as a string or in a JSON file goes straight through.
//
// ⚰️ Found live on production on 2026-12-22: five such patterns in two chunks every chart page loads
// (`guardIdText.js`, compiled at module level; four shared rules in `preflightRules.json`, one compiled at module
// level), so Charts did not load on iOS 16.0 to 16.3. The same day a sixth landed in `studio/foldReply.js` and turned
// the master deploy gate red. The source rails that name this construct (`src/noRegexLookbehind.test.js`,
// `src/agent/agentNoLookbehindStrings.test.js`) are vitest files, and a failed vitest shard does not stop a merge.
// The BUILD does: every lane that ships builds, so this fails the build.
//
// What it reads: every emitted JavaScript chunk, as text, for a lookbehind group. That sees our code, JSON rules and
// every dependency alike, after minification. It cannot tell a pattern from prose that spells one; a chunk that must
// carry such prose is named in ALLOWED_CHUNKS with its reason (none today).
//
// Not covered here, by design: a regex `v` flag and duplicate named groups (Safari 17) are syntax errors esbuild
// already refuses or lowers for this target, and runtime APIs Safari 16.0 lacks (DecompressionStream, OffscreenCanvas,
// Promise.withResolvers…) are globals, not syntax: `iteratorGlobalFloor.test.js` is the pattern for those.

const LOOKBEHIND = /\(\?<[=!]/g

/** Chunks allowed to carry the text, each with why. Matched against the chunk's name (no hash). Empty on purpose. */
export const ALLOWED_CHUNKS = Object.freeze({})

/** Every lookbehind group in `code`: `[{ index, near }]`. A named group `(?<name>…)` is not one. Pure. */
export function lookbehindSites(code) {
  const out = []
  const text = String(code || '')
  for (const m of text.matchAll(LOOKBEHIND)) {
    out.push({ index: m.index, near: text.slice(Math.max(0, m.index - 40), m.index + 60).replace(/\s+/g, ' ') })
  }
  return out
}

/** `{ file: sites[] }` for the chunks of a Rollup bundle that carry one and are not allowed to. Pure. */
export function bundleOffenders(bundle, allowed = ALLOWED_CHUNKS) {
  const out = {}
  for (const [file, chunk] of Object.entries(bundle || {})) {
    if (!chunk || chunk.type !== 'chunk' || typeof chunk.code !== 'string') continue
    if (Object.hasOwn(allowed, chunk.name)) continue
    const sites = lookbehindSites(chunk.code)
    if (sites.length) out[file] = sites
  }
  return out
}

/** The Vite / Rollup plugin: the build fails when any emitted chunk carries a lookbehind. */
export function oldSafariRegexFloor() {
  return {
    name: 'uct-old-safari-regex-floor',
    apply: 'build',
    generateBundle(_options, bundle) {
      const bad = bundleOffenders(bundle)
      const files = Object.keys(bad)
      if (!files.length) return
      const lines = files.flatMap((f) => bad[f].slice(0, 3).map((s) => `  ${f}: …${s.near}…`))
      this.error(
        `regex lookbehind in ${files.length} built chunk(s): Safari before 16.4 (iOS 16.0 to 16.3, which the phone app supports) `
        + `throws on it, and the chunk does not load there.\n${lines.join('\n')}\n`
        + 'Write the pattern without it (app/scripts/oldSafariRegexFloor.mjs says how this was found).',
      )
    },
  }
}
