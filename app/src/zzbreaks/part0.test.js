// @vitest-environment node
import { it, expect, beforeAll, afterAll } from 'vitest'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
const muts = JSON.parse(fs.readFileSync('src/zzbreaks/part0.json', 'utf8'))
const LOCK = '/tmp/zzbreaks.lock', OUT = '../remote-out'
beforeAll(async () => { fs.mkdirSync(OUT, { recursive: true }); for (;;) { try { fs.mkdirSync(LOCK); return } catch { await new Promise((r) => setTimeout(r, 1000)) } } }, 2_400_000)
afterAll(() => fs.rmdirSync(LOCK))
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VITEST|TINYPOOL|NODE_OPTIONS|NODE_ENV|TEST$|MODE$|DEV$|PROD$|SSR$|BASE_URL$)/.test(k)))
async function run(name, tests, more = {}) {
  const f = `/tmp/zz-${name}.json`
  fs.rmSync(f, { force: true })
  let log = ''
  await new Promise((r) => { const p = spawn(process.execPath, ['node_modules/vitest/vitest.mjs', 'run', ...tests, '--reporter=json', `--outputFile=${f}`], { env: { ...env, ...more } }); p.stdout.on('data', (d) => { log += d }); p.stderr.on('data', (d) => { log += d }); p.on('close', r) })
  if (!fs.existsSync(f)) return { red: [], green: 0, broken: [log.slice(-1500)] }
  const j = JSON.parse(fs.readFileSync(f, 'utf8')), all = j.testResults.flatMap((t) => t.assertionResults)
  return { red: all.filter((a) => a.status === 'failed').map((a) => a.fullName), green: all.filter((a) => a.status === 'passed').length,
    broken: j.testResults.filter((t) => !t.assertionResults.length || (t.status === 'failed' && !t.assertionResults.some((a) => a.status === 'failed'))).map((t) => `${t.name}: ${String(t.message).slice(0, 600)}`) }
}
const note = (name, r) => fs.appendFileSync(`${OUT}/part0.jsonl`, JSON.stringify({ name, ...r }) + '\n')
it('CONTROL unbroken: green', async () => {
  const r = await run('control0', [...new Set(muts.flatMap((m) => m.tests))]); note('control0', r)
  expect(r.broken).toEqual([]); expect(r.red).toEqual([]); expect(r.green).toBeGreaterThan(0)
}, 1_200_000)
it.each(muts)('$name', async (m) => {
  const f = `../${m.file}`, was = fs.readFileSync(f, 'utf8'), s = was.replaceAll('\r\n', '\n')
  expect(s.split(m.old).length).toBe(2)
  let r
  if (m.env) { r = await run(m.name, m.tests, m.env); note(m.name, r); expect(r.broken).toEqual([]); expect(r.red).toEqual([]); expect(r.green).toBeGreaterThan(0); return }   // (unbroken, another environment)
  try { fs.writeFileSync(f, s.replace(m.old, () => m.new)); r = await run(m.name, m.tests) } finally { fs.writeFileSync(f, was) }
  note(m.name, r)
  expect(r.broken, 'a file did not load').toEqual([])
  expect(r.red.length, 'SURVIVED').toBeGreaterThan(0)
  expect(m.expect.filter((e) => !r.red.some((n) => n.includes(e))), `stayed green; red: ${r.red.join(' | ').slice(0, 900)}`).toEqual([])
}, 900_000)
