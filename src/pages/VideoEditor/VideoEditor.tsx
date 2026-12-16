import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { convertFileSrc, invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { toast } from 'sonner'
import { ArrowLeftToLine, ArrowRightToLine, FolderOpen, Pause, Play, Save } from 'lucide-react'
import Hint from '@/components/Hint'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { type Region, formatTime } from '@/lib/audio'
import { useMasterVolume } from '@/lib/volume'

const panel = 'rounded-xl border bg-background/60 backdrop-blur-sm'
const VIDEO_EXTS = ['mp4', 'mkv', 'webm', 'mov']
const RULER_STEPS = [1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600]
const FRAME = 1 / 30 // what , and . step by (the real frame rate isn't known here)

export default function VideoEditor() {
  const [params] = useSearchParams()
  const [path, setPath] = useState<string | null>(params.get('file'))
  const [src, setSrc] = useState<string | null>(null)
  const [duration, setDuration] = useState(0)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [selection, setSelection] = useState<Region | null>(null)
  const [progress, setProgress] = useState<number | null>(null) // export, 0..1; null when not exporting
  const [format, setFormat] = useState<'mp4' | 'webm'>('mp4')
  const [dropping, setDropping] = useState(false)
  const [previews, setPreviews] = useState<{ t: number; src: string; img: HTMLImageElement }[]>([])
  const [peek, setPeek] = useState<string | null>(null) // snapshot shown over the video while a drag waits for the exact frame
  const video = useRef<HTMLVideoElement>(null)
  const pending = useRef<number | null>(null) // newest spot asked for while a seek was still running
  const timeline = useRef<HTMLDivElement>(null)
  const fileName = path?.split(/[\\/]/).pop() ?? ''

  useEffect(() => {
    const file = params.get('file')
    if (file) setPath(file)
  }, [params])

  // files dragged in from explorer arrive as a tauri window event (with real paths), not as html drop events
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') setDropping(true)
      else if (payload.type === 'leave') setDropping(false)
      else if (payload.type === 'drop') {
        setDropping(false)
        const file = payload.paths.find((p) => VIDEO_EXTS.includes(p.split('.').pop()?.toLowerCase() ?? ''))
        if (file) setPath(file)
        else toast.error(`that's not a video file the editor can open (${VIDEO_EXTS.join(', ')})`)
      }
    })
    return () => {
      unlisten.then((fn) => fn())
    }
  }, [])

  // the webview may only stream files the app has allowed, so ask for this one, then point the player at it
  useEffect(() => {
    if (!path) return
    let cancelled = false
    setSrc(null)
    setDuration(0)
    setTime(0)
    setSelection(null)
    setPreviews([])
    setPeek(null)
    invoke('open_video', { path }).then(
      () => {
        if (cancelled) return
        setSrc(convertFileSrc(path))
        // scrubbing snapshots load in the background; until they're ready dragging just shows exact frames
        invoke<[number, string][]>('video_previews', { path }).then(
          (list) => {
            if (cancelled) return
            // loaded up front (and kept referenced) so the first drag doesn't wait on them
            setPreviews(list.map(([t, p]) => { const img = new Image(); img.src = convertFileSrc(p); return { t, src: img.src, img } }))
          },
          (error) => console.error('scrubbing previews:', error)
        )
      },
      (error) => !cancelled && toast.error(`couldn't open that file: ${error}`)
    )
    return () => {
      cancelled = true
    }
  }, [path])

  const masterVolume = useMasterVolume()
  useEffect(() => {
    if (video.current) video.current.volume = masterVolume
  }, [masterVolume, src])

  // while playing, follow the video every frame (its timeupdate event only comes ~4 times a second) and stop at the selection's end
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = () => {
      const v = video.current
      if (!v) return
      if (selection && v.currentTime >= selection.end) {
        v.pause()
        v.currentTime = selection.end
      }
      setTime(v.currentTime)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing, selection])

  // one seek at a time, newest wins: setting currentTime on every mouse move piled up seeks, each decoding from the
  // last keyframe, and the video fell behind the drag
  const seek = (t: number) => {
    const v = video.current
    if (!v || !duration) return
    t = Math.max(0, Math.min(duration, t))
    setTime(t)
    if (v.seeking) pending.current = t
    else v.currentTime = t
  }
  const onSeeked = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    if (pending.current === null) return setPeek(null) // caught up: the exact frame replaces the snapshot
    e.currentTarget.currentTime = pending.current
    pending.current = null
  }

  // while dragging, if the video is still decoding an earlier spot, the nearest snapshot shows instead until it catches up
  const scrub = (t: number) => {
    if (video.current?.seeking && previews.length) {
      const near = previews.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a))
      setPeek(near.src)
    }
    seek(t)
  }

  const togglePlay = () => {
    const v = video.current
    if (!v || !duration) return
    if (!v.paused) return v.pause()
    // with a selection, play just that part (from its start, unless the playhead is already inside it)
    if (selection && (v.currentTime < selection.start || v.currentTime >= selection.end - 0.05)) v.currentTime = selection.start
    v.play()
  }

  const select = (start: number, end: number) => {
    if (end - start > 0.05) setSelection({ start, end })
  }
  const markStart = () => select(time, selection && selection.end > time ? selection.end : duration)
  const markEnd = () => select(selection && selection.start < time ? selection.start : 0, time)

  // space = play/pause, i/o = start/end at the playhead, arrows = 5s, , and . = a frame (unless typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, button') || e.ctrlKey || e.metaKey || e.altKey) return
      const action = {
        Space: togglePlay,
        KeyI: markStart,
        KeyO: markEnd,
        ArrowLeft: () => seek(time - 5),
        ArrowRight: () => seek(time + 5),
        Comma: () => seek(time - FRAME),
        Period: () => seek(time + FRAME),
      }[e.code]
      if (!action) return
      e.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // drag on the timeline to select (the video follows along so you can see where you're cutting), click to jump there
  const onTimelinePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!duration) return
    const el = e.currentTarget
    const rect = el.getBoundingClientRect()
    const timeAt = (clientX: number) => Math.max(0, Math.min(duration, ((clientX - rect.left) / rect.width) * duration))
    const anchor = timeAt(e.clientX)
    const startX = e.clientX
    video.current?.pause()
    seek(anchor)
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) < 3) return
      const t = timeAt(ev.clientX)
      setSelection({ start: Math.min(anchor, t), end: Math.max(anchor, t) })
      scrub(t)
    }
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
      if (Math.abs(ev.clientX - startX) < 3) setSelection(null)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  // drag a selection's end to trim it, like a clip's edge in premiere; the video shows the frame you're on
  const onHandlePointerDown = (edge: 'start' | 'end') => (e: React.PointerEvent<HTMLDivElement>) => {
    e.stopPropagation() // not a new selection
    if (!selection || !timeline.current) return
    const el = e.currentTarget
    const rect = timeline.current.getBoundingClientRect()
    const other = edge === 'start' ? selection.end : selection.start
    video.current?.pause()
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      const t = ((ev.clientX - rect.left) / rect.width) * duration
      // an end can't pass the other one
      const at = edge === 'start' ? Math.max(0, Math.min(t, other - 0.1)) : Math.min(duration, Math.max(t, other + 0.1))
      setSelection(edge === 'start' ? { start: at, end: other } : { start: other, end: at })
      scrub(at)
    }
    const up = () => {
      el.removeEventListener('pointermove', move)
      el.removeEventListener('pointerup', up)
    }
    el.addEventListener('pointermove', move)
    el.addEventListener('pointerup', up)
  }

  const openFile = async () => {
    const picked = await open({ multiple: false, filters: [{ name: 'video', extensions: VIDEO_EXTS }] })
    if (picked) setPath(picked)
  }

  // the selection as "name (clip).ext", or with nothing selected the whole video (a straight mp4 -> webm conversion)
  const exportVideo = async () => {
    const range = selection ?? { start: 0, end: duration }
    video.current?.pause()
    setProgress(0)
    const unlisten = await listen<number>('video-export-progress', (e) => setProgress(e.payload))
    try {
      const out = await invoke<string>('export_video', { input: path, ...range, format, suffix: selection ? '(clip)' : '' })
      toast.success('saved!', {
        description: out.split(/[\\/]/).pop(),
        action: { label: 'show in folder', onClick: () => revealItemInDir(out) },
      })
    } catch (error) {
      toast.error(`export failed: ${error}`)
    } finally {
      unlisten()
      setProgress(null)
    }
  }

  const pct = (t: number) => `${(t / duration) * 100}%`
  const step = RULER_STEPS.find((s) => duration / s <= 8) ?? 7200
  // no label right at the end, where it would hang off the timeline
  const ticks = duration ? Array.from({ length: Math.floor(duration / step) + 1 }, (_, i) => i * step).filter((t) => t < duration * 0.95) : []

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-8 pb-10 pt-6">
      {dropping && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-2 border-primary bg-background/90">
          <span className="text-sm">drop to open</span>
        </div>
      )}
      <div className="flex items-center justify-between gap-4">
        <h1 className="w-fit rounded-md bg-background/25 px-2 py-0.5 text-4xl tracking-tight backdrop-blur-sm">video editor</h1>
        <Button variant="outline" onClick={openFile} className="gap-2 bg-background/70">
          <FolderOpen className="size-4" /> open video file
        </Button>
      </div>

      {!path && (
        <button
          type="button"
          onClick={openFile}
          className={cn(
            'flex flex-col items-center gap-1 border bg-background/80 px-6 py-12 transition-colors',
            dropping ? 'border-primary' : 'border-border hover:border-foreground/50'
          )}
        >
          <span className="text-sm">drop a video here, or click to browse</span>
          <span className="text-xs text-muted-foreground">mp4 · mkv · webm · mov</span>
        </button>
      )}
      {path && !duration && <p className="text-sm text-muted-foreground">loading {fileName}…</p>}

      {src && (
        <section className={cn(panel, 'flex flex-col gap-2 p-4', !duration && 'hidden')}>
          <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
            <Hint label={path}>
              <span className="truncate">{fileName}</span>
            </Hint>
            <span className="shrink-0">
              {selection
                ? `${formatTime(selection.start)} → ${formatTime(selection.end)} (${formatTime(selection.end - selection.start)})`
                : `${formatTime(duration)} · drag the timeline to pick the part to keep, then drag its ends to trim`}
            </span>
          </div>
          <div className="relative">
            <video
              ref={video}
              src={src}
              onClick={togglePlay}
              onLoadedMetadata={(e) => setDuration(e.currentTarget.duration)}
              onPlay={() => setPlaying(true)}
              onPause={(e) => {
                setPlaying(false)
                setTime(e.currentTarget.currentTime)
              }}
              onSeeked={onSeeked}
              onError={() => toast.error("couldn't play this video here, its format may not be supported by the preview")}
              className="block max-h-[55vh] w-full cursor-pointer rounded-lg bg-black"
            />
            {peek && <img src={peek} alt="" className="pointer-events-none absolute inset-0 size-full rounded-lg bg-black object-contain" />}
          </div>

          {/* time labels, then the timeline: selection + playhead */}
          <div className="relative mt-1 h-4 text-[10px] text-muted-foreground">
            {ticks.map((t) => (
              <span key={t} className="absolute border-l pl-1 font-mono" style={{ left: pct(t) }}>
                {formatTime(t).replace(/\.\d+$/, '')}
              </span>
            ))}
          </div>
          <div
            ref={timeline}
            onPointerDown={onTimelinePointerDown}
            className="relative h-12 cursor-crosshair touch-none overflow-hidden rounded-md border bg-muted"
            aria-label="timeline, drag to select, drag the selection's ends to trim, click to move the playhead"
          >
            {selection && (
              <div
                className="absolute inset-y-0 border-y-2 border-primary bg-primary/30"
                style={{ left: pct(selection.start), width: pct(selection.end - selection.start) }}
              >
                {(['start', 'end'] as const).map((edge) => (
                  <div
                    key={edge}
                    onPointerDown={onHandlePointerDown(edge)}
                    aria-label={`drag to trim the ${edge}`}
                    className={cn(
                      'group absolute inset-y-0 flex w-3 cursor-ew-resize items-center justify-center bg-primary',
                      edge === 'start' ? 'left-0 rounded-l-sm' : 'right-0 rounded-r-sm'
                    )}
                  >
                    <div className="h-4 w-0.5 rounded-full bg-primary-foreground/60 transition-[height] group-hover:h-6" />
                  </div>
                ))}
              </div>
            )}
            <div className="pointer-events-none absolute inset-y-0 w-px bg-foreground" style={{ left: pct(time) }} />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Hint label={playing ? 'pause (space)' : selection ? 'plays the selection (space)' : 'play (space)'}>
              <Button size="sm" onClick={togglePlay} className="w-24 gap-1.5">
                {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                {playing ? 'pause' : 'play'}
              </Button>
            </Hint>
            <span className="w-20 text-xs tabular-nums text-muted-foreground">{formatTime(time)}</span>
            <Hint label="start the selection at the playhead (i)">
              <Button size="sm" variant="outline" onClick={markStart} className="gap-1.5 bg-background/70">
                <ArrowLeftToLine className="size-4" /> start here
              </Button>
            </Hint>
            <Hint label="end the selection at the playhead (o)">
              <Button size="sm" variant="outline" onClick={markEnd} className="gap-1.5 bg-background/70">
                <ArrowRightToLine className="size-4" /> end here
              </Button>
            </Hint>
            {selection && (
              <Button size="sm" variant="ghost" onClick={() => setSelection(null)} className="text-xs text-muted-foreground">
                clear selection
              </Button>
            )}
            <span className="ml-auto text-[11px] text-muted-foreground">← → 5s · , . one frame</span>
          </div>
        </section>
      )}

      {src && duration > 0 && (
        <div className="flex items-center justify-end gap-3">
          {progress !== null && <span className="text-xs text-muted-foreground">long videos can take a while</span>}
          <div className="flex border bg-background/80 text-xs" role="radiogroup" aria-label="export format">
            {(['mp4', 'webm'] as const).map((f) => (
              <Hint key={f} label={f === 'mp4' ? 'plays anywhere, bigger file' : 'for websites: about half the size, looks the same'}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={format === f}
                  disabled={progress !== null}
                  onClick={() => setFormat(f)}
                  className={cn('px-3 py-2 transition-colors', format === f ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}
                >
                  .{f}
                </button>
              </Hint>
            ))}
          </div>
          <Hint label={`saves ${selection ? 'the selection' : 'the whole video'} as a new .${format} next to the original`}>
            <Button disabled={progress !== null} onClick={exportVideo} className="gap-2">
              <Save className="size-4" />
              {progress !== null ? `saving… ${Math.round(progress * 100)}%` : selection ? 'export selection' : 'export whole video'}
            </Button>
          </Hint>
        </div>
      )}
    </div>
  )
}
