// @vitest-environment node
// A page's preload list names only what is not loaded yet (scripts/leanPreload.mjs).
import { describe, expect, it } from 'vitest'
import { leanPreload, staticClosure } from '../../scripts/leanPreload.mjs'
import config from '../../vite.config.js'

const chunk = (fileName, imports = [], dynamicImports = [], isEntry = false) => ({ type: 'chunk', fileName, imports, dynamicImports, isEntry })
const BUNDLE = Object.fromEntries([
  chunk('index.js', ['react.js', 'swr.js'], ['page.js'], true),
  chunk('react.js'), chunk('swr.js', ['react.js']),
  chunk('page.js', ['shared.js', 'react.js'], ['panel.js', 'late.js']),
  chunk('shared.js', ['deep.js']), chunk('deep.js', ['page.js']),   // a circle, as real bundles have
  chunk('panel.js', ['shared.js', 'table.js', 'swr.js']), chunk('table.js'), chunk('late.js'),
].map((c) => [c.fileName, c]))
const ready = (bundle = BUNDLE) => { const l = leanPreload(); l.plugin.generateBundle.handler({}, { ...bundle, 'a.css': { type: 'asset', fileName: 'a.css' } }); return l }
const js = (hostId) => ({ hostId, hostType: 'js' })

describe('the preload lists', () => {
  it('drop what the asking chunk or the entry has already loaded, and keep the rest in order', () => {
    const l = ready()
    expect(l.resolveDependencies('page.js', ['page.js', 'shared.js', 'deep.js', 'react.js'], js('index.js'))).toEqual(['page.js', 'shared.js', 'deep.js'])
    expect(l.resolveDependencies('panel.js', ['panel.js', 'shared.js', 'deep.js', 'page.js', 'table.js', 'swr.js', 'react.js'], js('page.js'))).toEqual(['panel.js', 'table.js'])
  })

  it('keep a file that only an import() reaches: nothing says it has loaded', () => {
    expect(ready().resolveDependencies('late.js', ['late.js', 'panel.js'], js('page.js'))).toEqual(['late.js', 'panel.js'])
  })

  it('leave index.html, an unknown chunk and a build with two entries alone', () => {
    const l = ready()
    expect(l.resolveDependencies('index.js', ['react.js'], { hostId: 'index.html', hostType: 'html' })).toEqual(['react.js'])
    expect(l.resolveDependencies('page.js', ['react.js'], js('nobody.js'))).toEqual(['react.js'])
    const two = ready({ ...BUNDLE, 'other.js': chunk('other.js', [], [], true) })
    expect(two.resolveDependencies('table.js', ['table.js', 'swr.js'], js('page.js'))).toEqual(['table.js', 'swr.js'])
  })

  it('a closure is static imports only', () => {
    const imports = new Map(Object.values(BUNDLE).map((c) => [c.fileName, c.imports]))
    expect([...staticClosure(imports, 'page.js')].sort()).toEqual(['deep.js', 'page.js', 'react.js', 'shared.js'])
  })

  it('is wired: one instance gives the build both the graph and the filter', () => {
    const plugin = config.plugins.flat().find((p) => p?.name === 'uct-lean-preload')
    plugin.generateBundle.handler({}, BUNDLE)
    expect(config.build.modulePreload.resolveDependencies('panel.js', ['panel.js', 'react.js'], js('page.js'))).toEqual(['panel.js'])
  })
})
