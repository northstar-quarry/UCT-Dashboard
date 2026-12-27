// app/src/components/chart/engine/ast/pineBeforeBars.test.js
//
// ⭐⭐ ENGINE 155 — what a script's own lines work out before the first bar (`pineBeforeBars.js`): the value, or null.
import { describe, it, expect } from 'vitest'
import { linesBeforeBars } from './pineBeforeBars'
import { lexPine, blockStatements, parseWholeExpression } from './pine'

/** what the argument of the one `ask(…)` of these lines is */
const read = (source, known = {}, sixth = true) => {
  const { tokens, indents } = lexPine(source)
  tokens.forEach((t, i) => { t.index = i })
  const stmts = blockStatements(tokens, indents, 0)
  let at = null
  let inside = null
  const look = (list, def) => {
    for (const st of list || []) {
      const h = st.header || []
      const k = h.findIndex((t) => t.value === 'ask')
      const mine = def || (h.some((t) => t.value === '=>') ? st : null)
      if (k >= 0) { at = h[k + 2]; inside = def; return }
      look(st.sub, mine)
    }
  }
  look(stmts, null)
  const facts = { 'timeframe.in_seconds': 86400, 'timeframe.isdaily': 1, ...known }
  const SECONDS = { 1: 60, 5: 300, 60: 3600, D: 86400, W: 604800, M: 2628003 }
  const leaf = (n) => (n.type === 'call' && n.name === 'timeframe.in_seconds' && n.args.length && n.args[0].value.type === 'string' ? SECONDS[n.args[0].value.value]
    : n.type === 'call' || n.type === 'name' ? facts[n.name] : undefined)
  // (`Unit.day`: a member of the one enum these lines may name)
  const memberOf = (name) => (/^Unit\.(day|month)$/.test(name) ? name.split('.') : null)
  return linesBeforeBars({ stmts, parse: parseWholeExpression, split: (l) => l, leaf, sixth, memberOf })({ type: 'name', name: at.value, tok: at }, at.index, inside ? inside.sub : null)
}

describe('what lines work out before the first bar', () => {
  it.each([
    ['an `if` chain, the last that holds', 's = timeframe.in_seconds()\nt = "D"\nif s >= 86400\n    t := "W"\nif s >= 604800\n    t := "M"\nask(t)', 'W'],
    ['`else`, and an `else if`', 't = ""\nif timeframe.in_seconds() < 60\n    t := "1"\nelse if timeframe.isdaily\n    t := "5"\nelse\n    t := "60"\nask(t)', '5'],
    ['a list walked until one fits', 'l = array.from("1", "5", "60")\nr = "M"\nfor x in l\n    if timeframe.in_seconds(x) >= 300\n        r := x\n        break\nask(r)', '5'],
    ['a member of an enum chosen, then switched over', 'f(x) =>\n    u = switch str.length(x)\n        9 => Unit.month\n        => Unit.day\n    switch u\n        Unit.month => "48M"\n        Unit.day => "3M"\n        => runtime.error("no"), na\nt = f("D")\nask(t)', '3M'],
    ['two values handed back', 'f(x) =>\n    u = x == "D" ? Unit.day : Unit.month\n    [2, u]\n[q, u] = f("D")\nt = u == Unit.day and q == 2 ? "W" : "M"\nask(t)', 'W'],
    ['a period taken apart', 's = "240"\nu = str.substring(s, str.length(s) - 1)\nn = str.tonumber(u)\nt = na(n) ? "D" : str.endswith(s, "0") ? str.replace_all(s, "4", "6") : "W"\nask(t)', '260'],
    ['an error not reached', 's = 3\nif s > 5\n    runtime.error("too many")\nt = s == 3 ? "W" : "D"\nask(t)', 'W'],
    ['`continue`, and a counted loop', 'n = 0\nfor i = 1 to 5\n    if i == 3\n        continue\n    n += i\nask(n)', 12],
    ['a loop counting down, by two', 'n = ""\nfor i = 5 to 1 by 2\n    n := n + str.tostring(i)\nask(n)', '531'],
    ['`while`', 'n = 1\nwhile n < 50\n    n := n * 3\nask(n)', 81],
    ['the value of a `switch`', 'k = "b"\nt = switch k\n    "a" => "1"\n    "b" => "5"\n    => "60"\nask(t)', '5'],
    ['a function of the script, a parameter left out', 'f(x, y = 4) =>\n    z = x * y\n    z + 1\nn = f(3)\nask(n)', 13],
    ['a list built up', 'l = array.new<string>()\nl.push("1")\nl.push("5")\nt = l.get(l.size() - 1)\nask(t)', '5'],
    ['a name as it stands where it is asked, not as it ends', 't = "1"\nif timeframe.isdaily\n    t := "5"\nask(t)\nt := "60"', '5'],
    ['inside a function, inside the arm that asks', 'f() =>\n    t = "1"\n    if timeframe.isdaily\n        t := "5"\n        ask(t)\n    t := "60"\n    t', '5'],
    ['a yes or no that one half settles', 't = close > open and false ? "1" : "5"\nask(t)', '5'],
    ['a `var` every bar gives the same (engine 159)', 'var n = 0\nif timeframe.isdaily\n    n := 5\nif timeframe.in_seconds() > 100000\n    n := 7\nask(n)', 5],
    ['a `var` text put together from another', 'var k = 0\nif timeframe.isdaily\n    k := 5\nt = str.tostring(k) + "D"\nask(t)', '5D'],
    ['a `var` that settles on the first bar and stays', 'var n = 0\nif n == 0\n    n := 5\nask(n)', 5],
  ])('%s', (_, body, want) => { expect(read(body)).toBe(want) })

  it('⛔ whole numbers divide one of two ways before version 6: known only where both agree', () => {
    expect(read('n = int(timeframe.in_seconds() / 1000)\nask(n)', {}, false)).toBe(86)
    expect(read('n = math.round(5 / 3)\nask(n)', {}, false)).toBe(null)
    expect(read('n = math.round(5 / 3)\nask(n)')).toBe(2)
  })

  it.each([
    ['chosen by a price', 't = "1"\nif close > open\n    t := "5"\nask(t)'],
    ['a loop a price ends', 'n = 0\nfor i = 1 to 5\n    if close > i\n        break\n    n := i\nask(n)'],
    ['a loop as long as the bars say', 'n = 0\nfor i = 1 to bar_index\n    n := 1\nask(n)'],
    ['a `var` the script goes on changing', 'var n = 1\nask(n)\nn += 1'],
    ['a `var` that turns over on every bar', 'var b = true\nb := not b\nask(b)'],
    ['a `var` asked for above the line that gives it: bar 0 and the rest differ', 'var n = 0\nask(n)\nn := 5'],
    ['a `var` a price may write', 'var n = 0\nn := 5\nif close > open\n    n := 7\nask(n)'],
    ['a `var` counted in a loop, more on each bar', 'var n = 0\nfor i = 1 to 3\n    n += i\nask(n)'],
    ['a `var` written after the last line asked for too', 'var n = 1\nif n == 1\n    n := 1\nask(n)\nn := n + 1'],
    ['two that change each other', 'var a = 1\nvar b = 2\na := b\nb := a + 1\nask(a)'],
    ['a kept list the script goes on filling', 'var l = array.from("1")\nt = l.get(0)\nask(t)\nl.set(0, "5")'],
    ['asked in a function, given a new value further down', 't = "1"\nf() =>\n    ask(t)\nt := "5"'],
    ['asked inside a loop that changes it', 't = "1"\nfor i = 1 to 3\n    ask(t)\n    t := "5"'],
    ['a member itself', 't = Unit.day\nask(t)'],
    ['members of an enum, ordered', 't = Unit.day > Unit.month ? "1" : "5"\nask(t)'],
    ['two values, asked as one', 't = [1, 2]\nask(t)'],
    ['a place outside the text', 't = str.substring("D", 3)\nask(t)'],
    ['after an error', 'f() =>\n    runtime.error("no")\n    "1"\nt = f()\nask(t)'],
    ['a study', 'n = ta.highest(close, 5)\nask(n)'],
    ['nothing at all', 'ask(t)'],
    ['missing', 'string t = na\nask(t)'],
    ['a loop with no end in sight', 'n = 1\nwhile n > 0\n    n := n + 1\nask(n)'],
  ])('⛔ not known: %s', (_, body) => { expect(read(body)).toBe(null) })
})
