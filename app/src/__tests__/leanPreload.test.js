// @vitest-environment node
// A page's preload list names only what is not loaded yet (scripts/leanPreload.mjs).
import { afterAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build } from 'vite'
import { FILES_ONLY, buildsTheApp, leanPreload, listedFor, staticClosure } from '../../scripts/leanPreload.mjs'
import config from '../../vite.config.js'

const chunk = (fileName, imports = [], dynamicImports = [], isEntry = false) => ({ type: 'chunk', fileName, imports, dynamicImports, isEntry })
const BUNDLE = Object.fromEntries([
  chunk('index.js', ['react.js', 'swr.js'], ['page.js'], true),
  chunk('react.js'), chunk('swr.js', ['react.js']),
  chunk('page.js', ['shared.js', 'react.js'], ['panel.js', 'late.js']),
  chunk('shared.js', ['deep.js']), chunk('deep.js', ['page.js']),   // a circle, as real bundles have
  chunk('panel.js', ['shared.js', 'table.js', 'swr.js']), chunk('table.js'), chunk('late.js'),
].map((c) => [c.fileName, c]))
const ready = (bundle = BUNDLE, options = { filesOnly: {} }) => { const l = leanPreload(options); l.plugin.generateBundle.handler({}, { ...bundle, 'a.css': { type: 'asset', fileName: 'a.css' } }); return l }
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

  it("give the empty module the list of the one it stands for, styles too, less what is loaded", () => {
    const [[stand, real]] = Object.entries(FILES_ONLY)
    const bundle = { ...BUNDLE,
      'page.js': { ...BUNDLE['page.js'], dynamicImports: ['panel.js', 'late.js', 'stand.js'] },
      'stand.js': { ...chunk('stand.js'), moduleIds: [`C:\\repo\\app\\${stand.split('/').join('\\')}`] },
      'panel.js': { ...BUNDLE['panel.js'], moduleIds: ['/repo/app/src/x.js', `/repo/app/${real}`], viteMetadata: { importedCss: new Set(['panel.css']) } },
      'table.js': { ...BUNDLE['table.js'], viteMetadata: { importedCss: new Set(['table.css', 'panel.css']) } },
    }
    const l = ready(bundle, {})
    expect(l.resolveDependencies('stand.js', [], js('page.js'))).toEqual(['stand.js', 'panel.js', 'table.js', 'panel.css', 'table.css'])
    expect(l.resolveDependencies('panel.js', ['panel.js', 'react.js'], js('page.js')), 'the module itself, as ever').toEqual(['panel.js'])
    const { moduleIds: _gone, ...panel } = bundle['panel.js']
    expect(() => ready({ ...bundle, 'panel.js': panel }, {})).toThrow(/no chunk of this build holds .*ChartPane\.jsx/)
    const { moduleIds: _none, ...empty } = bundle['stand.js']
    expect(() => ready({ ...bundle, 'stand.js': empty }, {})).toThrow(/no chunk of this build holds .*chartPaneFiles\.js/)
  })

  it('name files that exist, and the empty module is empty', () => {
    const root = path.resolve(__dirname, '../..')
    for (const [stand, real] of Object.entries(FILES_ONLY)) {
      expect(fs.existsSync(path.join(root, real)), real).toBe(true)
      expect(fs.readFileSync(path.join(root, stand), 'utf8').replace(/^\/\/.*$/gm, '').trim()).toBe('export default true')
    }
  })

  it('is wired: one instance gives the build both the graph and the filter', () => {
    const plugin = config.plugins.flat().find((p) => p?.name === 'uct-lean-preload')
    const held = Object.fromEntries(Object.entries(FILES_ONLY).flat().map((mod, i) => [`held${i}.js`, { ...chunk(`held${i}.js`), moduleIds: [`/repo/app/${mod}`] }]))
    plugin.generateBundle.handler({}, { ...BUNDLE, ...held })
    expect(config.build.modulePreload.resolveDependencies('panel.js', ['panel.js', 'react.js'], js('page.js'))).toEqual(['panel.js'])
  })
})

// ⭐ The installed Vite's own builds of a small app, written to disk: a page that opens a chart on demand and fetches its files ahead through the
// empty module. A Vite that asks for its lists in another way, or writes them in another shape, is red here first.
describe('a real build', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'uct-lean-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
  const APP = {
    'main.js': "import { shared } from './shared.js'\nshared()\nimport('./page.js').then((m) => m.open())",
    'shared.js': "export const shared = () => document.title += 'shared'",
    'page.js': "import { shared } from './shared.js'\nexport const open = () => { shared(); return import('./stand.js').then(() => import('./chart.js')) }\nexport const later = () => import('./table.js')",
    'chart.js': "import './chart.css'\nimport { row } from './table.js'\nimport { axis } from './axis.js'\nimport { shared } from './shared.js'\nexport default () => row() + axis() + shared()",
    'chart.css': '.chart { color: red }',
    'table.js': "export const row = () => document.title += 'table'",
    'axis.js': "export const axis = () => document.title += 'axis'",
    'other.js': "import { axis } from './axis.js'\nexport const other = () => axis()",
    'stand.js': 'export default true',
  }
  let n = 0
  // `wired: false`: a Vite that never asks the plugin for a list
  // `page`: the html it builds (null: none named, Vite's index.html)
  const make = async (files = {}, { filesOnly = { 'stand.js': 'chart.js' }, wired = true, page = 'index.html', plugins = [] } = {}) => {
    const root = path.join(dir, `app${n += 1}`)
    fs.mkdirSync(root)
    for (const [f, code] of Object.entries({ ...APP, ...files })) fs.writeFileSync(path.join(root, f), code)
    fs.writeFileSync(path.join(root, page || 'index.html'), '<!doctype html><script type="module" src="/main.js"></script>')
    const lean = leanPreload({ filesOnly })
    const said = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const out = await build({ root, configFile: false, logLevel: 'silent', plugins: [...plugins, lean.plugin], build: { outDir: 'out', rollupOptions: { ...(page ? { input: { main: path.join(root, page) } } : {}), output: { manualChunks: (id) => (/[\\/](?:axis|table|shared|page)\.js$/.test(id) ? path.basename(id, '.js') : undefined) } }, ...(wired ? { modulePreload: { resolveDependencies: lean.resolveDependencies } } : {}) } })
      return { chunks: [out].flat()[0].output.filter((c) => c.type === 'chunk'), said: said.mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('leanPreload')) }
    } finally { said.mockRestore() }
  }
  const short = (list) => list?.map((f) => path.basename(f).replace(/-[\w-]{8}\./, '.')).sort()

  it('the empty module is given the files of the chart beside it, and the build says how many', async () => {
    const { chunks, said } = await make()
    const page = chunks.find((c) => c.name === 'page')
    const file = (name) => chunks.find((c) => c.name === name).fileName
    expect(short(listedFor(page.code, file('chart')))).toEqual(['axis.js', 'chart.css', 'chart.js', 'table.js'])
    expect(short(listedFor(page.code, file('stand')))).toEqual(['axis.js', 'chart.css', 'chart.js', 'stand.js', 'table.js'])
    expect(listedFor(page.code, file('table')), 'a file that needs no other has no list').toEqual([])
    expect(listedFor(page.code, 'assets/nobody.js')).toBe(null)
    expect(said).toEqual([expect.stringMatching(/fetches 3 scripts; .* names 3$/)])
  }, 60_000)

  it('stops when the empty module is not in it', async () => {
    await expect(make({ 'page.js': "export const open = () => import('./chart.js')" })).rejects.toThrow(/no chunk of this build holds stand\.js/)
  }, 60_000)

  const NEITHER = { 'page.js': "export const open = () => import('./other.js')" }
  it('a harness, which names another page: goes on with neither in it, and says so', async () => {
    const { said } = await make(NEITHER, { page: 'harness.html' })
    expect(said).toEqual([expect.stringMatching(/a build of another page, without chart\.js/)])
  }, 60_000)
  it("...but stops with one of the two in it, as the app's", async () => {
    await expect(make({ 'page.js': "export const open = () => import('./chart.js')" }, { page: 'harness.html' })).rejects.toThrow(/no chunk of this build holds stand\.js/)
  }, 60_000)
  it("the app's own build, index.html: stops with neither in it, named or by default", async () => {
    await expect(make(NEITHER, { page: 'index.html' })).rejects.toThrow(/no chunk of this build holds stand\.js/)
    await expect(make(NEITHER, { page: null })).rejects.toThrow(/no chunk of this build holds stand\.js/)
  }, 60_000)
  it("the app's own build whose module ids read otherwise: stops, though both files are in it", async () => {
    const suffixed = { name: 'ids-read-otherwise', enforce: 'pre', async resolveId(id, from) { const r = await this.resolve(id, from, { skipSelf: true }); return r && /\/(?:stand|chart)\.js$/.test(r.id) ? `${r.id}?v=2` : null } }
    await expect(make({}, { page: 'index.html', plugins: [suffixed] })).rejects.toThrow(/no chunk of this build holds stand\.js/)
  }, 60_000)
  it("the app's config is the app's build, and a harness's is not", () => {
    expect(buildsTheApp({ root: '/repo/app', build: config.build })).toBe(true)
    expect(buildsTheApp({ root: '/repo/app', build: { ...config.build, rollupOptions: { ...config.build.rollupOptions, input: { harness: 'rangepress-harness.html' } } } })).toBe(false)
    expect(buildsTheApp({ root: '/repo/app', build: { rollupOptions: { input: ['lab.html', '/repo/app/index.html'] } } })).toBe(true)
  })

  it('stops when the chart is not in it', async () => {
    await expect(make({ 'page.js': "export const open = () => import('./stand.js')" })).rejects.toThrow(/no chunk of this build holds chart\.js/)
  }, 60_000)

  it('stops when Vite does not ask for the lists', async () => {
    await expect(make({}, { wired: false })).rejects.toThrow(/lacks 3 of 3|lacks 4 of 4/)
  }, 60_000)

  it('stops when the chart is no longer a part of its own, with nothing to fetch', async () => {
    await expect(make({ 'chart.js': 'export default () => 1' }, {})).rejects.toThrow(/nothing to compare with/)
  }, 60_000)
})
