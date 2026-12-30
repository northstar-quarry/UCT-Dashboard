// REVIEW SCRATCH (never merged): the versions under test. `cand` = the code to judge
import * as newPool from '../../lib/barsStreamManager'
import * as oldPool from '../../lib/zzold_barsStreamManager'
import * as fixPool from '../../lib/zzfix_barsStreamManager'
import { createBarStore as newStore } from './index'
import { createBarStore as oneStore } from './zzone_index'
import { createBarStore as twoStore } from './zztwo_index'
import { createBarStore as oldStore } from './zzold_index'
import { createBarStore as candStore } from './zznew_index'
import { createBarStore as candFixStore } from './zznewfix_index'
import { createBarStore as foStore } from './zzfo_index'
import { createPrefetch as foPf } from './zzfo_prefetch'
import { createPrefetch as newPf } from './prefetch'
import { createPrefetch as oldPf } from './zzold_prefetch'
import { createPrefetch as fixPf } from './zzfix_prefetch'
export const V = {
  headfix: { pool: newPool, createBarStore: foStore, createPrefetch: foPf },
  head: { pool: newPool, createBarStore: newStore, createPrefetch: newPf },
  // rule 3 with the trade's time; ...and `<=`; `just`: the server's candle that just closed, first on a new connection
  one: { pool: newPool, createBarStore: oneStore, createPrefetch: newPf },
  onejust: { pool: newPool, createBarStore: oneStore, createPrefetch: newPf, just: true },
  twojust: { pool: newPool, createBarStore: twoStore, createPrefetch: newPf, just: true },
  old: { pool: oldPool, createBarStore: oldStore, createPrefetch: oldPf },
  cand: { pool: fixPool, createBarStore: candStore, createPrefetch: fixPf },
  candfix: { pool: fixPool, createBarStore: candFixStore, createPrefetch: fixPf },
}
export const pools = [newPool, oldPool, fixPool]
