// The member's own color tags, { SYM: color key }, for a place that shows them and changes none. Same key as
// useTickerTags, so a tag set there is seen here at once.
import useSWR from 'swr'
import { useAuth } from '../context/AuthContext'

const fetcher = url => fetch(url).then(r => r.ok ? r.json() : {})
const NONE = {}

export default function useMyTags() {
  const { user } = useAuth()
  const { data, mutate } = useSWR(user ? '/api/ticker-tags' : null, fetcher, { dedupingInterval: 5000 })
  return { tags: data && typeof data === 'object' && !Array.isArray(data) ? data : NONE, mutate }
}
