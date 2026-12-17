// ⭐⭐ THE CHART MUST NOT ACT ON A KEY WHILE A DIALOG IS OPEN.
//
// ⚰️ THE BUG THIS EXISTS FOR, MEASURED IN PRODUCTION 2026-08-10: with the
// New-formula builder open, text typed at the dialog landed in the CHART'S TICKER
// BOX. A screenshot caught the builder rendered on top and `SMA(CLOSE,` sitting in
// the symbol search behind it.
//
// ⛔ AND THE DIALOG'S OWN FOCUS TRAP CANNOT FIX IT, which is why the guard lives
// on the chart side. `StockChart`'s shortcut listener is on `document` — it fires
// wherever focus is — and `SymbolSearch` deliberately hands focus BACK to the
// chart pane when its dropdown closes. Both were guarding on "is the target an
// input?", and a dialog is full of buttons, labels and panels that are none of
// INPUT/TEXTAREA/SELECT.
//
// This file pins the helper. The two CALL SITES are pinned by an AST check below,
// because a helper nobody calls is the shape of every feature this repo has
// shipped green and unreachable.

import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { isModalOpen, modalOpenStats, __resetModalOpenForTests } from './modalOpen.js'
import { stripComments } from '../components/chart/engine/__tests__/sourceScan'

afterEach(() => { document.body.innerHTML = '' })

describe('isModalOpen', () => {
  it('is false on a bare page — the control', () => {
    // ⛔ Without this, a helper hard-wired to `true` would pass every case below
    // and silently kill every chart hotkey in the product.
    expect(isModalOpen()).toBe(false)
    expect(isModalOpen(document.body)).toBe(false)
  })

  it('sees each spelling a dialog in this app can use', () => {
    for (const html of [
      '<div role="dialog">x</div>',
      '<div aria-modal="true">x</div>',
      '<dialog open>x</dialog>',
    ]) {
      document.body.innerHTML = html
      expect(isModalOpen(), html).toBe(true)
      document.body.innerHTML = ''
    }
  })

  it('is true for a target INSIDE a dialog', () => {
    document.body.innerHTML = '<div role="dialog"><button id="b">go</button></div>'
    expect(isModalOpen(document.getElementById('b'))).toBe(true)
  })

  it('🔴 is true for a target OUTSIDE the dialog while one is open', () => {
    // ⭐ THE ACTUAL BUG SHAPE. The chart pane is outside the dialog and still had
    // focus, so the event target was the chart — not the dialog. A guard that only
    // asked "is the target inside a dialog?" would have missed the whole thing.
    document.body.innerHTML = '<div id="chart" tabindex="0"></div><div role="dialog">x</div>'
    expect(isModalOpen(document.getElementById('chart'))).toBe(true)
  })

  it('a read-only card the chart click itself opened does not hold the keys off; a dialog beside it still does', () => {
    document.body.innerHTML = '<div id="chart" tabindex="0"></div><div role="dialog" data-chart-keys-through=""><button id="x">x</button></div>'
    expect(isModalOpen(document.getElementById('chart'))).toBe(false)
    expect(isModalOpen(document.getElementById('x')), 'its own close button included').toBe(false)
    document.body.innerHTML += '<div role="dialog">x</div>'
    expect(isModalOpen(document.getElementById('chart'))).toBe(true)
  })

  it('⛔ the opt-out is the earnings card\'s alone: nothing with an input or a question may carry it', () => {
    const root = path.resolve(process.cwd(), 'src')
    const users = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (!/\.jsx?$/.test(entry.name) || /\.test\.jsx?$/.test(entry.name)) continue
        if (stripComments(fs.readFileSync(full, 'utf8')).includes('data-chart-keys-through')) users.push(path.relative(root, full).split(path.sep).join('/'))
      }
    }
    walk(root)
    expect(users.sort()).toEqual(['components/chart/EarningsMarkerPopover.jsx', 'utils/modalOpen.js'])
  })

  it('goes back to false when the dialog closes', () => {
    document.body.innerHTML = '<div role="dialog">x</div>'
    expect(isModalOpen()).toBe(true)
    document.body.innerHTML = ''
    expect(isModalOpen()).toBe(false)
  })
})

describe('🔴 every chart key handler actually CONSULTS it', () => {
  // ⛔ DERIVED FROM THE SOURCE, not asserted about behaviour in a mock. A unit
  // test of the helper stays green while the guard is deleted from either call
  // site — which is exactly how this bug shipped in the first place.
  const read = (rel) =>
    fs.readFileSync(path.resolve(process.cwd(), 'src', rel), 'utf8')

  const SITES = {
    'components/StockChart.jsx': 'the document-level shortcut listener',
    'components/chart/pane/ChartPane.jsx': 'the pane type-to-search handler',
    // ⚰️ ADDED 2026-08-14 — the third one, found by MEASUREMENT and not by this
    // list. With the MACD settings dialog open on production and focus on its
    // panel, typing `t` armed the Trendline tool and `AAPL` armed the Pitchfork:
    // the overlay binds `window` keydown and was still testing only
    // INPUT/TEXTAREA. The 2026-08-10 fix enumerated two sites BY HAND and the
    // hand-written list is what missed this — hence the derived census below.
    'components/chart/ChartDrawingOverlay.jsx': 'the window-level drawing-tool shortcuts',
  }

  for (const [rel, what] of Object.entries(SITES)) {
    it(`${rel} imports and calls it — ${what}`, () => {
      const src = read(rel)
      expect(src, `${rel} lost the import`).toMatch(/import\s+isModalOpen\s+from/)
      expect(src, `${rel} imports it and never calls it`)
        .toMatch(/if\s*\(\s*isModalOpen\s*\(/)
    })
  }

  // ⚡ (2026-12-02) THE ONLY THING ALLOWED IN FRONT OF THE QUESTION is a key the handler does nothing with. The question is
  // a query over the whole page; a list walk's arrow asked it once per chart per press (~4 ms of a ~30 ms key task at 4x).
  // Each early exit below is the handler's own no-op for that key, and nothing else may come between it and the guard.
  const ARROWS = "e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight'"
  // ⚡ (2026-12-17) ...and a key typed into a field (INPUT / TEXTAREA / SELECT / contentEditable), which the handler leaves anyway:
  // the search's Enter takes its dialog's role away (SymbolSearch submit), the kept answer is forgotten, and the question asked
  // the whole page in the task of every typed Enter (1.7-2.5 ms at ~4x, before its paint)
  const INPUT_EXIT = "const target = e.target if (target) { const tag = target.tagName if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return if (target.isContentEditable) return }"
  const PANE_INPUT_EXIT = "const tgt = e.target if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return"
  const EARLY_EXITS = {
    'components/StockChart.jsx': `if (chartNeverBindsKey(e)) return ${INPUT_EXIT}`,
    'components/chart/ChartDrawingOverlay.jsx': `if (!selectedId && (${ARROWS})) return`,
    'components/chart/pane/ChartPane.jsx': PANE_INPUT_EXIT,
  }
  const squash = (t) => t.replace(/\s+/g, ' ')
  for (const [rel, exit] of Object.entries(EARLY_EXITS)) {
    it(`${rel}: the no-op key leaves immediately before the modal question, and the question is still asked once`, () => {
      const src = squash(stripComments(read(rel)))
      expect(src.includes(`${exit} if (isModalOpen(e.target)) return`), `${rel}: the early exit is gone, moved, or something now sits between it and the guard`).toBe(true)
      expect(src.split('isModalOpen(').length - 1, `${rel}: the guard is called more or fewer times than once`).toBe(1)
    })
  }
  it("the overlay's early exit is the arrow branch's own no-op: with nothing selected that branch only returns", () => {
    const src = squash(stripComments(read('components/chart/ChartDrawingOverlay.jsx')))
    const open = `if (${ARROWS}) {`
    const at = src.indexOf(open)
    expect(at).toBeGreaterThan(0)
    const end = src.indexOf('const tool = matchOverlayTool(e)', at)
    const branch = src.slice(at + open.length, end).trim()
    // everything the branch does sits under `if (selectedId && ...)`, and it ends in a bare return
    expect(branch.startsWith("if (selectedId && (activeTool === 'cursor' || !activeTool)) {")).toBe(true)
    expect(branch.endsWith('} return }')).toBe(true)
    // and no other branch of the handler, from the guard down to it, names an arrow key
    const guard = src.indexOf('if (isModalOpen(e.target)) return')
    expect(guard).toBeGreaterThan(0)
    expect(guard).toBeLessThan(at)
    expect(/Arrow(Up|Down|Left|Right)/.test(src.slice(guard, at)), 'another branch reads an arrow key: the early exit would skip it').toBe(false)
  })

  it('⛔ THE CONTROL — the probe can tell a file that does NOT call it', () => {
    // Without this, the assertions above would pass on a regex that matched
    // anything at all.
    const src = read('utils/modalOpen.js')
    expect(/import\s+isModalOpen\s+from/.test(src)).toBe(false)
  })

  // ─── THE CENSUS ───────────────────────────────────────────────────────────
  //
  // ⭐ THE LIST IS DERIVED, NOT TYPED. A hand-written roster of call sites is
  // what let `ChartDrawingOverlay` keep leaking for four days after the guard
  // shipped, so this walks the chart tree, finds every file that registers a
  // `window`/`document` keydown listener, and requires each one to be classified.
  // A new global handler added tomorrow fails HERE, by name, until someone
  // decides which kind it is.
  const GLOBAL_KEYDOWN = /(?:window|document)\.addEventListener\(\s*['"]keydown['"]/

  /** Handlers that BELONG to the surface that renders them — a dialog's own
   *  Escape, a popover's own arrow keys. These must keep firing while that
   *  surface is open, so consulting `isModalOpen` would break them. */
  const MODAL_OWNED = {
    'components/chart/ChartContextMenu.jsx': "the context menu's own Escape",
    'components/chart/ChartSettingsModal.jsx': "the settings modal's own Escape",
    'components/chart/ChartThemesModal.jsx': "the themes gallery's own Escape",
    'components/chart/EarningsMarkerPopover.jsx': "the popover's own dismissal",
    // ⭐ SAME CLASS AS THE POPOVER ABOVE, AND VERIFIED RATHER THAN ASSUMED: its
    // effect opens with `if (!open) return`, so the listener EXISTS only while
    // its own panel does, and all it does is close that panel. It cannot reach a
    // keystroke meant for anything else. (Classified 2026-08-29 — it arrived with
    // the Drawing Boards ship at `b9c86d55a` and this rail caught it, which is
    // exactly the rail working: a new global keydown must be reasoned about, not
    // waved through.)
    'components/chart/BoardsToolButton.jsx':
      "the boards popover's own Escape, registered only while it is open",
    'components/chart/KeyboardHelpOverlay.jsx': "the shortcut sheet's own Escape",
    // Same class as BoardsToolButton: the effect opens with `if (!open) return`, so the listener exists only while the
    // Chart IQ panel is open, and all it does is close that panel. (Classified 2026-12-07 with the v6 panel.)
    'components/chart/chartIq/ChartIqPanel.jsx': "the Chart IQ panel's own Escape, registered only while it is open",
    // Same class: the click-to-pin mark card's effect opens with `if (!id) return`, so the listener exists only while a card
    // is pinned; it acts on Escape alone, yields to a modal layer above (modalLayerOpen), and only closes the card.
    // (Classified 2026-12-08 with the mark card, roadmap items 8/9.)
    'components/chart/chartIq/ChartIqMarkCard.jsx': "the pinned mark card's own Escape, registered only while a card is pinned",
    'components/chart/SymbolSearch.jsx': "the ticker box's own dropdown navigation",
    'components/chart/PatternSidePanel.jsx': "the side panel's own Escape",
    // ⭐ NARROWER THAN `isModalOpen`, NOT LOOSER. This one claims Escape only
    // while a completion popup is open AND `view.dom.contains(e.target)` — so it
    // can only ever answer for keystrokes already inside its own editor, which is
    // itself inside the builder sheet. It runs at WINDOW capture because
    // `mobile/Sheet.jsx` answers Escape at DOCUMENT capture and would otherwise
    // close the sheet out from under an open popup; consulting `isModalOpen` here
    // would be backwards (a dialog IS open — this editor's).
    'components/chart/builder/editor/CodeEditor.jsx':
      "the formula editor's own Escape, claimed only while its completion popup is open",
  }

  /** Listeners that only READ A KEY'S TIMING to schedule work, and never change what
   *  the key does. The rail exists to keep the chart from ACTING on a key typed at a
   *  dialog; these do not act on keys at all, so `isModalOpen` would buy nothing there
   *  and would change only WHEN their work leaves (a perf regression, not a guard).
   *  ⛔ NOT TAKEN ON TRUST: each entry must pass `readsKeyTimingOnly` below, which reads
   *  the code (never the prose) and fails a listener that is not passive (so it could
   *  cancel the key), anything that stops or cancels an event, and a component (which
   *  could draw, arm a tool or type into a box). (Classified 2026-11-17: serverCompute
   *  arrived with 67ba803940 and this rail caught it.) */
  const TIMING_OBSERVERS = {
    'components/chart/engine/serverCompute.js':
      "the RS lane's walk-key cadence: a held ArrowUp/ArrowDown's release sends the landing "
      + "chart's held ask now, instead of when its hold (500 ms at most) would have sent it",
  }

  // Every key listener a file registers, on any target, whatever the handler's shape.
  const ANY_KEY_LISTENER = /\.addEventListener\(\s*['"]key(?:down|up|press)['"]/g
  // The one shape the observer check accepts: a named handler and an options object that
  // says `passive: true`. A listener in any other shape (an inline arrow, no options, an
  // options variable the probe cannot read) is counted above and not here, and fails.
  const PASSIVE_KEY_LISTENER =
    /\.addEventListener\(\s*['"]key(?:down|up|press)['"]\s*,\s*[\w$.]+\s*,\s*\{[^{}]*\bpassive\s*:\s*true\b[^{}]*\}\s*\)/g

  /** Does this SOURCE only read key timing? Code, never prose: the comments are stripped. */
  function readsKeyTimingOnly(src) {
    const code = stripComments(src)
    const all = (code.match(ANY_KEY_LISTENER) || []).length
    if (!all) return { ok: false, why: 'registers no key listener' }
    const passive = (code.match(PASSIVE_KEY_LISTENER) || []).length
    if (passive !== all) return { ok: false, why: `${all - passive} of ${all} key listener(s) not provably passive` }
    if (/\.(?:preventDefault|stopPropagation|stopImmediatePropagation)\s*\(/.test(code)) {
      return { ok: false, why: 'cancels or stops an event' }
    }
    if (/\bfrom\s+['"]react(?:-dom)?(?:\/[\w-]+)?['"]/.test(code)) return { ok: false, why: 'is a component' }
    return { ok: true, why: '' }
  }

  for (const [rel, what] of Object.entries(TIMING_OBSERVERS)) {
    it(`${rel} only reads key timing — ${what}`, () => {
      const v = readsKeyTimingOnly(read(rel))
      expect(v.ok, `${rel}: ${v.why}`).toBe(true)
      // A stale entry would wave through whatever the file grows next.
      expect(chartFilesWithAGlobalKeydown(), `${rel} no longer registers a global keydown`).toContain(rel)
    })
  }

  it('⛔ THE CONTROL — the observer check catches a real handler, clause by clause', () => {
    // Real key handlers in this tree: each ACTS on keys, and the check must say so.
    for (const rel of ['components/chart/ChartDrawingOverlay.jsx', 'components/StockChart.jsx']) {
      expect(readsKeyTimingOnly(read(rel)).ok, `${rel} passed as a timing observer`).toBe(false)
    }
    // Each clause can fire on its own, and the prose cannot satisfy or trip it.
    const ok = "const f = (e) => { last = e.key }\nwindow.addEventListener('keydown', f, { capture: true, passive: true })\n"
    expect(readsKeyTimingOnly(ok).ok).toBe(true)
    expect(readsKeyTimingOnly(ok + '// e.preventDefault() is never called here\n').ok).toBe(true)
    expect(readsKeyTimingOnly(ok.replace('passive: true', 'passive: false')).ok).toBe(false)
    expect(readsKeyTimingOnly(ok + "window.addEventListener('keyup', (e) => { last = e.key })\n").ok).toBe(false)
    expect(readsKeyTimingOnly(ok.replace('last = e.key', 'e.stopPropagation()')).ok).toBe(false)
    expect(readsKeyTimingOnly("import { useEffect } from 'react'\n" + ok).ok).toBe(false)
    expect(readsKeyTimingOnly('const nothing = 1\n').ok).toBe(false)
  })

  function chartFilesWithAGlobalKeydown() {
    const root = path.resolve(process.cwd(), 'src')
    const out = []
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) { walk(full); continue }
        if (!/\.(jsx|js)$/.test(entry.name)) continue
        if (/\.test\.(jsx|js)$/.test(entry.name)) continue
        if (!GLOBAL_KEYDOWN.test(fs.readFileSync(full, 'utf8'))) continue
        out.push(path.relative(root, full).split(path.sep).join('/'))
      }
    }
    walk(path.join(root, 'components', 'chart'))
    const stockChart = path.join(root, 'components', 'StockChart.jsx')
    if (GLOBAL_KEYDOWN.test(fs.readFileSync(stockChart, 'utf8'))) out.push('components/StockChart.jsx')
    return out.sort()
  }

  it('the census finds the handlers it exists to police — the control', () => {
    // Without this, a walker that silently found nothing would pass the
    // classification assertion below on an empty set.
    const found = chartFilesWithAGlobalKeydown()
    expect(found.length).toBeGreaterThan(4)
    expect(found).toContain('components/chart/ChartDrawingOverlay.jsx')
    expect(found).toContain('components/StockChart.jsx')
  })

  it('🔴 every chart file with a global keydown is guarded, modal-owned, or a timing observer', () => {
    const unclassified = chartFilesWithAGlobalKeydown()
      .filter(rel => !(rel in SITES) && !(rel in MODAL_OWNED) && !(rel in TIMING_OBSERVERS))
    expect(unclassified, 'a chart key handler nobody has classified — it either has to '
      + 'consult isModalOpen (add it to SITES), belong to the surface that renders it '
      + '(add it to MODAL_OWNED, with the reason), or only read the key\'s timing (add it '
      + 'to TIMING_OBSERVERS, with the reason; readsKeyTimingOnly must pass)').toEqual([])
  })
})

// ⚡ (2026-12-13, rig v2p-20261214T0333Z: 2.3 ms of whole-document queries from every chart's keydown on a typed switch)
// THE ANSWER IS KEPT WHILE NOTHING THAT COULD CHANGE IT HAPPENED (a MutationObserver on the document), and it is never
// stale, not even within the task that opened the dialog.
describe('isModalOpen keeps its answer until something that could change it happens', () => {
  beforeEach(() => { document.body.innerHTML = ''; __resetModalOpenForTests() })
  afterEach(() => { vi.unstubAllGlobals(); __resetModalOpenForTests() })

  it('K1 every chart asking on every key asks the page once while no dialog comes or goes', () => {
    document.body.innerHTML = '<div id="chart" tabindex="0"></div>'
    for (let i = 0; i < 8; i++) expect(isModalOpen(document.getElementById('chart'))).toBe(false)
    // what a switch does to the page: a row added, its text and its class changed
    const row = document.createElement('div')
    row.className = 'row'
    row.innerHTML = '<span>NVDA</span><b>+1.2%</b>'
    document.body.appendChild(row)
    row.firstChild.textContent = 'AMD'
    row.setAttribute('class', 'row active')
    for (let i = 0; i < 8; i++) expect(isModalOpen(document.getElementById('chart'))).toBe(false)
    expect(modalOpenStats().asked).toBe(1)
  })

  it('K2 never stale in the same task: each way a dialog comes or goes is answered at once', () => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const seq = []
    const ask = (why) => seq.push([why, isModalOpen()])
    ask('bare page')
    const wrap = document.createElement('section')
    wrap.innerHTML = '<div><div role="dialog">x</div></div>'
    document.body.appendChild(wrap); ask('a dialog nested in an added subtree')
    document.body.appendChild(document.createElement('p')); ask('another element added while one is open')
    wrap.remove(); ask('its subtree removed')
    host.setAttribute('aria-modal', 'true'); ask('aria-modal set on a present element')
    host.removeAttribute('aria-modal'); ask('aria-modal removed')
    const d = document.createElement('dialog')
    document.body.appendChild(d); ask('a closed <dialog> added')
    d.setAttribute('open', ''); ask('the <dialog> opened')
    d.removeAttribute('open'); ask('the <dialog> closed')
    host.setAttribute('role', 'dialog'); ask('role=dialog set')
    host.setAttribute('data-chart-keys-through', ''); ask('the opt-out set')
    host.removeAttribute('data-chart-keys-through'); ask('the opt-out removed')
    document.body.innerHTML = ''; ask('the page emptied')
    expect(seq).toEqual([
      ['bare page', false],
      ['a dialog nested in an added subtree', true],
      ['another element added while one is open', true],
      ['its subtree removed', false],
      ['aria-modal set on a present element', true],
      ['aria-modal removed', false],
      ['a closed <dialog> added', false],
      ['the <dialog> opened', true],
      ['the <dialog> closed', false],
      ['role=dialog set', true],
      ['the opt-out set', false],
      ['the opt-out removed', true],
      ['the page emptied', false],
    ])
  })

  it('K3 ...and the same after the observer has been told (a later task)', async () => {
    const later = () => new Promise((r) => setTimeout(r, 0))
    expect(isModalOpen()).toBe(false)
    document.body.innerHTML = '<div role="dialog">x</div>'
    await later()
    expect(isModalOpen()).toBe(true)
    document.body.innerHTML = '<div>y</div>'
    await later()
    expect(isModalOpen()).toBe(false)
    const asked = modalOpenStats().asked
    await later()
    expect(isModalOpen()).toBe(false)
    expect(modalOpenStats().asked, 'NON-VACUITY: an unchanged page is not asked again').toBe(asked)
  })

  it('K4 no MutationObserver on the page: it is asked every time, as before', () => {
    vi.stubGlobal('MutationObserver', undefined)
    __resetModalOpenForTests()
    expect(isModalOpen()).toBe(false)
    expect(isModalOpen()).toBe(false)
    document.body.innerHTML = '<div role="dialog">x</div>'
    expect(isModalOpen()).toBe(true)
    expect(modalOpenStats().asked).toBe(3)
  })
})
