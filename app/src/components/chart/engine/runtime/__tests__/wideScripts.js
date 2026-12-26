// Scripts written from a wider grammar than `twoEnginesAgree.test.js`'s own: true/false values and their pasts, `var`s, functions with a memory, functions
// answering a pair, `switch`, counted loops, chains of `if`, and seventeen of the `ta.*` windows. The same seed always writes the same script.
export function wideScriptOf(seed) {
  let s = seed * 104729 + 71; const R = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
  const pick = (a) => a[Math.floor(R() * a.length)]
  const L = [], nums = [], bools = [], fns = [], tups = []; let n = 0
  const len = () => pick([2, 3, 5, 8])
  const B = (d, ns = nums, bs = bools) => { const leaf = [() => 'close > open', () => `bar_index % ${pick([2, 3, 7])} == 0`, () => 'high > high[1]', () => 'volume > volume[1]', ...(bs.length ? [() => pick(bs), () => pick(bs), () => `${pick(bs)}[1]`] : [])]
    if (d <= 0) return pick(leaf)()
    return pick([...leaf, () => `(${B(d - 1, ns, bs)} ${pick(['and', 'or'])} ${B(d - 1, ns, bs)})`, () => `not ${B(0, ns, bs)}`.replace(/not (.* .*)$/, 'not ($1)'), () => `${X(d - 1, ns, bs)} ${pick(['>', '<', '>=', '<='])} ${X(d - 1, ns, bs)}`, () => `ta.${pick(['crossover', 'crossunder', 'cross'])}(${X(d - 1, ns, bs)}, ${X(d - 1, ns, bs)})`, () => `ta.${pick(['rising', 'falling'])}(${X(d - 1, ns, bs)}, ${pick([1, 2, 3])})`, () => `na(${X(d - 1, ns, bs)})`])() }
  const X = (d, ns = nums, bs = bools) => { const leaf = [() => pick(['close', 'open', 'high', 'low', 'hlc3', 'close[1]', 'low[2]']), () => String(pick([1, 2, 3, 5, 10, 0.5])), ...(ns.length ? [() => pick(ns), () => pick(ns), () => `${pick(ns)}[${pick([1, 1, 2, 3])}]`, () => `nz(${pick(ns)}[1])`] : [])]
    if (d <= 0) return pick(leaf)()
    return pick([...leaf, () => `(${X(d - 1, ns, bs)} ${pick(['+', '-', '*', '/'])} ${X(d - 1, ns, bs)})`, () => `(${B(d - 1, ns, bs)} ? ${X(d - 1, ns, bs)} : ${X(d - 1, ns, bs)})`,
      () => `ta.${pick(['sma', 'ema', 'highest', 'lowest', 'rma', 'wma', 'stdev', 'mom', 'roc', 'linreg', 'dev', 'vwma', 'cci', 'rsi', 'hma', 'median', 'percentrank'])}(${X(d - 1, ns, bs)}, ${len()})`.replace(/(ta\.linreg\(.*), (\d)\)$/, '$1, $2, 0)'),
      () => `ta.barssince(${B(d - 1, ns, bs)})`, () => `ta.valuewhen(${B(d - 1, ns, bs)}, ${X(d - 1, ns, bs)}, ${pick([0, 1])})`, () => `math.${pick(['abs', 'round', 'sign'])}(${X(d - 1, ns, bs)})`, () => `math.${pick(['max', 'min'])}(${X(d - 1, ns, bs)}, ${X(d - 1, ns, bs)})`, () => `math.sum(${X(d - 1, ns, bs)}, ${len()})`, () => `ta.${pick(['atr', 'cum'])}(${pick([3, 5])})`, () => 'ta.tr', () => `fixnan(${X(d - 1, ns, bs)})`,
      ...(fns.length ? [() => { const f = pick(fns); return `${f.n}(${Array.from({ length: f.k }, () => X(d - 1, ns, bs)).join(', ')})` }] : [])])() }
  const steps = 4 + Math.floor(R() * 5)
  for (let i = 0; i < steps; i += 1) { const w = R()
    if (w < 0.24 || !nums.length) { const v = `v${n += 1}`; const h = R() < 0.4; L.push(`${h ? 'var ' : ''}float ${v} = ${h ? pick(['0.0', '1.0', 'close', 'na']) : X(2)}`); nums.push(v) }
    else if (w < 0.36) { const v = `b${n += 1}`; const h = R() < 0.35; L.push(`${h ? 'var ' : ''}bool ${v} = ${h ? pick(['false', 'true']) : B(2)}`); bools.push(v) }
    else if (w < 0.48) { const f = `f${n += 1}`, k = 1 + Math.floor(R() * 2), ps = ['p', 'q'].slice(0, k); L.push(`${f}(${ps.join(', ')}) =>`); const inn = [...ps, ...nums]
      L.push(`    ${R() < 0.4 ? 'var ' : ''}float a = ${X(1, inn)}`); const z = R(); if (z < 0.4) { L.push(`    if ${B(1, [...inn, 'a'])}`); L.push(`        a := ${X(1, [...inn, 'a'])}`) } else if (z < 0.6) { L.push(`    for i = 1 to ${pick([2, 3])}`); L.push(`        a := a + ${pick([...ps, 'close', 'high'])}[i]`) }
      L.push(`    ${X(2, [...inn, 'a', 'a'])}`); fns.push({ n: f, k }) }
    else if (w < 0.56) { const g = `t${n += 1}`, a = `v${n += 1}`, b = `v${n += 1}`; L.push(`${g}(p) =>`); L.push(`    x = ${X(1, ['p', ...nums])}`); L.push(`    [x, ${X(1, ['p', 'x'])}]`); L.push(`[${a}, ${b}] = ${g}(${X(1)})`); nums.push(a, b) }
    else if (w < 0.64) { const v = `v${n += 1}`; L.push(`${v} = switch`); L.push(`    ${B(1)} => ${X(1)}`); L.push(`    ${B(1)} => ${X(1)}`); L.push(`    => ${X(1)}`); nums.push(v) }
    else if (w < 0.7) { const v = `v${n += 1}`; L.push(`float ${v} = 0.0`); L.push(`for i = 0 to ${pick([2, 3, 4])}`); L.push(`    ${v} := ${v} + ${pick(['close', 'high', ...nums.filter((x) => x !== v)])}[i]`); nums.push(v) }
    else if (w < 0.8) L.push(`${pick(nums)} ${pick([':=', '+=', ':='])} ${X(2)}`)
    else if (w < 0.85 && bools.length) L.push(`${pick(bools)} := ${B(2)}`)
    else { L.push(`if ${B(1)}`); L.push(`    ${pick(nums)} := ${X(2)}`); const z = R(); if (z < 0.3) { L.push('else'); L.push(`    ${pick(nums)} := ${X(1)}`) } else if (z < 0.5) { L.push(`else if ${B(1)}`); L.push(`    ${pick(nums)} := ${X(1)}`) } } }
  nums.forEach((v) => L.push(`plot(${v}, "${v}")`)); bools.forEach((v) => L.push(`plot(${v} ? 1 : 0, "${v}")`)); if (fns.length) L.push(`plot(${fns[0].n}(${Array.from({ length: fns[0].k }, () => 'close').join(', ')}), "${fns[0].n}")`)
  return `//@version=${pick([5, 6])}\nindicator("t")\n${L.join('\n')}\n`
}

/** The script once for each of its plots, with only that plot: so that one plot the page hands to the run does not take the others with it. */
export const eachPlotAlone = (src) => {
  const lines = src.trimEnd().split('\n')
  const rest = lines.filter((l) => !l.startsWith('plot('))
  return lines.filter((l) => l.startsWith('plot(')).map((p) => `${[...rest, p].join('\n')}\n`)
}
