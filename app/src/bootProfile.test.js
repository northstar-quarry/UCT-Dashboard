// (2026-12-04) The boot profiler in index.html (`uct-boot-profile`) runs ONLY for a browser that opted in
// (localStorage `uct.bootProfile.v1` = '1'), and never throws where the API is missing.
//   B1 not opted in: nothing is created (the members' default)
//   B2 opted in, with a Profiler: the profiler and the long-frame list are on window
//   B3 opted in, no Profiler (a browser without the API): nothing, no throw
// Mutation proof: the opt-in check removed -> B1 red.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'

const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8')
const m = html.match(/<script id="uct-boot-profile">([\s\S]*?)<\/script>/)
const run = () => { new Function(m[1])() }   // eslint-disable-line no-new-func

describe('the boot profiler', () => {
  beforeEach(() => { localStorage.clear(); delete window.__uctBootProfiler; delete window.__uctBootLoaf })
  afterEach(() => { delete globalThis.Profiler })
  it('NON-VACUITY: the script is in index.html', () => { expect(m).toBeTruthy() })
  it('B1 not opted in: nothing', () => {
    globalThis.Profiler = function Profiler() { this.made = true }
    run()
    expect(window.__uctBootProfiler).toBeUndefined()
    expect(window.__uctBootLoaf).toBeUndefined()
  })
  it('B2 opted in: the profiler and the long-frame list', () => {
    localStorage.setItem('uct.bootProfile.v1', '1')
    globalThis.Profiler = function Profiler(o) { this.o = o }
    run()
    expect(window.__uctBootProfiler.o.sampleInterval).toBe(1)
    expect(Array.isArray(window.__uctBootLoaf)).toBe(true)
  })
  it('B3 opted in, no Profiler: nothing, no throw', () => {
    localStorage.setItem('uct.bootProfile.v1', '1')
    expect(run).not.toThrow()
    expect(window.__uctBootProfiler).toBeUndefined()
  })
})
