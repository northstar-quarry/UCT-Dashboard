// The two boxes over the Compass button: a live talk with the way to end it, and the notice after something failed.
// Apart from GlobalVoiceLayer because its test cannot load that one (the wake word's package has no entry a test can resolve).
import { useVoice } from '../../context/VoiceContext'
import TranscriptBubble from './TranscriptBubble'
import VoiceErrorBanner from './VoiceErrorBanner'

export default function VoiceBoxes({ connect, disconnect }) {
  const { mode, sessionContext, replayReadAloud, resume, stop } = useVoice()
  // Something read aloud (mode 'a') is read again, or stopped. Both of the notice's buttons were the talk's: "Try again" opened the
  // microphone, and "Dismiss" did nothing, because there was no talk to end.
  const again = async () => {
    if (mode === 'a') { if (!replayReadAloud()) resume(); return }
    const context = sessionContext || 'global'
    await disconnect()   // what is left of the talk that broke off; with one still open, connect would only end it
    connect(context)
  }
  return (
    <>
      <TranscriptBubble onEnd={disconnect} />
      <VoiceErrorBanner onRetry={again} onDismiss={mode === 'a' ? stop : disconnect} />
    </>
  )
}
