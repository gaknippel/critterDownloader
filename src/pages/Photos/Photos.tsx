import { useEffect, useRef, useState } from 'react'
import { invoke } from '@tauri-apps/api/core'
import { listen } from '@tauri-apps/api/event'
import { open } from '@tauri-apps/plugin-dialog'
import { getCurrentWebview } from '@tauri-apps/api/webview'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { toast } from 'sonner'
import { FileArchive, ImageDown, Info, X } from 'lucide-react'
import FolderPicker from '@/components/FolderPicker'
import Hint from '@/components/Hint'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

// camera raws first, then regular images; same lists as photos.rs
const INPUT_EXTS = ['arw', 'cr2', 'cr3', 'nef', 'nrw', 'dng', 'raf', 'orf', 'rw2', 'pef', 'srw']
  .concat(['jpg', 'jpeg', 'jfif', 'png', 'webp', 'heic', 'heif', 'avif', 'tif', 'tiff', 'bmp', 'gif', 'ico', 'jxl', 'psd', 'tga'])
const FORMATS = {
  png: 'full quality, big files',
  jpg: 'opens anywhere (see-through parts turn white)',
  webp: 'for websites: small, looks the same',
  avif: 'smallest, but older apps may not open it',
  tiff: 'full quality, for editing and printing',
  bmp: 'for old programs, very big (see-through parts turn white)',
  gif: 'only 256 colors, not great for photos',
}
type Format = keyof typeof FORMATS

const fileName = (path: string) => path.split(/[\\/]/).pop() ?? path

// one at a time, in order: a hundred at once would all fight over the same (often slow) sd card
let previewQueue: Promise<unknown> = Promise.resolve()

// aria-expanded: the info button stays while its popup is open
const tileButton = 'absolute top-1 bg-background/80 p-1 opacity-0 transition-opacity hover:bg-background focus-visible:opacity-100 group-hover:opacity-100 aria-expanded:opacity-100'

// camera, lens, exposure... read when it's first opened
function PhotoInfo({ path }: { path: string }) {
  const [info, setInfo] = useState<[string, string][] | null>(null)
  const [error, setError] = useState(false)

  const load = () => {
    if (info) return
    setError(false)
    invoke<[string, string][]>('photo_info', { path }).then(setInfo, (e) => {
      console.error('photo info:', e)
      setError(true)
    })
  }

  return (
    <Popover onOpenChange={(open) => open && load()}>
      <Hint label="camera info">
        <PopoverTrigger aria-label={`camera info for ${fileName(path)}`} className={cn(tileButton, 'left-1')}>
          <Info className="size-4" />
        </PopoverTrigger>
      </Hint>
      <PopoverContent align="start" className="w-auto max-w-80 select-text rounded-none text-xs">
        <p className="mb-2 [overflow-wrap:anywhere]">{fileName(path)}</p>
        {info?.length ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {info.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="[overflow-wrap:anywhere]">{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-muted-foreground">{error ? "couldn't read this file" : info ? 'no camera info in this file' : 'loading…'}</p>
        )}
      </PopoverContent>
    </Popover>
  )
}

// progress: 0..1, null when not converting
function PhotoTile({ path, progress, onRemove }: { path: string; progress: number | null; onRemove: () => void }) {
  const [src, setSrc] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const tile = useRef<HTMLLIElement>(null)
  const active = progress !== null && progress > 0 && progress < 1

  useEffect(() => {
    let cancelled = false
    let url = ''
    previewQueue = previewQueue.then(async () => {
      if (cancelled) return
      try {
        const png = await invoke<ArrayBuffer>('photo_preview', { path })
        if (cancelled) return
        url = URL.createObjectURL(new Blob([png], { type: 'image/png' }))
        setSrc(url)
      } catch (error) {
        console.error('photo preview:', error)
        if (!cancelled) setFailed(true)
      }
    })
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [path])

  // keep the photo being converted in view on long lists (not scrollIntoView: that also scrolls the whole app, title bar and all)
  useEffect(() => {
    const li = tile.current
    const list = li?.parentElement
    if (active && li && list) list.scrollTop = li.offsetTop - (list.clientHeight - li.clientHeight) / 2
  }, [active])

  return (
    <li ref={tile} className="group relative flex flex-col gap-1.5">
      <PhotoInfo path={path} />
      {progress === null && (
        <Hint label="remove from the list (your file stays)">
          <button
            type="button"
            onClick={onRemove}
            aria-label={`remove ${fileName(path)} from the list`}
            className={cn(tileButton, 'right-1')}
          >
            <X className="size-4" />
          </button>
        </Hint>
      )}
      {/* same height for every photo, the width follows its shape */}
      {src ? (
        <img src={src} alt="" draggable={false} className="h-36 w-auto max-w-none self-start" />
      ) : (
        <div className="flex aspect-[3/2] h-36 items-center justify-center bg-muted text-[11px] text-muted-foreground">
          {failed ? 'no preview' : 'loading…'}
        </div>
      )}
      <div
        role="progressbar"
        aria-label={`converting ${fileName(path)}`}
        aria-valuenow={Math.round((progress ?? 0) * 100)}
        className={cn('h-1.5 overflow-hidden bg-muted', progress === null && 'invisible')}
      >
        <div className="h-full bg-primary transition-[width] duration-150 ease-out" style={{ width: `${(progress ?? 0) * 100}%` }} />
      </div>
      {/* w-0 + min-w-full: a long name is cut off instead of making the tile wider than its photo */}
      <span className="w-0 min-w-full truncate text-xs text-muted-foreground">{fileName(path)}</span>
    </li>
  )
}

export default function Photos() {
  const [paths, setPaths] = useState<string[]>([])
  const [done, setDone] = useState<number | null>(null) // photos converted so far (3.4 = the fourth is at 40%); null when not converting
  const [format, setFormat] = useState<Format>('png')
  const [folder, setFolder] = useState<string | null>(null)
  const [dropping, setDropping] = useState(false)
  const converting = done !== null
  const single = paths.length === 1

  const add = (files: string[]) => setPaths((old) => [...new Set([...old, ...files])])

  // files dragged in from explorer arrive as a tauri window event (with real paths), not as html drop events
  useEffect(() => {
    if (converting) return
    const unlisten = getCurrentWebview().onDragDropEvent(({ payload }) => {
      if (payload.type === 'enter' || payload.type === 'over') setDropping(true)
      else if (payload.type === 'leave') setDropping(false)
      else if (payload.type === 'drop') {
        setDropping(false)
        const photos = payload.paths.filter((p) => INPUT_EXTS.includes(p.split('.').pop()?.toLowerCase() ?? ''))
        if (photos.length) add(photos)
        else toast.error('drop images here (the files themselves, not their folder)')
      }
    })
    return () => {
      unlisten.then((fn) => fn())
    }
  }, [converting])

  const browse = async () => {
    const picked = await open({ multiple: true, filters: [{ name: 'images', extensions: INPUT_EXTS }] })
    if (picked) add(picked)
  }

  const convert = async () => {
    setDone(0)
    const unlisten = await listen<number>('photo-convert-progress', (e) => setDone(e.payload))
    try {
      // one image is saved as itself, several go in a zip
      const { output, failed } = await invoke<{ output: string; failed: string[] }>('convert_photos', { inputs: paths, format, folder })
      const action = { label: 'show in folder', onClick: () => revealItemInDir(output) }
      if (failed.length) toast.warning(`saved, but ${failed.length} couldn't be converted`, { description: failed.join(', '), action, duration: Infinity })
      else toast.success('saved!', { description: fileName(output), action })
      setPaths([])
    } catch (error) {
      toast.error(`converting failed: ${error}`)
    } finally {
      unlisten()
      setDone(null)
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4 px-8 pb-10 pt-6 [&_button]:rounded-none">
      {dropping && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center border-2 border-primary bg-background/90">
          <span className="text-sm">drop to add</span>
        </div>
      )}
      <h1 className="w-fit bg-background/25 px-2 py-0.5 text-4xl tracking-tight backdrop-blur-sm">image converter</h1>

      <button
        type="button"
        onClick={browse}
        disabled={converting}
        className={cn(
          'flex flex-col items-center gap-1 border bg-background/80 px-6 py-12 transition-colors disabled:opacity-60',
          dropping ? 'border-primary' : 'border-border enabled:hover:border-foreground/50'
        )}
      >
        <span className="text-sm">drop images here, or click to browse</span>
        <span className="text-xs text-muted-foreground">jpg · png · heic · webp · camera raws (arw, cr3, nef, dng…) and more</span>
      </button>

      {paths.length > 0 && (
        <>
          <ul className="relative flex max-h-[50vh] flex-wrap gap-4 overflow-auto border bg-background/80 p-4">
            {paths.map((p, i) => (
              <PhotoTile
                key={p}
                path={p}
                progress={done === null ? null : Math.max(0, Math.min(1, done - i))}
                onRemove={() => setPaths((old) => old.filter((o) => o !== p))}
              />
            ))}
          </ul>
          <div className="flex items-center justify-end gap-3">
            <Button variant="ghost" disabled={converting} onClick={() => setPaths([])} className="text-xs text-muted-foreground">
              clear
            </Button>
            <div className="flex border bg-background/80 text-xs" role="radiogroup" aria-label="convert to">
              {(Object.keys(FORMATS) as Format[]).map((f) => (
                <Hint key={f} label={FORMATS[f]}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={format === f}
                    disabled={converting}
                    onClick={() => setFormat(f)}
                    className={cn('px-3 py-2 transition-colors', format === f ? 'bg-foreground text-background' : 'text-muted-foreground hover:text-foreground')}
                  >
                    .{f}
                  </button>
                </Hint>
              ))}
            </div>
            <Button disabled={converting || !folder} onClick={convert} className="gap-2">
              {single ? <ImageDown className="size-4" /> : <FileArchive className="size-4" />}
              {converting
                ? single ? 'converting…' : `converting… ${Math.floor(done)} / ${paths.length}`
                : single ? `convert to .${format}` : `convert ${paths.length} images to a zip`}
            </Button>
          </div>
        </>
      )}

      <FolderPicker pathKey="imagePath" historyKey="imagePathHistory" onChange={setFolder} />
    </div>
  )
}
