/** What the member has used on their trades, on all of their accounts: the setups, the mistakes or the feelings. `field` null: it asks for nothing. */
import useSWR from 'swr'
import { DEFS_URL, getJson } from '../lib/builtWidgets'

// A read that failed is an error, never an empty list: until 2026-12-31 a member with fifty tagged trades was told on a weak connection
// that they had not used a setup yet. No answer at all is the connection's fault, and a TypeError is how LoadFailed knows.
async function read(url) {
  const got = await getJson(url)
  if (!got.ok) throw got.status ? new Error(got.code) : new TypeError(got.code)
  return Array.isArray(got.data.values) ? got.data.values.filter((v) => typeof v === 'string') : []
}

export default function useUsedTags(field) {
  return useSWR(field ? `${DEFS_URL}/vocabulary?field=${field}` : null, read, { revalidateOnFocus: false })
}
