import { useEffect, useState } from 'react'
import { Minus, Plus, ZoomIn } from 'lucide-react'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Button } from '@/components/ui/button'
import Hint from '@/components/Hint'

const KEY = 'critter-zoom'
const MIN = 0.5
const MAX = 2
const STEP = 0.1

const clampZoom = (z: number) => Math.round(Math.min(MAX, Math.max(MIN, z)) * 10) / 10

// whole-app zoom (the webview's own zoom, like ctrl +/- in a browser), remembered between launches
export default function ZoomControl() {
  const [zoom, setZoom] = useState(() => clampZoom(Number(localStorage.getItem(KEY)) || 1))

  useEffect(() => {
    localStorage.setItem(KEY, String(zoom))
    getCurrentWebview().setZoom(zoom).catch((e) => console.error('Failed to set zoom:', e))
  }, [zoom])

  // ctrl + / ctrl - / ctrl 0, anywhere in the app
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) return
      if (e.key === '=' || e.key === '+') setZoom((z) => clampZoom(z + STEP))
      else if (e.key === '-') setZoom((z) => clampZoom(z - STEP))
      else if (e.key === '0') setZoom(1)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const percent = Math.round(zoom * 100)

  return (
    <Popover>
      <Hint label={`zoom · ${percent}% (ctrl +/-)`}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label="zoom"
            className="flex size-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <ZoomIn className="size-5" />
          </button>
        </PopoverTrigger>
      </Hint>
      <PopoverContent side="bottom" align="start" sideOffset={8} className="flex w-auto items-center gap-1 p-2">
        <Button variant="ghost" size="icon" className="size-8" aria-label="zoom out" disabled={zoom <= MIN} onClick={() => setZoom((z) => clampZoom(z - STEP))}>
          <Minus className="size-4" />
        </Button>
        <span className="w-12 text-center text-sm tabular-nums">{percent}%</span>
        <Button variant="ghost" size="icon" className="size-8" aria-label="zoom in" disabled={zoom >= MAX} onClick={() => setZoom((z) => clampZoom(z + STEP))}>
          <Plus className="size-4" />
        </Button>
        <Button variant="outline" size="sm" className="ml-1 h-8 text-xs" disabled={zoom === 1} onClick={() => setZoom(1)}>
          reset
        </Button>
      </PopoverContent>
    </Popover>
  )
}
