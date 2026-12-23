import { it } from 'vitest'
import fs from 'node:fs'
import { runHalfOf } from '../runtimeObjects'
import { openDoor, paste } from './memberDoorRun.js'
const B='C:/Users/Patrick/deepvue-indicator-teardown/scratch-backup-2026-12-11/s558131075083/all/src'
const cap=JSON.parse(fs.readFileSync('C:/w/wt-clock/tests/fixtures/vendor/harness/hist-check-118-rddt-1d-2026-12-23.json','utf8'));const at=k=>cap.bars.fields.indexOf(k)
const bars=cap.bars.rows.map(r=>({t:new Date(r[at('time')]*1000).toISOString().slice(0,10),o:r[at('open')],h:r[at('high')],l:r[at('low')],c:r[at('close')],v:r[at('volume')]}))
it('x',()=>{openDoor()
 const [k,n]=process.env.PART.split('/').map(Number)
 for(const f of JSON.parse(fs.readFileSync('C:/w/inc76.json','utf8')).filter((_,i)=>i%n===k)){let o={f};const t=Date.now()
  try{const r=paste(fs.readFileSync(`${B}/${f}`,'utf8'),{bars});o.ok=r.ok;if(r.ok){const d=r.built.runHalfDeclined;o.minted=!!r.built.runHalf;o.decl=d&&d.code;o.why=d&&String(d.why).slice(0,260);o.half=runHalfOf(r.cols);o.host=!!r.built.definition.objects;o.live=r.objects&&r.objects.live&&r.objects.live.length;o.plots=r.plots.length;o.kind=r.built.definition.compute.kind}else o.why=String(r.reason).slice(0,200)}catch(e){o.err=String(e.message).slice(0,200)}
  o.ms=Date.now()-t;fs.appendFileSync('C:/w/half76.jsonl',JSON.stringify(o)+'\n')}
},1800000)
