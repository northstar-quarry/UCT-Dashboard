// For tests that read the stylesheets: the pixels a length comes to. A plain length, a size's name (read from
// styles/tokens.css, its value on a computer), a calc() that adds and multiplies those, or the largest of some. NaN for anything else.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const TOKENS = readFileSync(join(process.cwd(), 'src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const token = (name) => { const v = new RegExp(`\\s${name}:\\s*([^;]+);`).exec(TOKENS)?.[1]; return v ? cssPx(v) : 'none' }

/** 8 for '8px', 40 for 'calc(var(--space-2xl) + var(--space-sm))'. */
export function cssPx(value) {
  const plain = String(value).trim().replace(/var\((--[\w-]+)(?:,[^()]*)?\)/g, (_, name) => token(name)).replace(/^calc\((.*)\)$/, '$1')
  const most = /^max\((.*)\)$/.exec(plain)
  if (most) return Math.max(...most[1].split(',').map(cssPx))
  return plain.split(/\s\+\s/).reduce((sum, part) => sum + part.split(/\s\*\s/).reduce((all, n) => all * Number(n.replace(/px$/, '') || NaN), 1), 0)
}

/** What `prop` comes to in a rule's declarations; `padding-right` and its like are found in `padding` too. */
export function pxOf(body, prop) {
  const own = new RegExp(`(?:^|[;\\s])${prop}:\\s*([^;]+)`).exec(body)?.[1]
  if (own) return cssPx(own)
  const [, box, side] = /^(padding|margin)-(top|right|bottom|left)$/.exec(prop) || []
  const all = box && new RegExp(`(?:^|[;\\s])${box}:\\s*([^;]+)`).exec(body)?.[1]
  if (!all) return NaN
  const four = all.trim().match(/(?:[^\s()]|\((?:[^()]|\([^()]*\))*\))+/g)
  const at = { top: 0, right: 1, bottom: 2, left: 3 }[side]
  return cssPx(four[at] ?? four[at - 2] ?? four[0])
}
