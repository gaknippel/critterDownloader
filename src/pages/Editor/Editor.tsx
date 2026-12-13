import { useEffect, useMemo, useRef, useState } from 'react'
import { pushAudioLevel, resetAudioEnergy } from '@/lib/audio-energy'
import { getMasterVolume, useMasterVolume } from '@/lib/volume'
import Hint from '@/components/Hint'
import { useSearchParams } from 'react-router-dom'
import { invoke } from '@tauri-apps/api/core'
import { open } from '@tauri-apps/plugin-dialog'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { toast } from 'sonner'
import { AudioWaveform, FolderOpen, Pause, Play, Scissors, SplitSquareHorizontal, ArrowUpToLine, Save } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { type Region, dbToGain, waveformPeaks, measureLevels, detectSounds, formatTime } from '@/lib/audio'

const panel = 'rounded-xl border bg-background/60 backdrop-blur-sm'
const AUDIO_EXTS = ['mp3', 'm4a', 'aac', 'opus', 'ogg', 'flac', 'wav']
const FLOOR_DB = -60 // bottom of the level meters
const HOLD_MS = 1000 // how long the meter's peak line stays up

const cssVar = (name: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim()

// size a canvas to its CSS box at device resolution and return a context in CSS pixels
function fitCanvas(canvas: HTMLCanvasElement) {
  const dpr = window.devicePixelRatio || 1
  const { width, height } = canvas.getBoundingClientRect()
  if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
    canvas.width = Math.round(width * dpr)
    canvas.height = Math.round(height * dpr)
  }
  const ctx = canvas.getContext('2d')!
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, width, height)
  return { ctx, width, height }
}

const dbToMeter = (db: number) => Math.max(0, Math.min(1, (db - FLOOR_DB) / -FLOOR_DB))

export default function Editor() {
  const [params] = useSearchParams()
  const [path, setPath] = useState<string | null>(params.get('file'))
  const [buffer, setBuffer] = useState<AudioBuffer | null>(null)
  const [loading, setLoading] = useState(false)
  const [selection, setSelection] = useState<Region | null>(null)
  const [cursor, setCursor] = useState(0)
  const [playhead, setPlayhead] = useState<number | null>(null)
  const [playing, setPlaying] = useState(false)
  const [gainDb, setGainDb] = useState(0)
  const [regions, setRegions] = useState<Region[]>([])
  const [exporting, setExporting] = useState(false)
  const [waveWidth, setWaveWidth] = useState(0)
  const [dropping, setDropping] = useState(false)

  // files dragged in from explorer arrive as a tauri window event (with real paths), not as html drop events
  useEffect(() => {
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') setDropping(true)
      else if (payload.type === 'leave') setDropping(false)
      else if (payload.type === 'drop') {
        setDropping(false)
        const file = payload.paths.find((p) => AUDIO_EXTS.includes(p.split('.').pop()?.toLowerCase() ?? ''))
        if (file) setPath(file)
        else toast.error(`that's not an audio file the editor can open (${AUDIO_EXTS.join(', ')})`)
      }
    })
    return () => {
      unlisten.then((fn) => fn())
    }
  }, [])

  const waveRef = useRef<HTMLCanvasElement>(null)
  const rulerRef = useRef<HTMLCanvasElement>(null)
  const meterRef = useRef<HTMLCanvasElement>(null)
  const spectrumRef = useRef<HTMLCanvasElement>(null)
  const audio = useRef<{
    ctx: AudioContext
    gain: GainNode
    master: GainNode // master volume, after the analysers so meters show the file's real level
    spectrum: AnalyserNode
    meters: AnalyserNode[]
    splitter?: ChannelSplitterNode
    source?: AudioBufferSourceNode
    startedAt: number
    offset: number
    raf: number
    holds: { db: number; at: number }[]
  } | null>(null)

  useEffect(() => {
    const file = params.get('file')
    if (file) setPath(file)
  }, [params])

  const channels = useMemo(
    () => (buffer ? Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)) : []),
    [buffer]
  )
  const duration = buffer?.duration ?? 0
  const range: Region = selection ?? { start: 0, end: duration }
  const gain = dbToGain(gainDb)
  const levels = useMemo(
    () => (buffer ? measureLevels(channels, buffer.sampleRate, range, gain) : null),
    [buffer, channels, range.start, range.end, gain]
  )
  const fileName = path?.split(/[\\/]/).pop() ?? ''

  // one audio graph per buffer: source -> gain -> (spectrum -> speakers) + (split -> one level analyser per channel)
  const getAudio = () => {
    if (audio.current) return audio.current
    const ctx = new AudioContext()
    const gainNode = ctx.createGain()
    const spectrum = ctx.createAnalyser()
    spectrum.fftSize = 4096
    spectrum.smoothingTimeConstant = 0.75
    const master = ctx.createGain()
    master.gain.value = getMasterVolume()
    gainNode.connect(spectrum).connect(master).connect(ctx.destination)
    audio.current = { ctx, gain: gainNode, master, spectrum, meters: [], startedAt: 0, offset: 0, raf: 0, holds: [] }
    return audio.current
  }

  // load + decode the file
  useEffect(() => {
    if (!path) return
    let cancelled = false
    setLoading(true)
    setBuffer(null)
    setSelection(null)
    setRegions([])
    setGainDb(0)
    setCursor(0)
    stop()
    ;(async () => {
      try {
        const bytes = await invoke<ArrayBuffer>('read_audio_file', { path })
        const a = getAudio()
        const decoded = await a.ctx.decodeAudioData(bytes)
        if (cancelled) return
        // rebuild per-channel meters for this file's channel count
        a.meters.forEach((m) => m.disconnect())
        if (a.splitter) a.gain.disconnect(a.splitter)
        const splitter = a.ctx.createChannelSplitter(decoded.numberOfChannels)
        a.gain.connect(splitter)
        a.splitter = splitter
        a.meters = Array.from({ length: decoded.numberOfChannels }, (_, i) => {
          const m = a.ctx.createAnalyser()
          m.fftSize = 1024
          splitter.connect(m, i)
          return m
        })
        a.holds = a.meters.map(() => ({ db: FLOOR_DB, at: 0 }))
        setBuffer(decoded)
      } catch (error) {
        if (!cancelled) toast.error(`couldn't open that file: ${error}`)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [path])

  // stop audio when leaving the page
  useEffect(
    () => () => {
      stop()
      audio.current?.ctx.close()
      audio.current = null
    },
    []
  )

  useEffect(() => {
    if (audio.current) audio.current.gain.gain.value = gain
  }, [gain])

  const masterVolume = useMasterVolume()
  useEffect(() => {
    if (audio.current) audio.current.master.gain.value = masterVolume
  }, [masterVolume])

  // track the waveform's width so peaks are computed once per pixel column
  useEffect(() => {
    const canvas = waveRef.current
    if (!canvas) return
    const observer = new ResizeObserver(() => setWaveWidth(canvas.getBoundingClientRect().width))
    observer.observe(canvas)
    return () => observer.disconnect()
  }, [buffer])

  const peaks = useMemo(
    () => (buffer && waveWidth ? waveformPeaks(channels, Math.round(waveWidth)) : null),
    [buffer, channels, waveWidth]
  )

  // draw the waveform, selection, detected sounds and playhead
  useEffect(() => {
    const canvas = waveRef.current
    if (!canvas || !peaks || !duration) return
    const { ctx, width, height } = fitCanvas(canvas)
    const mid = height / 2
    const toX = (t: number) => (t / duration) * width
    const primary = cssVar('--primary')
    const muted = cssVar('--muted-foreground')
    const clip = cssVar('--destructive')

    if (selection) {
      ctx.globalAlpha = 0.15
      ctx.fillStyle = primary
      ctx.fillRect(toX(selection.start), 0, toX(selection.end) - toX(selection.start), height)
      ctx.globalAlpha = 1
    }
    ctx.globalAlpha = 0.5
    ctx.fillStyle = primary
    for (const r of regions) ctx.fillRect(toX(r.start), 0, Math.max(2, toX(r.end) - toX(r.start)), 3)
    ctx.globalAlpha = 1

    for (let x = 0; x < peaks.max.length; x++) {
      const hi = peaks.max[x] * gain
      const lo = peaks.min[x] * gain
      const t = (x / peaks.max.length) * duration
      const inSel = !selection || (t >= selection.start && t <= selection.end)
      ctx.fillStyle = hi > 1 || lo < -1 ? clip : inSel ? primary : muted
      const top = mid - Math.min(1, hi) * mid
      const bottom = mid - Math.max(-1, lo) * mid
      ctx.fillRect(x, top, 1, Math.max(1, bottom - top))
    }

    const at = playhead ?? cursor
    ctx.fillStyle = cssVar('--foreground')
    ctx.fillRect(Math.round(toX(at)), 0, 1, height)
  }, [peaks, selection, regions, playhead, cursor, gain, duration])

  // draw meters (L/R peak with hold) and spectrum; called every frame while playing, once when stopped
  const drawAnalysis = (live: boolean) => {
    const a = audio.current
    const meterCanvas = meterRef.current
    const spectrumCanvas = spectrumRef.current
    if (!a || !meterCanvas || !spectrumCanvas) return
    const now = performance.now()

    const m = fitCanvas(meterCanvas)
    const count = Math.max(1, a.meters.length)
    const barW = (m.width - 28) / count - 4
    const samples = new Float32Array(1024)
    let loudest = FLOOR_DB
    a.meters.forEach((analyser, i) => {
      let peak = 0
      if (live) {
        analyser.getFloatTimeDomainData(samples)
        for (const v of samples) peak = Math.max(peak, Math.abs(v))
      }
      const db = peak > 0 ? 20 * Math.log10(peak) : FLOOR_DB
      loudest = Math.max(loudest, db)
      const hold = a.holds[i]
      if (db >= hold.db || now - hold.at > HOLD_MS) a.holds[i] = { db, at: now }
      const x = 28 + i * (barW + 4)
      ctx2Meter(m.ctx, x, barW, m.height, dbToMeter(db), dbToMeter(a.holds[i].db))
    })
    if (live) pushAudioLevel(loudest) // the background pulses with this
    // dB scale on the left
    m.ctx.fillStyle = cssVar('--muted-foreground')
    m.ctx.font = '9px monospace'
    for (const db of [0, -6, -12, -24, -48]) {
      // baseline at least one text-height down so the top label ("0") isn't cut off
      m.ctx.fillText(`${db}`, 0, Math.max(9, m.height - dbToMeter(db) * m.height + 3))
    }

    // oscilloscope: the live wave as a line, flat when stopped
    const s = fitCanvas(spectrumCanvas)
    const mid = s.height / 2
    const wave = new Float32Array(a.spectrum.fftSize)
    if (live) a.spectrum.getFloatTimeDomainData(wave)
    // trigger on the first upward zero crossing so the wave holds still instead of sliding around
    const span = Math.floor(wave.length / 2)
    let start = 0
    for (let i = 1; i < span; i++) {
      if (wave[i - 1] < 0 && wave[i] >= 0) {
        start = i
        break
      }
    }
    s.ctx.strokeStyle = cssVar('--primary')
    s.ctx.lineWidth = 2
    s.ctx.lineJoin = 'round'
    s.ctx.beginPath()
    for (let x = 0; x <= s.width; x++) {
      // the analyser sits after the volume node, so this already includes the gain
      const v = wave[start + Math.floor((x / s.width) * span)]
      const y = mid - Math.max(-1, Math.min(1, v)) * (mid - 2)
      if (x === 0) s.ctx.moveTo(x, y)
      else s.ctx.lineTo(x, y)
    }
    s.ctx.stroke()
  }

  function ctx2Meter(ctx: CanvasRenderingContext2D, x: number, w: number, h: number, level: number, hold: number) {
    ctx.fillStyle = cssVar('--muted')
    ctx.fillRect(x, 0, w, h)
    // green up to -12 dB, yellow to -6, red above, like premiere's audio meters
    const grad = ctx.createLinearGradient(0, h, 0, 0)
    grad.addColorStop(0, '#22c55e')
    grad.addColorStop(dbToMeter(-12), '#22c55e')
    grad.addColorStop(dbToMeter(-12), '#eab308')
    grad.addColorStop(dbToMeter(-6), '#eab308')
    grad.addColorStop(dbToMeter(-6), '#ef4444')
    grad.addColorStop(1, '#ef4444')
    ctx.fillStyle = grad
    ctx.fillRect(x, h - level * h, w, level * h)
    if (hold > 0) {
      ctx.fillStyle = cssVar('--foreground')
      ctx.fillRect(x, h - hold * h, w, 2)
    }
  }

  // empty meters on load and when themes change size
  useEffect(() => {
    if (buffer && !playing) drawAnalysis(false)
  }, [buffer, playing])

  function stop() {
    resetAudioEnergy()
    const a = audio.current
    if (!a) return
    cancelAnimationFrame(a.raf)
    if (a.source) {
      a.source.onended = null
      try {
        a.source.stop()
      } catch {
        /* already stopped */
      }
      a.source.disconnect()
      a.source = undefined
    }
    setPlaying(false)
    setPlayhead(null)
  }

  const play = (from: number, to: number) => {
    if (!buffer) return
    stop()
    const a = getAudio()
    a.ctx.resume()
    a.gain.gain.value = gain
    const source = a.ctx.createBufferSource()
    source.buffer = buffer
    source.connect(a.gain)
    source.onended = () => {
      if (a.source === source) stop()
    }
    a.source = source
    a.offset = from
    a.startedAt = a.ctx.currentTime
    source.start(0, from, Math.max(0.01, to - from))
    setPlaying(true)
    const tick = () => {
      setPlayhead(a.offset + (a.ctx.currentTime - a.startedAt))
      drawAnalysis(true)
      a.raf = requestAnimationFrame(tick)
    }
    a.raf = requestAnimationFrame(tick)
  }

  const togglePlay = () => {
    if (playing) return stop()
    if (selection) play(selection.start, selection.end)
    else play(cursor, duration)
  }

  // space = play/pause (unless typing)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || (e.target as HTMLElement).closest('input, textarea, button')) return
      e.preventDefault()
      togglePlay()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // time ruler: ticks + labels, and a handle at the playhead
  useEffect(() => {
    const canvas = rulerRef.current
    if (!canvas || !duration || !waveWidth) return
    const { ctx, width, height } = fitCanvas(canvas)
    // smallest "nice" step that keeps labels ~70px apart
    const step = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => (s / duration) * width >= 70) ?? 600
    ctx.fillStyle = cssVar('--muted-foreground')
    ctx.font = '10px monospace'
    for (let t = 0; t <= duration; t += step) {
      const x = Math.round((t / duration) * width)
      if (x < width - 30) ctx.fillText(formatTime(t), x + 3, height / 2 + 4)
    }
    const x = ((playhead ?? cursor) / duration) * width
    ctx.fillStyle = cssVar('--foreground')
    ctx.beginPath()
    ctx.moveTo(x - 5, 0)
    ctx.lineTo(x + 5, 0)
    ctx.lineTo(x, 7)
    ctx.fill()
    ctx.fillRect(Math.round(x), 0, 1, height)
  }, [duration, waveWidth, playhead, cursor])

  // drag on the ruler to scrub the playhead; playback pauses while dragging and resumes where you let go
  const onRulerPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!duration) return
    const canvas = e.currentTarget
    const rect = canvas.getBoundingClientRect()
    const timeAt = (clientX: number) => Math.max(0, Math.min(duration, ((clientX - rect.left) / rect.width) * duration))
    const wasPlaying = playing
    stop()
    let t = timeAt(e.clientX)
    setCursor(t)
    canvas.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      t = timeAt(ev.clientX)
      setCursor(t)
    }
    const up = () => {
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      if (wasPlaying) play(t, selection && t < selection.end ? selection.end : duration)
    }
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
  }

  // drag on the waveform to select, click to place the cursor
  const onWavePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!duration) return
    const canvas = e.currentTarget
    const rect = canvas.getBoundingClientRect()
    const timeAt = (clientX: number) => Math.max(0, Math.min(duration, ((clientX - rect.left) / rect.width) * duration))
    const anchor = timeAt(e.clientX)
    const startX = e.clientX
    canvas.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => {
      if (Math.abs(ev.clientX - startX) < 3) return
      const t = timeAt(ev.clientX)
      setSelection({ start: Math.min(anchor, t), end: Math.max(anchor, t) })
    }
    const up = (ev: PointerEvent) => {
      canvas.removeEventListener('pointermove', move)
      canvas.removeEventListener('pointerup', up)
      if (Math.abs(ev.clientX - startX) < 3) {
        setSelection(null)
        setCursor(anchor)
      }
    }
    canvas.addEventListener('pointermove', move)
    canvas.addEventListener('pointerup', up)
  }

  const openFile = async () => {
    const picked = await open({ multiple: false, filters: [{ name: 'audio', extensions: AUDIO_EXTS }] })
    if (picked) setPath(picked)
  }

  const normalize = () => {
    if (!buffer) return
    const { peakDb } = measureLevels(channels, buffer.sampleRate, range)
    if (peakDb === -Infinity) return toast.error('nothing to normalize, the selection is silent')
    setGainDb(Math.round((-1 - peakDb) * 10) / 10)
  }

  const findSounds = () => (buffer ? detectSounds(channels, buffer.sampleRate) : [])

  const trimSilence = () => {
    const found = findSounds()
    if (!found.length) return toast.error("couldn't find any sound in this file")
    setSelection({ start: found[0].start, end: found[found.length - 1].end })
  }

  const splitSounds = () => {
    const found = findSounds()
    setRegions(found)
    if (!found.length) toast.error("couldn't find separate sounds in this file")
    else toast.success(`found ${found.length} sound${found.length === 1 ? '' : 's'}`)
  }

  const exportRegion = async (region: Region, suffix: string) => {
    const output = await invoke<string>('export_audio', { input: path, start: region.start, end: region.end, gainDb, suffix })
    return output
  }

  const exportWithToast = async (items: { region: Region; suffix: string }[]) => {
    setExporting(true)
    try {
      let last = ''
      for (const item of items) last = await exportRegion(item.region, item.suffix)
      toast.success(items.length === 1 ? 'saved!' : `saved ${items.length} files!`, {
        description: last.split(/[\\/]/).pop(),
        action: { label: 'show in folder', onClick: () => revealItemInDir(last) },
      })
    } catch (error) {
      toast.error(`export failed: ${error}`)
    } finally {
      setExporting(false)
    }
  }

  const peakWarn = levels && levels.peakDb > -1
  const quietWarn = levels && levels.rmsDb < -30

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-8 pb-10 pt-6">
      {dropping && (
        <div className="pointer-events-none fixed inset-3 z-50 flex items-center justify-center rounded-2xl border-2 border-dashed border-primary bg-background/80 backdrop-blur-sm animate-in fade-in duration-150">
          <div className="flex flex-col items-center gap-2">
            <FolderOpen className="size-10 text-primary" />
            <span className="text-lg">drop an audio file to open it</span>
          </div>
        </div>
      )}
      <div className="flex items-center justify-between gap-4">
        <h1 className="w-fit rounded-md bg-background/25 px-2 py-0.5 text-4xl tracking-tight backdrop-blur-sm">audio editor</h1>
        <Button variant="outline" onClick={openFile} className="gap-2 bg-background/70">
          <FolderOpen className="size-4" /> open audio file
        </Button>
      </div>

      {!path && (
        <button
          type="button"
          onClick={openFile}
          className={cn(
            'flex flex-col items-center gap-3 rounded-2xl border-2 border-dashed px-6 py-16 text-center backdrop-blur-sm transition-colors',
            dropping ? 'border-primary bg-primary/10' : 'border-border bg-background/50 hover:border-primary/60 hover:bg-background/70'
          )}
        >
          <AudioWaveform className={cn('size-12 transition-colors', dropping ? 'text-primary' : 'text-muted-foreground')} />
          <span className="text-lg">drag an audio file here</span>
          <span className="text-xs text-muted-foreground">mp3, m4a, opus, flac, wav, and more</span>
          <span className="mt-1 rounded-md border bg-background/70 px-3 py-1.5 text-xs">or browse</span>
          <span className="text-xs text-muted-foreground">
            tip: you can also hit "edit audio" on any audio download in your queue or history
          </span>
        </button>
      )}
      {loading && <p className="text-sm text-muted-foreground">loading {fileName}…</p>}

      {buffer && (
        <>
          {/* waveform */}
          <section className={cn(panel, 'flex flex-col gap-2 p-4')}>
            <div className="flex items-center justify-between gap-4 text-xs text-muted-foreground">
              <Hint label={path}>
                <span className="truncate">{fileName}</span>
              </Hint>
              <span className="shrink-0">
                {selection
                  ? `${formatTime(selection.start)} → ${formatTime(selection.end)} (${(selection.end - selection.start).toFixed(2)}s)`
                  : `${formatTime(duration)} · drag to select`}
              </span>
            </div>
            <canvas
              ref={rulerRef}
              onPointerDown={onRulerPointerDown}
              className="h-6 w-full cursor-ew-resize touch-none border-b"
              aria-label="timeline, drag to move the playhead"
            />
            <canvas ref={waveRef} onPointerDown={onWavePointerDown} className="h-40 w-full cursor-crosshair touch-none" />
            <div className="flex flex-wrap items-center gap-2">
              <Hint label={playing ? 'stop (space)' : selection ? 'plays the selection (space)' : 'plays from the playhead (space)'}>
                <Button size="sm" onClick={togglePlay} className="w-24 gap-1.5">
                  {playing ? <Pause className="size-4" /> : <Play className="size-4" />}
                  {playing ? 'stop' : 'play'}
                </Button>
              </Hint>
              <span className="w-20 text-xs tabular-nums text-muted-foreground">{formatTime(playhead ?? cursor)}</span>
              <Hint label="select from the first sound to the last">
                <Button size="sm" variant="outline" onClick={trimSilence} className="gap-1.5 bg-background/70">
                  <Scissors className="size-4" /> trim silence
                </Button>
              </Hint>
              <Hint label="find each separate sound">
                <Button size="sm" variant="outline" onClick={splitSounds} className="gap-1.5 bg-background/70">
                  <SplitSquareHorizontal className="size-4" /> split sounds
                </Button>
              </Hint>
              {selection && (
                <Button size="sm" variant="ghost" onClick={() => setSelection(null)} className="text-xs text-muted-foreground">
                  clear selection
                </Button>
              )}
            </div>
          </section>

          {/* levels + spectrum */}
          <section className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <div className={cn(panel, 'flex flex-col gap-2 p-4')}>
              <span className="text-xs text-muted-foreground">oscilloscope {playing ? '' : '(play to see it)'}</span>
              <canvas ref={spectrumRef} className="h-40 w-full" />
            </div>
            <div className={cn(panel, 'flex gap-4 p-4')}>
              <canvas ref={meterRef} className="h-40 w-20" />
              <div className="flex w-36 flex-col gap-1 text-xs">
                <span className="text-muted-foreground">{selection ? 'selection' : 'whole file'}</span>
                <span className={cn(peakWarn && 'text-destructive')}>
                  peak {levels?.peakDb === -Infinity ? '-∞' : levels?.peakDb.toFixed(1)} dB {peakWarn && '(clipping!)'}
                </span>
                <span className={cn(quietWarn && 'text-amber-500')}>
                  avg {levels?.rmsDb === -Infinity ? '-∞' : levels?.rmsDb.toFixed(1)} dB {quietWarn && '(quiet)'}
                </span>
              </div>
            </div>
          </section>

          {/* volume */}
          <section className={cn(panel, 'flex flex-wrap items-center gap-3 p-4')}>
            <span className="text-sm">volume</span>
            <input
              type="range"
              min={-24}
              max={24}
              step={0.5}
              value={gainDb}
              onChange={(e) => setGainDb(Number(e.target.value))}
              className="flex-1 accent-primary"
              aria-label="volume in dB"
            />
            <span className="w-16 text-right text-sm tabular-nums">{gainDb > 0 ? '+' : ''}{gainDb.toFixed(1)} dB</span>
            <Hint label="sets the volume so the loudest point is -1 dB">
              <Button size="sm" variant="outline" onClick={normalize} className="gap-1.5 bg-background/70">
                <ArrowUpToLine className="size-4" /> normalize
              </Button>
            </Hint>
            <Button size="sm" variant="ghost" onClick={() => setGainDb(0)} className="text-xs text-muted-foreground">
              reset
            </Button>
          </section>

          {/* split sounds */}
          {regions.length > 0 && (
            <section className={cn(panel, 'flex flex-col gap-2 p-4')}>
              <div className="flex items-center justify-between">
                <span className="text-sm">{regions.length} sounds</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={exporting}
                  onClick={() => exportWithToast(regions.map((region, i) => ({ region, suffix: `${i + 1}` })))}
                  className="gap-1.5 bg-background/70"
                >
                  <Save className="size-4" /> export all
                </Button>
              </div>
              <div className="flex flex-wrap gap-2">
                {regions.map((r, i) => {
                  const active = selection?.start === r.start && selection?.end === r.end
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => {
                        setSelection(r)
                        play(r.start, r.end)
                      }}
                      className={cn(
                        'rounded-lg border px-2.5 py-1 text-xs transition-colors',
                        active ? 'border-foreground bg-foreground text-background' : 'bg-background/60 hover:bg-muted'
                      )}
                    >
                      sound {i + 1} · {(r.end - r.start).toFixed(2)}s
                    </button>
                  )
                })}
              </div>
            </section>
          )}

          <div className="flex justify-end">
            <Button
              disabled={exporting}
              onClick={() => exportWithToast([{ region: range, suffix: selection ? '(edit)' : '(volume)' }])}
              className="gap-2"
            >
              <Save className="size-4" />
              {exporting ? 'saving…' : selection ? 'export selection' : 'export'}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}
