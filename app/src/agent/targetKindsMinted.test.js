// PLAN REPAIR a3k (blind review F1, #4152; joint review addition): EVERY registered capability's declared target kind is a kind
// some context provider MINTS refs of (refFor('<kind>', …), read off the source), or its target adapter DECLARES which minted
// kinds' refs it takes (`acceptsRefsOf`: gridCell takes a chart's ref). A target kind that is neither fails here, BY NAME — so a
// gridCell-style gap (an adapter whose refs come from another provider, undeclared) cannot reach a3k unseen. Generated from the
// registry and the source: no list of actions or kinds lives in this test.
import { it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { registerCatalog } from './qa/capabilityRegression/testing/registry'
import { allCapabilityNames, getCapability, getTargetKind } from './capabilities'

const ROOT = path.resolve(globalThis.process.cwd(), 'src/agent')
function sources(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) { if (!/^(?:__\w+__|testing|qa)$/.test(e.name)) sources(p, out) } else if (/\.jsx?$/.test(e.name) && !/\.test\.jsx?$/.test(e.name)) out.push(p)
  }
  return out
}
const minted = new Set(sources(ROOT).flatMap(f => [...fs.readFileSync(f, 'utf8').matchAll(/\brefFor\(\s*'([A-Za-z]+)'/g)].map(m => m[1])))

it('the source scan finds the providers (a broken scan never passes vacuously)', () => {
  expect(minted.size).toBeGreaterThan(30)
  for (const k of ['chart', 'indicators', 'indicatorEdits', 'board']) expect(minted.has(k), k).toBe(true)
})

it('every registered capability\'s target kind is minted by a provider, or its adapter declares the minted kinds it takes', async () => {
  await registerCatalog()
  const names = allCapabilityNames()
  expect(names.length).toBeGreaterThan(150)
  const gaps = new Map()
  for (const n of names) {
    const k = getCapability(n)?.target
    if (!k || minted.has(k)) continue
    const takes = getTargetKind(k)?.acceptsRefsOf
    if (Array.isArray(takes) && takes.length && takes.every(t => minted.has(t))) continue
    if (!gaps.has(k)) gaps.set(k, [])
    gaps.get(k).push(n)
  }
  expect(Object.fromEntries(gaps)).toEqual({})
})

it('a declared acceptsRefsOf names only minted kinds', async () => {
  await registerCatalog()
  const bad = []
  for (const n of allCapabilityNames()) {
    const k = getCapability(n)?.target
    const takes = k ? getTargetKind(k)?.acceptsRefsOf : null
    if (takes != null && !(Array.isArray(takes) && takes.length && takes.every(t => typeof t === 'string' && minted.has(t)))) bad.push(k)
  }
  expect([...new Set(bad)]).toEqual([])
})
