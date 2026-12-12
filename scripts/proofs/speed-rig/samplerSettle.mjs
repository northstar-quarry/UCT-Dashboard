// scripts/proofs/speed-rig/samplerSettle.mjs
//
// THE V8 SAMPLER'S START IS A MAIN-THREAD TASK OF ITS OWN, AND THE RIG USED TO PRESS RIGHT BEHIND IT.
//
// A trace whose categories hold `disabled-by-default-v8.cpu_profiler` starts V8's CPU profiler through an interrupt on
// the page's main thread, and that interrupt walks the heap to log every compiled function before the first sample.
// Measured 2026-12-12 on the 8-linked board (87 of 87 per-switch traces): 0.57-1.85 s, the whole task being
// `V8.InvokeApiInterruptCallbacks` with the trace's `Profile` event 0.04 ms into it, 1.6-8 ms after Tracing.start. It
// runs inside whatever script was running at that moment (an interval, a frame callback, a fetch body, React's
// scheduler), so a long-task or long-animation-frame reader blames THAT script; and the press, sent ~50 ms after
// Tracing.start, lands behind it and behind every timer and answer it held back. A member never starts the sampler:
// none of the 8 untraced arms of the same board had a non-press task of 200 ms or more (248 switches).
//
// `settleAfterSamplerStart` is called after Tracing.start and before the input: a page round trip that resolves two
// frames and a timer later (it cannot run before the interrupt has ended), then `quietMs` for the held-back work.
// A trace without the sampler waits for nothing. It returns how long the page took to answer (ms), or null.

export const SAMPLER_CATEGORY = 'disabled-by-default-v8.cpu_profiler'

/** Resolves two animation frames and a zero timer after the page's main thread is free again. */
export const SETTLE_JS = 'new Promise((r)=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(()=>r(1),0))))'

/** How long the work the interrupt held back (timers, answers, frames) is given before the input. */
export const QUIET_MS = 250

/**
 * @param {(expr: string) => Promise<unknown>} run evaluates in the page and awaits a promise result
 * @param {(ms: number) => Promise<void>} sleep
 * @param {string[]} categories the trace's included categories
 * @param {{ now?: () => number, quietMs?: number }} [opts]
 * @returns {Promise<number|null>} ms the page took to answer, or null when the trace holds no sampler
 */
export async function settleAfterSamplerStart(run, sleep, categories, { now = Date.now, quietMs = QUIET_MS } = {}) {
  if (!Array.isArray(categories) || !categories.includes(SAMPLER_CATEGORY)) return null
  const t0 = now()
  try { await run(SETTLE_JS) } catch { /* a page that cannot answer still gets the quiet margin */ }
  const held = now() - t0
  await sleep(quietMs)
  return held
}

// ── self-check: node scripts/proofs/speed-rig/samplerSettle.mjs --self-check ───────────────────────────────────────
// The wait, on a stand-in page whose main thread is held by the sampler's start for HOLD ms: the input may only follow
// once the page has answered AND the quiet margin has passed; a trace without the sampler waits for nothing; a page that
// cannot answer still gets the margin. And the rig's own source: EVERY Tracing.start in rig.mjs and interactions.mjs is
// followed, before anything else reaches the page, by this wait on the same categories it traced.
async function selfCheck() {
  const { readFileSync } = await import('node:fs')
  const { fileURLToPath } = await import('node:url')
  let failed = 0
  const check = (ok, what) => { if (!ok) { failed++; console.log(`FAILED: ${what}`) } }
  // a virtual clock: the page answers HOLD ms after it is asked (the interrupt), sleep advances the clock
  const HOLD = 1463
  const page = () => {
    const log = []
    let t = 0
    return {
      log,
      now: () => t,
      run: async (expr) => { log.push(['run', t, expr]); t += HOLD; return 1 },
      fail: async (expr) => { log.push(['run', t, expr]); t += HOLD; throw new Error('no page') },
      sleep: async (ms) => { log.push(['sleep', t, ms]); t += ms },
    }
  }
  const traced = ['toplevel', 'devtools.timeline', SAMPLER_CATEGORY]
  {
    const p = page()
    const held = await settleAfterSamplerStart(p.run, p.sleep, traced, { now: p.now })
    check(held === HOLD, `the wait reports how long the page took to answer (${held}, want ${HOLD})`)
    check(p.log.length === 2 && p.log[0][0] === 'run' && p.log[1][0] === 'sleep', `one page round trip, THEN the quiet margin (${JSON.stringify(p.log.map((x) => x[0]))})`)
    check(p.log[1]?.[1] === HOLD && p.log[1]?.[2] === QUIET_MS, 'the margin starts only after the page answered, and is QUIET_MS long')
    check(p.now() >= HOLD + QUIET_MS, 'nothing returns to the caller (the input) before the held work and the margin are over')
    const expr = String(p.log.find((x) => x[0] === 'run')?.[2] || '')
    check((expr.match(/requestAnimationFrame/g) || []).length === 2 && /setTimeout/.test(expr) && /Promise/.test(expr), 'the round trip resolves two frames and a timer later, not at once')
  }
  {
    const p = page()
    const held = await settleAfterSamplerStart(p.run, p.sleep, ['toplevel', 'devtools.timeline'], { now: p.now })
    check(held === null && p.log.length === 0, 'a trace without the V8 sampler does not wait')
  }
  {
    const p = page()
    const held = await settleAfterSamplerStart(p.fail, p.sleep, traced, { now: p.now })
    check(held === HOLD && p.log.some((x) => x[0] === 'sleep' && x[2] === QUIET_MS), 'a page that cannot answer still gets the quiet margin')
  }
  // the rig's own source: each Tracing.start is followed by the wait on its own categories, nothing reaching the page between
  const here = fileURLToPath(new URL('.', import.meta.url))
  let sites = 0
  for (const f of ['rig.mjs', 'interactions.mjs']) {
    const lines = readFileSync(here + f, 'utf8').split('\n')
    check(lines.some((l) => /^import \{ settleAfterSamplerStart \} from '\.\/samplerSettle\.mjs'/.test(l)), `${f} imports the wait`)
    lines.forEach((l, i) => {
      const m = /c\.send\('Tracing\.start'.*includedCategories: (\w+) \}/.exec(l)
      if (!m) return
      sites++
      const next = []
      for (let k = i + 1; k < lines.length && next.length < 3; k++) if (lines[k].trim()) next.push(lines[k].trim())
      const w = next.findIndex((x) => x.startsWith('await settleAfterSamplerStart('))
      check(w >= 0, `${f}:${i + 1} Tracing.start is followed by settleAfterSamplerStart`)
      check(w < 0 || next[w].startsWith(`await settleAfterSamplerStart(run, sleep, ${m[1]})`), `${f}:${i + 1} waits on the categories it traced (${m[1]})`)
      check(next.slice(0, Math.max(0, w)).every((x) => /^await sleep\(\d+\)$/.test(x)), `${f}:${i + 1} nothing reaches the page before the wait`)
    })
  }
  check(sites >= 5, `every Tracing.start site was read (${sites}; rig.mjs has 4, interactions.mjs 1)`)
  console.log(failed ? `samplerSettle: ${failed} FAILED` : `samplerSettle self-check: ok (the input waits for the page's answer and ${QUIET_MS} ms, no wait without the sampler, the margin on a failed answer, all ${sites} Tracing.start sites wait on their own categories)`)
  if (failed) process.exit(1)
}
if (process.argv.includes('--self-check') && process.argv[1] && process.argv[1].endsWith('samplerSettle.mjs')) await selfCheck()
