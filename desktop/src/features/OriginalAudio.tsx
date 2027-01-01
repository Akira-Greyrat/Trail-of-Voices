import { AudioPlayer } from '../components/AudioPlayer'
import { token } from '../services/api'

export type Original = { handle: string; direct: boolean; fallback: string }

export function OriginalAudio({
  data,
  onPosition,
}: {
  data: Original
  onPosition?: (time: number) => void
}) {
  const base = 'cover/source/' + data.handle
  const path = base + '/audio'
  return (
    <AudioPlayer
      key={data.handle}
      path={path}
      stream={data.direct ? '/api/' + path + '?key=' + encodeURIComponent(token) : undefined}
      peaks={data.direct ? base + '/peaks' : undefined}
      onPosition={onPosition}
    />
  )
}
