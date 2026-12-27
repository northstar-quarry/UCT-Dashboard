/** ⭐⭐⭐ ENGINE 154 — EVERY SYMBOL AND TIMEFRAME A REQUEST CAN ASK FOR, READ OFF THE SCRIPT.
 *
 *  Pine v6 lets a request take its symbol or its timeframe from a list as a loop walks it:
 *
 *      for tf in array.from("W", "M", "3M")
 *          out.push(request.security(syminfo.tickerid, tf, ta.ema(close, 20)))
 *
 *  Which bars are read still has to be known before the run, and it is: the script writes every text the list can hold. So the
 *  request is one request for each of those, and the loop picks among them (`pineRuntimeFrontend.js::requestAmong`).
 *
 *  MEASURED ON TRADINGVIEW (NYSE:RDDT 1D from its listing, `hist-check-596` … `-600`): a request in a loop reads what the same
 *  request written out for that timeframe reads, on every bar, whatever passes ran before it, whether or not the loop reached it
 *  on the bars before. What a pass keeps in the CHART's run (`ta.ema(r, 3)`, `r[1]`, a `var`) is shared by the passes, as it is
 *  for any value of a loop: nothing about a request changes that, so nothing here does.
 *
 *  This file only answers "which": the set of texts, as nodes, or `null` where one cannot be read. ⛔ It may hold a text no bar
 *  asks for (the choice is made on the bar, by the text itself); it may never lack one. So a list is followed through every line
 *  that names it, and any use not known to leave its contents alone is `null`. */

/** A request list longer than this is refused as before. TradingView's own limit is 40 requests a script (64 on its largest plan). */
export const REQUEST_CHOICES_MAX = 64

const LIST_READS = new Set(['get', 'size', 'first', 'last', 'includes', 'indexof', 'lastindexof', 'join', 'copy', 'slice', 'pop', 'shift',
  'remove', 'clear', 'reverse', 'sort'])
/** which argument of a writing method is the element (counted after the list itself) */
const LIST_WRITES = new Map([['push', 0], ['unshift', 0], ['set', 1], ['insert', 1], ['fill', 0]])

const punct = (t, v) => !!t && t.kind === 'punct' && t.value === v
const word = (t, v) => !!t && t.kind === 'ident' && (v === undefined || t.value === v)
const opens = (t) => punct(t, '(') || punct(t, '[')
const closes = (t) => punct(t, ')') || punct(t, ']')
const valueOf = (a) => (a && a.value && typeof a.value === 'object' && !a.type ? a.value : a)
const at = (n) => (n && n.tok && Number.isFinite(n.tok.index) ? n.tok.index : null)

/** `stmts`: the script's lines (`{header, sub}`); `parse`: the tokens of one expression as a node (it may throw); `fieldsOf`: the fields of a
 *  type of the script's, in order, as `{name, otherwise}` (the default's tokens), or null; `settled`: a test settled before
 *  the first bar as true / false, else null; `textOf`: the text a node is on every bar, or null; `answerOf`: the
 *  one text a call of the script's own function gives for the whole run (`nextUp()`, an `if` chain on `timeframe.period`), as a node, or null;
 *  `elementOf`: the element `tfs.get(0)` is on every bar, of a list no line changes, as a node, or null. */
export function makeRequestChoices({ stmts, parse, fieldsOf, settled = () => null, textOf = () => null, answerOf = () => null,
  elementOf = () => null }) {
  const read = (toks) => { try { return toks && toks.length ? parse(toks) : null } catch { return null } }
  const topOf = (h, test) => {
    let depth = 0
    for (let i = 0; i < h.length; i += 1) {
      if (closes(h[i])) depth -= 1
      if (depth === 0 && test(h[i], i)) return i
      if (opens(h[i])) depth += 1
    }
    return -1
  }
  const split = (toks) => {
    const out = [[]]
    let depth = 0
    for (const t of toks) {
      if (opens(t)) depth += 1
      if (closes(t)) depth -= 1
      if (depth === 0 && punct(t, ',')) out.push([])
      else out[out.length - 1].push(t)
    }
    return out.filter((p) => p.length)
  }
  /** `f(a, b = 1) => …`: its name, its parameters and where its value starts */
  const functionOf = (st) => {
    const h = st.header || []
    const k = word(h[0], 'export') || word(h[0], 'method') ? (word(h[1], 'method') ? 2 : 1) : 0
    const arrow = topOf(h, (t) => punct(t, '=>'))
    if (!word(h[k]) || !punct(h[k + 1], '(') || arrow < k + 2) return null
    const params = split(h.slice(k + 2, arrow - 1)).map((p) => {
      const eq = p.findIndex((t) => punct(t, '='))
      return { name: String((p[(eq < 0 ? p.length : eq) - 1] || {}).value), otherwise: eq < 0 ? null : p.slice(eq + 1) }
    })
    return { name: String(h[k].value), params, value: h.slice(arrow + 1), st }
  }
  const functions = new Map()
  for (const st of stmts) {
    const fn = functionOf(st)
    // (two of one name are told apart by what they are handed, which is not read here)
    if (fn) functions.set(fn.name, functions.has(fn.name) ? null : fn)
  }
  const everyLine = (visit) => {
    const walk = (list) => { for (const st of list || []) { visit(st); walk(st.sub) } }
    walk(stmts)
  }
  const endOf = (st) => Math.max(...(st.header || []).map((t) => t.index), ...(st.sub || []).map(endOf), -1)
  /** the lines a token stands in, from the outermost: `[list, i]` */
  const linesTo = (index) => {
    const above = []
    let list = stmts
    while (list && list.length) {
      const i = list.findIndex((st) => st.header && st.header.length && st.header[0].index <= index && index <= endOf(st))
      if (i < 0) break
      above.push([list, i])
      if (list[i].header.some((t) => t.index === index)) break
      list = list[i].sub
    }
    return above
  }
  /** `… name = value`: where the `=` stands in a line that declares `name`, or -1 */
  const declaredAt = (h, name) => {
    const eq = topOf(h, (t) => punct(t, '='))
    return eq > 0 && word(h[eq - 1], name) && !h.slice(0, eq).some((t) => punct(t, '=>') || punct(t, '(')) ? eq : -1
  }
  /** What `name` is where the token `index` stands. */
  const meaningOf = (name, index) => {
    const above = linesTo(index)
    for (let d = above.length - 1; d >= 0; d -= 1) {
      const [list, i] = above[d]
      for (let k = i; k >= 0; k -= 1) {
        const h = list[k].header || []
        const eq = declaredAt(h, name)
        // (a line does not read the name it declares)
        if (eq > 0 && !(k === i && h.some((t) => t.index === index))) {
          return { kind: 'value', toks: h.slice(eq + 1), list, k, from: h[eq - 1].index, within: d > 0 ? above[d - 1][0][above[d - 1][1]] : null }
        }
        if (punct(h[0], '[') && h.slice(1, topOf(h, (t) => punct(t, '='))).some((t) => word(t, name))) return null
      }
      const st = list[i]
      const h = st.header || []
      const inside = !h.some((t) => t.index === index)
      const loop = topOf(h, (t) => word(t, 'for'))
      if (inside && loop >= 0) {
        const of = h.findIndex((t) => word(t, 'in'))
        if (of > 0) {
          if (word(h[of - 1], name)) return { kind: 'item', toks: h.slice(of + 1) }
          if (punct(h[of - 1], ']') && word(h[of - 2], name)) return { kind: 'item', toks: h.slice(of + 1) }
          if (h.slice(loop, of).some((t) => word(t, name))) return null
        } else if (word(h[loop + 1], name)) return null
      }
      const fn = functionOf(st)
      if (fn) {
        const p = fn.params.findIndex((x) => x.name === name)
        if (p >= 0) return { kind: 'param', fn, p }
      }
    }
    return null
  }
  /** every call of a function of the script's: what it hands parameter `p`, as tokens */
  const handedTo = (fn, p) => {
    const out = []
    let known = true
    everyLine((st) => {
      const h = st.header || []
      h.forEach((t, i) => {
        if (!word(t)) return
        // (`x.f(…)`: a method, whose first argument stands before the dot)
        if (String(t.value).endsWith(`.${fn.name}`)) { known = false; return }
        if (t.value !== fn.name) return
        if (!punct(h[i + 1], '(')) { if (!(st === fn.st)) known = false; return }
        let depth = 0
        let e = i + 1
        for (; e < h.length; e += 1) {
          if (opens(h[e])) depth += 1
          if (closes(h[e]) && (depth -= 1) === 0) break
        }
        if (st === fn.st && punct(h[e + 1], '=>')) return
        const parts = split(h.slice(i + 2, e))
        const named = parts.find((x) => word(x[0], fn.params[p].name) && punct(x[1], '='))
        const given = named ? named.slice(2) : parts[p] && !(word(parts[p][0]) && punct(parts[p][1], '=')) ? parts[p] : fn.params[p].otherwise
        if (!given) known = false
        else out.push(given)
      })
    })
    return known && out.length ? out : null
  }

  const union = (parts) => (parts.every((x) => x !== null) ? parts.flat() : null)
  const asking = new Set()
  let listed = false   // was a list read on the way?
  /** (a value asked for while it is being read is one of its own: nothing to add) */
  const once = (key, f) => {
    if (asking.has(key)) return []
    asking.add(key)
    try { return f() } finally { asking.delete(key) }
  }
  const readAll = (toksList, f) => union(toksList.map((toks) => { const n = read(toks); return n ? f(n) : null }))

  /** a test the settings and the chart fix before the first bar, as true / false, else null. ⛔ Asked of the script's top level, so not of a
   *  test that reads a name of a function or a block. */
  const fixed = (test) => {
    // ⭐ (2026-12-27) `last and tf == 'D'` is fixed where `last` is a setting that is off, whatever a function's own name in it is (`hist-check-926`)
    if (test && test.type === 'binary' && (test.op === 'and' || test.op === 'or')) {
      const halves = [fixed(test.left), fixed(test.right)]
      const decides = test.op === 'or'
      return halves.includes(decides) ? decides : halves.includes(null) ? null : !decides
    }
    let ours = true
    // (a name is read as the line that declares it: the function that asks may stand above that line)
    const look = (n, d) => {
      if (!n || typeof n !== 'object' || !ours) return n
      if (d > 40) { ours = false; return n }
      if (Array.isArray(n)) return n.map((x) => look(x, d + 1))
      if (n.type === 'name' && !String(n.name).includes('.')) {
        const m = at(n) === null ? null : meaningOf(String(n.name), at(n))
        if (!m) return n
        if (m.kind !== 'value' || m.within) { ours = false; return n }
        const value = m.list[m.k].sub && m.list[m.k].sub.length || writtenAgain(String(n.name)) ? null : read(m.toks)
        return value ? look(value, d + 1) : n
      }
      return Object.fromEntries(Object.entries(n).map(([k, v]) => [k, k === 'tok' || k === 'endTok' ? v : look(v, d + 1)]))
    }
    const whole = look(test, 0)
    return ours && test ? settled(whole) : null
  }
  /** does any line write this name again (`x := …`, `x += …`)? */
  const writtenAgain = (name) => {
    let is = false
    everyLine((st) => (st.header || []).forEach((t, i, h) => {
      if (word(t, name) && h[i + 1] && h[i + 1].kind === 'punct' && /^([-+*/%]|:)=$/.test(h[i + 1].value)) is = true
    }))
    return is
  }
  /** The arms a block can take, in order: one whose test is fixed false is never taken, and none after one that is fixed true. ⭐ ENGINE 155:
   *  TradingView's own Volume Delta picks its period by `useTicks => "1T"`, off, among periods of minutes. */
  const armsTaken = (arms) => {
    const out = []
    for (const [toks, values] of arms) {
      const t = toks && toks.length ? fixed(read(toks)) : null
      if (t === false) continue
      out.push(values())
      if (t === true || !toks) break
    }
    return out.length ? union(out) : null
  }
  /** the values a block hands back (`x = if …`, `x = switch …`, a function's last line) */
  const blockValues = (list, k, toks, f) => {
    const last = (sub) => {
      if (!sub || !sub.length) return null
      const e = sub.length - 1
      const h = sub[e].header || []
      const chain = word(h[0], 'else') ? (() => { let j = e; while (j > 0 && word(sub[j].header[0], 'else')) j -= 1; return j })() : e
      const eq = topOf(h, (t) => punct(t, '=') || punct(t, ':='))
      return blockValues(sub, chain, eq > 0 && chain === e ? h.slice(eq + 1) : sub[chain].header, f)
    }
    const st = list[k]
    if (word(toks[0], 'if')) {
      const arms = [[toks.slice(1), () => last(st.sub)]]
      for (let j = k + 1; j < list.length && word((list[j].header || [])[0], 'else'); j += 1) {
        arms.push([word(list[j].header[1], 'if') ? list[j].header.slice(2) : null, () => last(list[j].sub)])
      }
      return armsTaken(arms)
    }
    if (word(toks[0], 'switch')) {
      const values = (arm) => {
        const h = arm.header || []
        const arrow = topOf(h, (t) => punct(t, '=>'))
        if (arrow < 0) return null
        return arrow + 1 < h.length ? readAll([h.slice(arrow + 1)], f) : last(arm.sub)
      }
      if (toks.length > 1) return union((st.sub || []).map(values))   // (`switch x`: its arms are values of `x`)
      return armsTaken((st.sub || []).map((arm) => [(arm.header || []).slice(0, Math.max(0, topOf(arm.header || [], (t) => punct(t, '=>')))), () => values(arm)])
        .map(([test, get]) => [test.length ? test : null, get]))
    }
    if (st.sub && st.sub.length) return null
    return readAll([toks], f)
  }
  const functionValues = (fn, f) => {
    if (fn.value.length) return blockValues([fn.st], 0, fn.value, f)
    const sub = fn.st.sub || []
    if (!sub.length) return null
    let e = sub.length - 1
    while (e > 0 && word((sub[e].header || [])[0], 'else')) e -= 1
    const h = sub[e].header || []
    const eq = topOf(h, (t) => punct(t, '=') || punct(t, ':='))
    return blockValues(sub, e, eq > 0 ? h.slice(eq + 1) : h, f)
  }
  /** a name's values: what declares it, and every line that writes it again */
  const nameValues = (name, index, f) => {
    const m = meaningOf(name, index)
    if (!m) return null
    if (m.kind === 'item') { const l = read(m.toks); return l ? once(`in ${m.toks[0].index}`, () => itemsOf(l, f)) : null }
    if (m.kind === 'param') {
      const given = handedTo(m.fn, m.p)
      return given ? once(`${m.fn.name} ${m.p}`, () => readAll(given, f)) : null
    }
    return once(`= ${m.from}`, () => {
      const parts = [blockValues(m.list, m.k, m.toks, f)]
      everyLine((st) => {
        const h = st.header || []
        h.forEach((t, i) => {
          if (!word(t, name) || !h[i + 1] || h[i + 1].kind !== 'punct' || !/^([-+*/%]|:)=$/.test(h[i + 1].value)) return
          const other = meaningOf(name, t.index)
          if (other === null) { parts.push(null); return }
          if (other.from !== m.from) return
          parts.push(punct(h[i + 1], ':=') ? (word(h[i + 2], 'if') || word(h[i + 2], 'switch') ? null : readAll([h.slice(i + 2)], f)) : null)
        })
      })
      return union(parts)
    })
  }
  const fieldOf = (record, name) => {
    const fields = fieldsOf(String(record.name).replace(/\.new$/, ''))
    const i = fields ? fields.findIndex((x) => x.name === name) : -1
    if (i < 0) return null
    const given = (record.args || []).find((a) => a && a.name === name) || ((record.args || [])[i] && !record.args[i].name ? record.args[i] : null)
    return given ? valueOf(given) : read(fields[i].otherwise)
  }
  /** is any field of this name written again? */
  const fieldWritten = (name) => {
    let is = false
    everyLine((st) => (st.header || []).forEach((t, i, h) => {
      if (word(t) && String(t.value).endsWith(`.${name}`) && h[i + 1] && h[i + 1].kind === 'punct' && /^([-+*/%]|:)=$/.test(h[i + 1].value)) is = true
    }))
    return is
  }
  const isRecord = (n) => n && n.type === 'call' && /\.new$/.test(String(n.name)) && fieldsOf(String(n.name).replace(/\.new$/, '')) !== null

  /** the arm a setting picks, or both */
  const taken = (node, f) => {
    const t = fixed(node.test)
    return t === null ? union([f(node.yes), f(node.no)]) : f(t ? node.yes : node.no)
  }
  const asText = (n) => (n.type === 'string' ? n.value : textOf(n))
  /** `str.upper(x)` and its like, of every text `x` can be */
  const TEXT_OF_TEXT = { 'str.upper': (s) => s.toUpperCase(), 'str.lower': (s) => s.toLowerCase(), 'str.trim': (s) => s.trim(), 'str.tostring': (s) => s }
  /** The texts (or records) `node` can be: nodes that stand for one text each. */
  function valuesOf(node) {
    if (!node || typeof node !== 'object') return null
    if (node.type === 'string' || isRecord(node)) return [node]
    if (node.type === 'ternary') return taken(node, valuesOf)
    if (node.type === 'binary' && node.op === '+') {
      const l = valuesOf(node.left)
      const r = valuesOf(node.right)
      if (!l || !r || l.length * r.length > REQUEST_CHOICES_MAX) return null
      return l.flatMap((a) => r.map((b) => (a.type === 'string' && b.type === 'string'
        ? { type: 'string', value: a.value + b.value, tok: node.tok || a.tok } : { ...node, left: a, right: b })))
    }
    if (node.type === 'name') {
      const name = String(node.name)
      const dot = name.indexOf('.')
      if (/^(syminfo|timeframe)\./.test(name)) return [node]
      if (at(node) === null) return null
      if (dot < 0) return nameValues(name, at(node), valuesOf)
      const field = name.slice(dot + 1)
      if (field.includes('.') || fieldWritten(field)) return null
      const records = nameValues(name.slice(0, dot), at(node), valuesOf)
      return records && records.every(isRecord) ? union(records.map((r) => valuesOf(fieldOf(r, field)))) : null
    }
    if (node.type !== 'call') return null
    const name = String(node.name)
    const args = node.args || []
    if (/^input(\.|$)/.test(name)) return [node]
    if (Object.hasOwn(TEXT_OF_TEXT, name) && args.length === 1 && !args[0].name) {
      const texts = valuesOf(valueOf(args[0]))
      return texts && texts.every((t) => !isRecord(t) && typeof asText(t) === 'string')
        ? texts.map((t) => ({ type: 'string', value: TEXT_OF_TEXT[name](asText(t)), tok: node.tok })) : null
    }
    // `array.get(str.split(sym, ":"), 1)`: that part of each text, not every part
    const cut = name === 'array.get' && args.length === 2 && !args.some((a) => a.name) && valueOf(args[1]).type === 'number' ? splitOf(valueOf(args[0])) : null
    if (cut) {
      const nth = valueOf(args[1]).value
      return cut.every((parts) => parts.length > nth) ? cut.map((parts) => parts[nth]) : null
    }
    // (⚰️ every element of the list was asked for, and a month not yet over withheld the newest bar of a script that reads the week)
    const fixed = elementOf(node)
    if (fixed) return valuesOf(fixed)
    if (/^array\.(get|first|last|pop|shift|remove)$/.test(name)) return args.length && !args[0].name ? itemsOf(valueOf(args[0]), valuesOf) : null
    const own = /^(.+)\.(get|first|last|pop|shift|remove)$/.exec(name)
    if (own && !functions.has(name)) return itemsOf({ type: 'name', name: own[1], tok: node.tok }, valuesOf)
    const fn = functions.get(name)
    const one = fn ? answerOf(node) : null
    return one ? [one] : fn ? once(`${name}()`, () => functionValues(fn, valuesOf)) : null
  }

  /** `str.split(x, y)`: the parts of each text it can be handed */
  function splitOf(node) {
    if (node.type !== 'call' || node.name !== 'str.split' || (node.args || []).length !== 2 || node.args.some((a) => a.name)) return null
    const texts = node.args.map((a) => valuesOf(valueOf(a)))
    if (!texts.every((t) => t && t.length && t.every((x) => !isRecord(x) && typeof asText(x) === 'string'))) return null
    return texts[0].flatMap((t) => texts[1].map((s) => asText(t).split(asText(s)).map((value) => ({ type: 'string', value, tok: node.tok }))))
  }

  /** Every element the list `node` can hold. */
  function itemsOf(node, f) {
    if (!node || typeof node !== 'object') return null
    listed = true
    if (node.type === 'ternary') return taken(node, (n) => itemsOf(n, f))
    if (node.type === 'call') {
      const name = String(node.name)
      const args = (node.args || [])
      if (name === 'array.from') return args.some((a) => a.name) ? null : union(args.map((a) => f(valueOf(a))))
      if (/^array\.new(_\w+|<.*>)?$/.test(name)) return args.length > 1 ? args.some((a) => a.name) ? null : f(valueOf(args[1])) : []
      if (name === 'array.copy' || name === 'array.slice') return args.length ? itemsOf(valueOf(args[0]), f) : null
      if (name === 'array.concat') return args.length === 2 ? union(args.map((a) => itemsOf(valueOf(a), f))) : null
      if (name === 'str.split') { const parts = splitOf(node); return parts ? parts.flat() : null }
      const own = /^(.+)\.(copy|slice)$/.exec(name)
      return own ? itemsOf({ type: 'name', name: own[1], tok: node.tok }, f) : null
    }
    if (node.type !== 'name' || String(node.name).includes('.') || at(node) === null) return null
    const list = String(node.name)
    const m = meaningOf(list, at(node))
    if (!m || m.kind === 'item') return null
    if (m.kind === 'param') {
      const given = handedTo(m.fn, m.p)
      // (the function's own lines may add to it)
      return given ? once(`list ${m.fn.name} ${m.p}`, () => union([readAll(given, (n) => itemsOf(n, f)), added(list, m, f)])) : null
    }
    return once(`list ${m.from}`, () => union([readAll([m.toks], (n) => itemsOf(n, f)), added(list, m, f)]))
  }
  const sameMeaning = (a, b) => !!a && !!b && a.kind === b.kind && (a.kind === 'param' ? a.fn.st === b.fn.st && a.p === b.p : a.from === b.from)
  /** What the script's lines put in the list `name`; `null` at a use that may put in what is not read here. */
  const added = (name, m, f) => {
    const parts = []
    everyLine((st) => {
      const h = st.header || []
      const named = functionOf(st) ? topOf(h, (t) => punct(t, '=>')) : -1   // (a function's own list of parameters is no use of one)
      h.forEach((t, i) => {
        if (i < named || !word(t) || (t.value !== name && !String(t.value).startsWith(`${name}.`))) return
        if (t.value === name && punct(h[i + 1], '=')) return
        const other = meaningOf(name, t.index)
        // (a line whose `name` is not placed may be about this list)
        if (other === null) { parts.push(null); return }
        if (!sameMeaning(other, m)) return
        const args = (from) => {
          let depth = 0
          let e = from
          for (; e < h.length; e += 1) {
            if (opens(h[e])) depth += 1
            if (closes(h[e]) && (depth -= 1) === 0) break
          }
          return split(h.slice(from + 1, e))
        }
        const put = (method, given) => {
          if (LIST_READS.has(method)) return
          if (method === 'concat') { parts.push(given[0] ? readAll([given[0]], (n) => itemsOf(n, f)) : null); return }
          parts.push(LIST_WRITES.has(method) && given[LIST_WRITES.get(method)] ? readAll([given[LIST_WRITES.get(method)]], f) : null)
        }
        if (t.value !== name) {
          const method = String(t.value).slice(name.length + 1)
          if (!punct(h[i + 1], '(') || functions.has(method)) parts.push(null)
          else put(method, args(i + 1))
          return
        }
        if (punct(h[i + 1], ':=')) { parts.push(readAll([h.slice(i + 2)], (n) => itemsOf(n, f))); return }
        if (word(h[i - 1], 'in')) return
        // `array.push(name, x)`, or handed to a function of the script's: its lines are read for the parameter
        let open = i - 1
        let depth = 0
        for (; open >= 0; open -= 1) {
          if (closes(h[open])) depth += 1
          if (opens(h[open])) { if (depth === 0) break; depth -= 1 }
        }
        const callee = open > 0 && punct(h[open], '(') && word(h[open - 1]) ? String(h[open - 1].value) : null
        const given = callee === null ? [] : args(open)
        const nth = given.findIndex((p) => p.length === 1 && p[0] === t)
        if (callee !== null && callee.startsWith('array.') && nth === 0) { put(callee.slice(6), given.slice(1)); return }
        if (callee !== null && callee === 'array.concat' && nth === 1) return
        const fn = functions.get(callee)
        if (fn && nth >= 0 && fn.params[nth]) {
          const p = { kind: 'param', fn, p: nth }
          parts.push(once(`added ${callee} ${nth}`, () => added(fn.params[nth].name, p, f)))
          return
        }
        // `other = name`, `other = c ? name : …`: one list under two names
        const eq = callee === null ? topOf(h, (x) => punct(x, '=')) : -1
        if (eq > 0 && eq < i && word(h[eq - 1]) && !h.some((x) => punct(x, '=>'))) {
          const alias = { kind: 'value', from: h[eq - 1].index }
          parts.push(once(`added ${alias.from}`, () => added(String(h[eq - 1].value), alias, f)))
          return
        }
        parts.push(null)
      })
    })
    return union(parts)
  }

  const bare = (n) => JSON.stringify(n, (k, v) => (k === 'tok' ? undefined : v))
  /** The texts `node` can be, each once, or `null`. (`tfs.pop()` written in the request itself is not asked twice.) */
  const choicesOf = (node) => {
    asking.clear()
    if (/\.(pop|shift|remove)"/.test(bare(node))) return null
    const all = valuesOf(node)
    if (!all || !all.length || all.some(isRecord)) return null
    const seen = new Map()
    for (const n of all) if (!seen.has(bare(n))) seen.set(bare(n), n)
    return [...seen.values()]
  }
  /** Is it more than one text where it stands, or an element of a list? A function's own parameter is one text at each call that hands it one: that call has a copy
   *  of its own (`requestSpecialisation`), and there is nothing to pick. */
  const varies = (node, depth = 0) => {
    const m = node && node.type === 'name' && !String(node.name).includes('.') && at(node) !== null ? meaningOf(String(node.name), at(node)) : null
    if (m && m.kind === 'param' && depth < 8) return (handedTo(m.fn, m.p) || []).some((toks) => varies(read(toks), depth + 1))
    listed = false
    const all = choicesOf(node)
    return all !== null && (all.length > 1 || listed)
  }
  /** a function of the script's as the reader of a settled body takes one (`settledRequestFunctionOf`), whether its line was reached or not */
  const bodyNamed = (name) => {
    const fn = functions.get(name)
    return fn && !fn.params.some((p) => p.otherwise) ? { params: fn.params.map((p) => p.name), lines: null, result: null,
      body: fn.value.length ? [{ header: fn.value, sub: fn.st.sub || [] }] : fn.st.sub || [] } : null
  }
  return { choicesOf, varies, bodyNamed }
}
