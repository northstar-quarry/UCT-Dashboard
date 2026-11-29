// M1 PR1 · REVERT-ALONE, from real runs (design §5 PR1 table). Each mutation reverts ONE guard in the real source, runs the
// census tests, records which fail, and restores the file byte for byte. Run from app/:
//   node src/agent/ledger/__census__/revertAlone.mjs            (never while another run reads useAgent.js)
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const UA = 'src/agent/useAgent.js'
const TESTS = ['src/agent/ledger/__census__/census.test.js', 'src/agent/ledger/__census__/routeCensus.test.jsx', 'src/agent/ledger/__census__/hookEntries.test.jsx', 'src/agent/ledger/__census__/abandoned.test.jsx']
const MUTATIONS = [
  { guard: 'the dismiss wrap', expect: 'entry census', file: UA,
    from: "    dismiss: ledgerEntry('dismiss', () => dismiss({ member: null }), { busy: () => lockRef.current, voidReturn: true }),",
    to: '    dismiss: () => { if (!lockRef.current) dismiss({ member: null }) },' },
  { guard: 'the onRecord funnel', expect: 'route census (records not counted)', file: UA, from: '    L().onRecord(body)\n', to: '' },
  { guard: "the pre-try L().close() (the 'unclear' return)", expect: 'return census', file: UA,
    from: "      L().close()\n      releaseLock()\n      turnEnd()\n      return\n", to: '      releaseLock()\n      turnEnd()\n      return\n' },
  { guard: 'a new unmapped record kind', expect: 'kind census', file: UA, from: "outcomeData: { kind: 'dismissed' }", to: "outcomeData: { kind: 'dismissed-quietly' }" },
  { guard: 'the busy row on the send lock', expect: 'return census / hook entries (busy)', file: UA,
    from: "    if (!text || lockRef.current) { L().busy('send', text); return }", to: '    if (!text || lockRef.current) return' },
  { guard: 'the abandon-on-unmount hook', expect: 'abandoned (row left open)', file: UA,
    from: '    return () => { L().abandon() }\n', to: '    return () => {}\n' },
]

const results = []
for (const m of MUTATIONS) {
  const orig = fs.readFileSync(m.file)
  const src = orig.toString('utf8').replace(/\r\n/g, '\n')        // CRLF-proof (the anchors are LF); the original bytes are restored
  if (src.split(m.from).length !== 2) { results.push({ guard: m.guard, error: 'anchor not found exactly once' }); continue }
  fs.writeFileSync(m.file, src.replace(m.from, m.to))
  let out = ''
  try { out = execSync(`npx vitest run ${TESTS.join(' ')} --maxWorkers=2 --no-cache`, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) } catch (e) { out = `${e.stdout || ''}${e.stderr || ''}` } finally { fs.writeFileSync(m.file, orig) }
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '')
  const failed = [...plain.matchAll(/FAIL\s+(\S+)\s+>\s+(.+)$/gm)].map(x => `${x[1].split('/').pop()} > ${x[2].trim()}`)
  results.push({ guard: m.guard, expect: m.expect, failed: [...new Set(failed)] })
}
if (fs.readFileSync(UA, 'utf8').includes('dismissed-quietly')) throw new Error('restore failed')
for (const r of results) console.log(`REVERT ${r.guard} → expect ${r.expect}\n   failed: ${r.error || (r.failed.length ? r.failed.join('\n           ') : '(NOTHING — the guard is not covered)')}`)
