// REVIEW SCRATCH (never merged): see zzrule.shared.js
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import * as head from './reducer'
import * as one from './zzone_reducer'
import * as two from './zztwo_reducer'
import * as old from './zzold_reducer'
import { world, play } from './zzrule.shared'
const VS = { old: [old, false], head: [head, false], one: [one, false], two: [two, false], onejust: [one, true], twojust: [two, true], oldjust: [old, true] }
const KS = ['back', 'wrong', 'px', 'short', 'missing']
const save = (n, x) => { fs.mkdirSync('../remote-out', { recursive: true }); fs.writeFileSync(`../remote-out/${n}.json`, JSON.stringify(x, null, 1)) }
describe('rule 3 over whole worlds', () => {
  it.each(['1', '5', '15', '60'])('%sm', (tf) => {
    const sum = { tf, n: 0, v: {}, worse: {}, ends: {}, endSamples: [] }
    for (const v of Object.keys(VS)) { sum.v[v] = { back: 0, wrong: 0, px: 0, short: 0, missing: 0, worlds: 0 }; sum.worse[v] = []; sum.ends[v] = 0 }
    for (let seed = 1; seed <= 800; seed++) {
      const W = [world(seed * 31 + Number(tf), tf), world(seed * 31 + Number(tf), tf, { just: true })], r = {}
      sum.n++
      for (const v of Object.keys(VS)) {
        const x = r[v] = play(VS[v][0], W[VS[v][1] ? 1 : 0])
        for (const k of KS) sum.v[v][k] += x[k]
        if (x.back || x.wrong || x.missing) sum.v[v].worlds++
        if (x.end.length) sum.ends[v]++
      }
      for (const v of Object.keys(VS)) if (v !== 'old') for (const k of KS) if (r[v][k] > r.old[k] + 50) sum.worse[v].push([Math.round(r[v][k] - r.old[k]), k, W[0].info, k === 'back' ? r[v].first : k === 'px' ? r[v].firstPx : r[v].firstWrong])
      if (sum.endSamples.length < 15 && Object.keys(VS).some((v) => r[v].end.length)) sum.endSamples.push([W[0].info, Object.fromEntries(Object.keys(VS).filter((v) => r[v].end.length).map((v) => [v, r[v].end.slice(0, 2)]))])
    }
    for (const v of Object.keys(VS)) { for (const k of KS) sum.v[v][k] = Math.round(sum.v[v][k]); sum.worse[v].sort((a, b) => b[0] - a[0]); sum.worse[v] = { n: sum.worse[v].length, by: Object.fromEntries(KS.map((k) => [k, sum.worse[v].filter((x) => x[1] === k).length])), top: sum.worse[v].slice(0, 25) } }
    save(`rule.${tf}`, sum)
    expect(sum.n).toBe(800)
  }, 900_000)
})
