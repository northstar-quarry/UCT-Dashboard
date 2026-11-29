// THE ONE "IS THIS ON A HIDDEN LAYER?" TEST of the rig, its probes and its checks (2026-11-29, the lead after #3259).
// The app hides a layer in two ways:
//   a kept board's slot: `inert` (+ aria-hidden, the .boardSlotLayer class)
//   a double-buffered chart slot (#3259): NO inert (toggling it restyled both layers' subtrees on every flip), only the
//     .boardSlotLayer class (visibility hidden; CSS-module hashed as `_boardSlotLayer_<hash>`) and aria-hidden on the
//     `[data-db-layer]` element; since 2026-11-29 its class is `.slotLayerHidden` (a clip, no visibility)
// `aria-hidden` counts ONLY on a layer element: charts hold decorative aria-hidden icons that are on screen.
// Every read installs window.__HL (the selector) and window.__inHidden(el) at document start and calls __inHidden:
// an un-installed helper THROWS (a ReferenceError), never silently reads the shadow layer.
export const HIDDEN_LAYER_SELECTOR = '[inert],[data-db-layer][aria-hidden="true"],[class*="boardSlotLayer"],[class*="slotLayerHidden"]'
export const HIDDEN_LAYER_JS = `(()=>{const g=globalThis;g.__HL=${JSON.stringify(HIDDEN_LAYER_SELECTOR)};g.__inHidden=(el)=>!!(el&&el.closest&&el.closest(g.__HL))})()`

// ── self-check: node scripts/proofs/speed-rig/hidden_layer.mjs --self-check ─────────────────────────────────────────
// A dependency-free stand-in DOM (attribute selectors, comma lists, closest/querySelectorAll) and the rig's OWN header
// read, taken from rig.mjs's source: a board whose SHADOW layer comes first and holds another symbol must read the
// FRONT's header, for both kinds of hidden layer; every read site in the rig calls __inHidden, none asks `[inert]`.
async function selfCheck() {
  const { readFileSync } = await import('node:fs')
  const vm = await import('node:vm')
  let failed = 0
  const check = (ok, what) => { if (!ok) { failed++; console.log(`FAILED: ${what}`) } }
  const parse = (sel) => sel.split(',').map((c) => [...c.trim().matchAll(/\[([\w-]+)(?:([*]?=)"([^"]*)")?\]/g)].map((m) => ({ a: m[1], op: m[2] || null, v: m[3] })))
  const matches = (e, sel) => parse(sel).some((parts) => parts.length > 0 && parts.every(({ a, op, v }) => {
    const x = a === 'class' ? e.attrs.class : e.attrs[a]
    if (x === undefined || x === null || x === false) return false
    return op === null ? true : op === '=' ? String(x) === v : String(x).includes(v)
  }))
  const el = (attrs = {}, kids = [], text = '') => {
    const e = { attrs, kids, parent: null, text, isConnected: true }
    e.getAttribute = (k) => (e.attrs[k] ?? null)
    e.closest = (sel) => { for (let n = e; n; n = n.parent) if (matches(n, sel)) return n; return null }
    const all = (sel) => { const out = []; const walk = (n) => { for (const k of n.kids) { if (matches(k, sel)) out.push(k); walk(k) } }; walk(e); return out }
    e.querySelectorAll = all
    e.querySelector = (sel) => all(sel)[0] || null
    Object.defineProperty(e, 'textContent', { get: () => e.text + e.kids.map((k) => k.textContent).join('') })
    for (const k of kids) k.parent = e
    return e
  }
  const header = (sym) => el({ 'data-testid': 'sym-label' }, [], sym)
  const board = (shadowAttrs) => el({}, [el({ 'data-widget-id': 'flip-chart' }, [
    el({ 'data-db-layer': 'shadow', ...shadowAttrs }, [header('BBB')]),
    el({ 'data-db-layer': 'front', class: '_layer_u9nol_12' }, [el({ 'aria-hidden': 'true' }, [el({ class: 'icon' })]), header('AAA')]),
  ])])
  const src = readFileSync(new URL('./rig.mjs', import.meta.url), 'utf8')
  const m = src.match(/const sym = await run\(`(\(\(\)=>\{const W=document\.querySelector\('\[data-widget-id="flip-chart"\]'\)[^`]*)`\)/)
  check(!!m, "rig.mjs's front-header read (const sym = await run(...)) was not found")
  const readJs = m ? new Function('return `' + m[1] + '`')() : 'null'
  const KINDS = {
    'chart slot (no inert: class + aria-hidden, #3259)': { class: '_layer_u9nol_12 _boardSlotLayer_1idwe_4', 'aria-hidden': 'true' },
    'kept board (inert)': { inert: true },
    'chart slot (clip class only, 2026-11-29)': { class: '_layer_u9nol_12 _slotLayerHidden_1idwe_9' },
  }
  for (const [kind, attrs] of Object.entries(KINDS)) {
    const doc = board(attrs)
    const win = { document: doc }
    win.window = win
    vm.createContext(win)
    vm.runInContext(HIDDEN_LAYER_JS, win)
    check(vm.runInContext(readJs, win) === 'AAA', `${kind}: the header read did not read the FRONT's header`)
    // the control: the read with the old [inert]-only test reads the shadow on the chart slot (so the check can fail)
    const old = readJs.replace('!__inHidden(x)', "!x.closest('[inert]')")
    if (!attrs.inert) check(vm.runInContext(old, win) === 'BBB', `${kind}: control: the old [inert] read did not fall on the shadow`)
    // a decorative aria-hidden icon in the FRONT layer is on screen
    const icon = doc.querySelector('[class*="icon"]')
    check(icon && !win.__inHidden(icon), `${kind}: an aria-hidden icon in the front layer read as hidden`)
  }
  // an un-installed helper throws instead of reading the shadow
  { const win = { document: board(KINDS['chart slot (no inert: class + aria-hidden, #3259)']) }; win.window = win; vm.createContext(win)
    let threw = false; try { vm.runInContext(readJs, win) } catch (e) { threw = /__inHidden/.test(String(e)) }
    check(threw, 'a read without the installed helper did not throw') }
  // every read site: no `[inert]` test left in the rig's page code (comments aside), and rig.mjs installs the helper
  for (const f of ['rig.mjs', 'interactions.mjs', 'rig_dates.mjs', 'paint-probe.js']) {
    const code = readFileSync(new URL('./' + f, import.meta.url), 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    check(!/closest\(\s*['"]\[inert\]/.test(code), `${f} still asks closest('[inert]'): use __inHidden (hidden_layer.mjs)`)
  }
  check(/addScriptToEvaluateOnNewDocument', \{ source: HIDDEN_LAYER_JS \}/.test(src), 'rig.mjs does not install HIDDEN_LAYER_JS at document start')
  console.log(failed ? `hidden_layer: ${failed} FAILED` : 'hidden_layer self-check: ok (front header read on both hidden-layer kinds, control falls on the shadow, front icon on screen, un-installed helper throws, no [inert] reads left)')
  if (failed) process.exit(1)
}
if (process.argv.includes('--self-check') && process.argv[1] && process.argv[1].endsWith('hidden_layer.mjs')) await selfCheck()
