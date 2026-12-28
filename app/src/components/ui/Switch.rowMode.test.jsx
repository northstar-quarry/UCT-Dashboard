// app/src/components/ui/Switch.rowMode.test.jsx
//
// ─── ROW MODE IS ADDITIVE: EVERY EXISTING Switch RENDERS WHAT IT RENDERED BEFORE ──────────────────────────────────────
//
// Row mode (`knob={false}`: the caller's children in place of the knob) was added for Chart IQ's area rows. This file is
// the promise that nothing else moved:
//   1. THE ORACLE: `OldSwitch` is Switch as it was before row mode, verbatim. With default props and with every prop an
//      existing caller passes (children included: they were consumed, and still are), the new Switch's outerHTML is the
//      old one's RAW, byte for byte (attribute order included), and the same node.
//   2. THE CALLERS: an AST walk over app/src finds every file that imports components/ui/Switch and every <Switch> it
//      renders. Only Chart IQ's rows may pass `knob`, and only as the literal `false`; no other site passes children, so
//      every other site is on the knob path the oracle covers. Row mode is triggered by the explicit prop, never by
//      children (case `children without knob`).

import { describe, it, expect, afterEach } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from '@babel/parser'
import Switch from './Switch'

afterEach(cleanup)

/** Switch before row mode, verbatim (components/ui/Switch.jsx at 14991950). The oracle. */
function OldSwitch({ checked, className, checkedClassName, knobClassName, type: _type, role: _role, 'aria-checked': _ariaChecked, children: _children, ...rest }) {
  const cls = [className, checked ? checkedClassName : null].filter(Boolean).join(' ')
  return (
    <button type="button" role="switch" aria-checked={checked} className={cls || undefined} {...rest}>
      <span className={knobClassName} />
    </button>
  )
}

const html = (el) => { const { container } = render(el); const h = container.innerHTML; cleanup(); return h }
const node = (h) => { const t = document.createElement('template'); t.innerHTML = h; return t.content.firstChild }

// every prop an existing caller passes (the AST walk below lists them), plus the consumed ones
const EVERY = {
  className: 'c', checkedClassName: 'on', knobClassName: 'k', 'aria-label': 'Logos', title: 'Toggle', id: 'sw1', disabled: true,
  'aria-labelledby': 'l1', 'aria-hidden': true, 'data-testid': 't', 'aria-describedby': 'd1', 'aria-busy': true, value: 'v',
  'data-field': 'f', 'data-keep-path': '1', 'data-stat-menu-row': '1', onClick: () => {}, type: 'submit', role: 'checkbox',
  'aria-checked': 'mixed', 'aria-invalid': true,
}
// (three sites spread an object into <Switch>: WidgetThemeSection's `sw` = className/checkedClassName/knobClassName, and
// RoutineEditorSheet's `errProps` = aria-invalid/aria-describedby; neither carries `knob`)
const CASES = {
  'default props': {},
  'checked false': { checked: false },
  'checked true': { checked: true },
  'every prop, off': { ...EVERY, checked: false },
  'every prop, on': { ...EVERY, checked: true },
  'children without knob (consumed, never row mode)': { checked: true, knobClassName: 'k', children: <b>row text</b> },
  'knob={true} with children': { checked: true, knob: true, knobClassName: 'k', children: <b>row text</b> },
}

describe('existing callers: RAW byte-identical to the Switch before row mode', () => {
  for (const [name, props] of Object.entries(CASES)) {
    it(name, () => {
      const { knob: _k, ...old } = props
      const before = html(<OldSwitch {...old} />)
      const after = html(<Switch {...props} />)
      expect(after).toBe(before)
      expect(node(after).isEqualNode(node(before))).toBe(true)
    })
  }
  it('row mode renders the children in place of the knob, with the same semantics', () => {
    const h = html(<Switch knob={false} checked className="row" checkedClassName="on" knobClassName="k"><span>name</span></Switch>)
    expect(h).toBe('<button type="button" role="switch" aria-checked="true" class="row on"><span>name</span></button>')
  })
  it('only the literal false selects row mode', () => {
    for (const k of [undefined, true, 0, null, '', 'false']) {
      expect(html(<Switch knob={k} knobClassName="k"><i>x</i></Switch>)).toBe(html(<OldSwitch knobClassName="k" />))
    }
  })
})

// ── the callers, by an AST walk (never a typed list) ──────────────────────────────────────────────────────────────────
const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SWITCH = path.join(SRC, 'components', 'ui', 'Switch.jsx')

function walkFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walkFiles(p, out)
    else if (/\.(jsx?|tsx?)$/.test(e.name) && !/\.test\.|\.spec\./.test(e.name)) out.push(p)
  }
  return out
}

function switchSites() {
  const sites = []
  for (const file of walkFiles(SRC)) {
    const text = fs.readFileSync(file, 'utf8')
    if (!text.includes('Switch')) continue
    let ast
    try { ast = parse(text, { sourceType: 'module', plugins: ['jsx', 'typescript'] }) } catch { continue }
    const locals = new Set()
    for (const n of ast.program.body) {
      if (n.type !== 'ImportDeclaration' || !n.source.value.startsWith('.')) continue
      if (path.resolve(path.dirname(file), n.source.value).replace(/\.jsx$/, '') !== SWITCH.replace(/\.jsx$/, '')) continue
      for (const s of n.specifiers) if (s.type === 'ImportDefaultSpecifier') locals.add(s.local.name)
    }
    if (!locals.size) continue
    const visit = (x) => {
      if (!x || typeof x !== 'object') return
      if (Array.isArray(x)) { x.forEach(visit); return }
      if (x.type === 'JSXElement' && x.openingElement.name.type === 'JSXIdentifier' && locals.has(x.openingElement.name.name)) {
        const attrs = x.openingElement.attributes
        const knob = attrs.find((a) => a.type === 'JSXAttribute' && a.name.name === 'knob')
        sites.push({
          file: path.relative(SRC, file).split(path.sep).join('/'), line: x.loc.start.line,
          props: attrs.map((a) => (a.type === 'JSXAttribute' ? a.name.name.name || a.name.name : '...spread')),
          knob: knob ? (knob.value?.expression?.type === 'BooleanLiteral' ? knob.value.expression.value : 'non-literal') : undefined,
          children: x.children.some((c) => !(c.type === 'JSXText' && !c.value.trim())),
        })
      }
      for (const k of Object.keys(x)) if (k !== 'loc' && k !== 'start' && k !== 'end') visit(x[k])
    }
    visit(ast.program)
  }
  return sites
}

describe('every <Switch> in app/src is on the knob path the oracle covers, except the rows that say so', () => {
  const sites = switchSites()
  it('control: the walk finds a known caller (the Watchlist settings panel)', () => {
    expect(sites.some((s) => s.file === 'pages/watchlist/WatchlistSettingsPanel.jsx')).toBe(true)
  })
  // (2026-12-28) + the alert settings window's check rows (alerts2/AlertSettingsHost.jsx Toggle), moved onto the primitive.
  it('only Chart IQ\'s area rows, the settings panel\'s eye and the alert settings rows pass `knob` or children, and they pass knob={false} literally', () => {
    const rows = sites.filter((s) => s.knob !== undefined || s.children)
    expect(rows.map((s) => [s.file, s.knob, s.children]).sort()).toEqual([['alerts2/AlertSettingsHost.jsx', false, true], ['components/chart/DrawnThings.jsx', false, true], ['components/chart/chartIq/ChartIqPanel.jsx', false, true]])
  })
  it('every prop a knob-path site passes is in the oracle\'s every-prop case', () => {
    const covered = new Set([...Object.keys(EVERY), 'checked', 'key'])
    const seen = new Set(sites.filter((s) => s.knob === undefined).flatMap((s) => s.props))
    seen.delete('...spread')
    expect([...seen].filter((p) => !covered.has(p))).toEqual([])
  })
})
