// (review of #3719, L2) THE URGENT RE-TARGET KICKS THE HEAL. Its write is no transition and its updater may move nothing,
// so neither `buf` nor `retPending` changes and the heal effect (which ends a hold no commit will end) would not look
// again until the next press. A SOURCE rail (comments stripped): the behaviour needs an updater that lands on a state
// already moved, which the hook tests cannot stage without reaching into React's queue.
//   K1 the urgent branch bumps the kick beside its write, and the heal effect depends on it
//      (2026-12-13) ...the PLAIN commit (`commitPlain`): the urgent re-target's, a starved page's, and the starve watch's
//   K2 CONTROL: the planned (transition) branch does not: its pending flag already re-runs the heal
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const src = fs.readFileSync(path.resolve(__dirname, 'useDoubleBuffer.js'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/(^|[^:])\/\/.*$/gm, '$1')

describe('useDoubleBuffer: the urgent re-target kicks the heal', () => {
  it('K1 the urgent write bumps the kick, and the heal effect depends on it', () => {
    expect(src).toMatch(/const commitPlain = \(\) => \{ set\(\); setHealKick\(\(k\) => k \+ 1\) \}/)
    expect(src).toMatch(/const plain = urgent \|\| retargetCommitsPlain\(\)/)
    expect(src).toMatch(/if \(plain\) commitPlain\(\)/)
    expect(src).toMatch(/\}, \[retPending, buf, eligible, healKick\]\)/)
    expect(src.match(/setHealKick\(/g)).toHaveLength(1)
  })
  it('K2 CONTROL: the transition branch is the plain startRet(set)', () => {
    expect(src).toMatch(/else \{\s*startRet\(set\)/)
    expect(src, 'CONTROL: the stripper keeps code').toMatch(/const \[healKick, setHealKick\] = useState\(0\)/)
  })
})
