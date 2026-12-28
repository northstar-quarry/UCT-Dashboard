import { useContext, useEffect } from 'react'
import { VoiceContext } from '../../../../context/VoiceContext'

const NOTHING = []

/**
 * The voice call with Compass: `can` (the app's voice provider is there), `on`, `opening` while it connects, `speaking` while
 * Compass talks, and `words`, the last of what was said (`{ role, text }`, with what is being said right now at the end).
 */
export default function useInCall() {
  const voice = useContext(VoiceContext)
  const on = voice?.mode === 'c' && voice.status !== 'idle' && voice.status !== 'error'
  const speaking = on && voice.status === 'speaking_assistant'
  const now = speaking && voice.partialAssistant ? [{ role: 'assistant', text: voice.partialAssistant }] : NOTHING
  return { can: !!voice, on, opening: on && voice.status === 'connecting', speaking, words: on ? [...(voice.rollingTranscript || NOTHING), ...now] : NOTHING }
}

/**
 * While `ref` (the page's own line about the call, with the way to end it) is on screen, the box that floats over the Compass
 * button stays away (TranscriptBubble.module.css): two boxes said the same, and on a phone one lay over the message field.
 */
export function useCallShownHere(ref, on) {
  useEffect(() => {
    const el = ref.current
    if (!on || !el) return undefined
    const root = document.documentElement
    const say = (here) => root.toggleAttribute('data-call-on-page', here)
    if (typeof IntersectionObserver === 'undefined') { say(true); return () => say(false) }
    const seen = new IntersectionObserver((all) => say(all[all.length - 1].isIntersecting), { threshold: .6 })
    seen.observe(el)
    return () => { seen.disconnect(); say(false) }
  }, [ref, on])
}
