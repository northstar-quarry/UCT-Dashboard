// @vitest-environment node
// ⭐⭐ (2026-12-22, look-the-same (d)) EVERY USER DEFINITION A PARITY CASE CARRIES INSTALLS THROUGH THE REAL GATE. The install
// gate grew a required `meta.freshness` on the ast lane (GATE 6) after `ast_user_formula_sma20` was frozen: its definition was
// refused, the instance named no registered definition and was dropped, and the case measured 0 changed pixels on master.
// The harness can only report that as a wrong count, run by run, in a browser. This reads each case file the harness reads
// and asks `validateUserDefinitions` (the gate `installUserDefinitions` runs) about every definition in it: no errors, and
// every instance a case adds names a definition that installed. A placeholder case is held to it too: a definition that
// cannot install would give its first measured `expect` a count of nothing.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { validateUserDefinitions } from '../nativeRegistry.js'

const ROOT = path.resolve(process.cwd(), '..')
const FILES = ['tools/chart_parity_cases.json', 'tools/chart_parity_draws_cases.json']
const casesOf = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8')).cases
const fileDefs = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'app/src/pages/parityDefs', `${name}.json`), 'utf8'))
const defsOf = (c) => [...(c.userDefs || []), ...(c.userDefsFile ? fileDefs(c.userDefsFile) : [])]

describe('the user definitions the parity cases carry', () => {
  const all = FILES.flatMap((f) => casesOf(f).map((c) => [f, c])).filter(([, c]) => defsOf(c).length)
  it('there are some (the scan reads the files the harness reads)', () => {
    expect(all.map(([, c]) => c.name)).toEqual(expect.arrayContaining(['ast_user_formula_sma20', 'js_script_draws_line_label_table']))
  })
  for (const [f, c] of all) {
    it(`${c.name} (${path.basename(f)}): every definition installs, and every user instance names one`, () => {
      const { defs, errors } = validateUserDefinitions(defsOf(c))
      expect(errors).toEqual([])
      const installed = new Set(defs.map((d) => d.id))
      const wanted = [...(c.instancesB || []), ...(c.instancesA || [])].map((i) => i.defId).filter((id) => /^u_/.test(id))
      for (const id of wanted) expect(installed.has(id), id).toBe(true)
    })
  }
})
