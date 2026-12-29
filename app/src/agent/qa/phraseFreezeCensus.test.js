// PHRASE-READER FREEZE: the census rail. phraseFreeze.test.js measures only the files the baseline's buckets name, so a
// NEW code file under app/src/agent (a phrase reader included) was never measured. This rail holds the other half: every
// non-test .js / .jsx / .mjs / .cjs / .ts / .tsx file under app/src/agent is in a bucket of phraseFreeze.baseline.json OR on
// the declared out-of-scope list in phraseFreezeCensus.json. A file that is neither FAILS, by name.
// The buckets and the out-of-scope list are AUDIT's to author; this file only checks that every file is one or the other.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { censusGaps, isCensusPath } from './phraseFreeze'
import { agentPaths, BASELINE } from './phraseFreezeRepo'

const CENSUS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'phraseFreezeCensus.json')
const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null)

const BASE = { buckets: [{ id: 'phrases', include: ['app/src/agent/**/*Phrases*.js'] }, { id: 'one', include: ['app/src/agent/deixis.js'] }] }
const TREE = ['app/src/agent/deixis.js', 'app/src/agent/capabilities/alertPhrases.js', 'app/src/agent/steps.js', 'app/src/agent/steps.test.js',
  'app/src/agent/testing/panelHarness.jsx', 'app/src/agent/nlm1/vocabulary.json']
const LISTED = { outOfScope: ['app/src/agent/steps.js'] }
const ok = (g) => Object.values(g).every(v => v.length === 0)
/** One named failure row per gap, of every kind. */
const censusRows = (g) => [
  ...g.unlisted.map(f => `${f}: in no freeze bucket and not on the out-of-scope list`),
  ...g.stale.map(f => `${f}: on the out-of-scope list but gone (deleted or renamed: list the new path, or drop it)`),
  ...g.globbed.map(f => `${f}: out-of-scope entries are exact paths, never globs`),
  ...g.bucketed.map(f => `${f}: both in a freeze bucket and listed out of scope`),
  ...g.outOfScopeType.map(f => `${f}: not a code file the census covers`),
]

describe('freeze census: the check', () => {
  it('a tree where every code file is bucketed or listed holds (tests, test helpers and non-code files never count)', () => {
    expect(censusGaps(TREE, BASE, LISTED)).toEqual({ unlisted: [], stale: [], globbed: [], bucketed: [], outOfScopeType: [] })
  })

  it.each([
    ['a new .js file', 'app/src/agent/newReader.js'],
    ['a new .jsx file', 'app/src/agent/capabilities/NewCard.jsx'],
    ['a new .mjs file', 'app/src/agent/nl/words.mjs'],
    ['a new .ts file', 'app/src/agent/nl/words.ts'],
  ])('%s that is neither bucketed nor listed FAILS by name', (_, file) => {
    expect(censusGaps([...TREE, file], BASE, LISTED).unlisted).toEqual([file])
  })

  it('a new file a bucket glob covers is guarded already: it is not unlisted', () => {
    expect(ok(censusGaps([...TREE, 'app/src/agent/nl/scanPhrases.js'], BASE, LISTED))).toBe(true)
  })

  it('a listed path that is gone (deleted or renamed) is stale, by name', () => {
    expect(censusGaps(TREE, BASE, { outOfScope: ['app/src/agent/steps.js', 'app/src/agent/old.js'] }).stale).toEqual(['app/src/agent/old.js'])
  })

  it('a glob on the out-of-scope list is refused and covers nothing (a directory glob would reopen the gap)', () => {
    const g = censusGaps([...TREE, 'app/src/agent/nl/new.js'], BASE, { outOfScope: ['app/src/agent/steps.js', 'app/src/agent/nl/*.js'] })
    expect(g.globbed).toEqual(['app/src/agent/nl/*.js'])
    expect(g.unlisted).toEqual(['app/src/agent/nl/new.js'])
  })

  it('a path both bucketed and listed out of scope is a contradiction, by name', () => {
    expect(censusGaps(TREE, BASE, { outOfScope: ['app/src/agent/steps.js', 'app/src/agent/deixis.js'] }).bucketed).toEqual(['app/src/agent/deixis.js'])
  })

  it('a listed path the census never covers (a test, a .json) is refused, by name', () => {
    const g = censusGaps(TREE, BASE, { outOfScope: ['app/src/agent/steps.js', 'app/src/agent/steps.test.js', 'app/src/agent/nlm1/vocabulary.json'] })
    expect(g.outOfScopeType).toEqual(['app/src/agent/steps.test.js', 'app/src/agent/nlm1/vocabulary.json'])
  })

  it('the repo check names a failure of EVERY kind (one row per file)', () => {
    const g = { unlisted: ['u.js'], stale: ['s.js'], globbed: ['g/*.js'], bucketed: ['b.js'], outOfScopeType: ['t.json'] }
    expect(censusRows(g).map(r => r.split(':')[0])).toEqual(['u.js', 's.js', 'g/*.js', 'b.js', 't.json'])
  })

  it('scope: code files under app/src/agent only, never tests, fixtures or test helpers', () => {
    expect(['app/src/agent/a.js', 'app/src/agent/a.jsx', 'app/src/agent/a.mjs', 'app/src/agent/a.cjs', 'app/src/agent/a.ts', 'app/src/agent/a.tsx'].every(isCensusPath)).toBe(true)
    expect(['app/src/agent/a.test.js', 'app/src/agent/a.spec.jsx', 'app/src/agent/testing/h.jsx', 'app/src/agent/__fixtures__/f.js',
      'app/src/agent/a.json', 'app/src/agent/a.md', 'app/src/components/a.js'].some(isCensusPath)).toBe(false)
  })
})

describe('freeze census: the repo', () => {
  it('every non-test code file under app/src/agent is in a freeze bucket or on the declared out-of-scope list', () => {
    const census = readJson(CENSUS) || { outOfScope: [] }
    const g = censusGaps(agentPaths(), readJson(BASELINE), census)
    const rows = censusRows(g)
    if (rows.length) {
      throw new Error(`[phrase freeze census] ${rows.length} file(s) fail:\n  ${rows.join('\n  ')}\n\n` +
        'A NEW code file under app/src/agent must be measured by the freeze or declared out of it. If it reads the member\'s words ' +
        '(a phrase reader, routing words, an instant-path claim), it goes in a bucket of app/src/agent/qa/phraseFreeze.baseline.json; ' +
        'otherwise it goes on `outOfScope` in app/src/agent/qa/phraseFreezeCensus.json. Both are AUDIT\'s to author: say which, and why, in the PR.')
    }
  })
})
