import { useEffect, useRef, useState } from 'react'
import { IconShare } from './icons'
import { sharePost } from './sharePost'

// The Floor's Share button (feed card and post page): one component so both do the same thing (sharePost.js).
export default function ShareButton({ post, withLabel = false }) {
  const [note, setNote] = useState('')
  const timer = useRef(null)
  useEffect(() => () => clearTimeout(timer.current), [])
  const click = async (e) => {
    e.stopPropagation()
    const out = await sharePost(post)
    const say = out === 'copied' ? 'Link copied' : out === 'failed' ? 'Could not share' : ''
    setNote(say)
    clearTimeout(timer.current)
    if (say) timer.current = setTimeout(() => setNote(''), 2500)
  }
  return (
    <button type="button" className="act-btn" aria-label={note || 'Share this post'} onClick={click}>
      <IconShare size={16} />{note ? ` ${note}` : withLabel ? ' Share' : null}
    </button>
  )
}
