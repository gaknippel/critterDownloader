import { useRef } from 'react'
import { Volume1, Volume2, VolumeX } from 'lucide-react'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import Hint from '@/components/Hint'
import { setMasterVolume, useMasterVolume } from '@/lib/volume'

// master volume, always reachable next to the sidebar toggle
export default function VolumeControl() {
  const volume = useMasterVolume()
  const beforeMute = useRef(1) // level to restore when unmuting
  const Icon = volume === 0 ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const percent = Math.round(volume * 100)

  const toggleMute = () => {
    if (volume > 0) {
      beforeMute.current = volume
      setMasterVolume(0)
    } else {
      setMasterVolume(beforeMute.current || 1)
    }
  }

  return (
    <Popover>
      <Hint label={`master volume · ${percent}%`}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="master volume"
            className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Icon className="size-5" />
          </button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent side="bottom" align="start" sideOffset={8} className="flex w-60 items-center gap-2 p-3">
        <button
          type="button"
          onClick={toggleMute}
          aria-label={volume === 0 ? 'unmute' : 'mute'}
          className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
          <Icon className="size-4" />
        </button>
        <input
          type="range"
          min={0}
          max={1}
          step={0.01}
          value={volume}
          onChange={(e) => setMasterVolume(Number(e.target.value))}
          className="flex-1 accent-primary"
          aria-label="master volume"
        />
        <span className="w-9 text-right text-xs tabular-nums">{percent}%</span>
      </PopoverContent>
    </Popover>
  )
}
