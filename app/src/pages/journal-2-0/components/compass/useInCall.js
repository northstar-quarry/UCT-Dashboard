import { useContext } from 'react'
import { VoiceContext } from '../../../../context/VoiceContext'

/** The voice call with Compass: `can` (the app's voice provider is there), `on`, and `opening` while it connects. */
export default function useInCall() {
  const voice = useContext(VoiceContext)
  const on = voice?.mode === 'c' && voice.status !== 'idle' && voice.status !== 'error'
  return { can: !!voice, on, opening: on && voice.status === 'connecting' }
}
