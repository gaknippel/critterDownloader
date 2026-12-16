import { open } from '@tauri-apps/plugin-shell'
import Hint from '@/components/Hint'
import { revealItemInDir } from '@tauri-apps/plugin-opener'
import { AudioWaveform, SquarePlay, Copy, ExternalLink, FolderOpen, X } from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { useDownloadQueue, type HistoryEntry } from '@/components/download-queue'

const MODE_LABELS: Record<HistoryEntry['mode'], string> = {
  video: 'video',
  videoonly: 'video only',
  audio: 'audio',
}

export default function History() {
  const { history, removeHistory, clearHistory } = useDownloadQueue()
  const navigate = useNavigate()

  const showInFolder = (path: string) =>
    revealItemInDir(path).catch(() => toast.error("couldn't find that file. it may have been moved or deleted."))

  const copyLink = (url: string) =>
    navigator.clipboard.writeText(url).then(
      () => toast.success('link copied!'),
      () => toast.error("couldn't copy the link")
    )

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 px-8 pb-10 pt-6">
      <div className="flex items-end justify-between">
        <h1 className="w-fit rounded-md bg-background/25 px-2 py-0.5 text-4xl tracking-tight backdrop-blur-sm">
          history
        </h1>
        {history.length > 0 && (
          <Button variant="ghost" size="sm" onClick={clearHistory} className="text-xs text-muted-foreground">
            clear all
          </Button>
        )}
      </div>

      {history.length === 0 ? (
        <p className="w-fit rounded-md bg-background/25 px-2 py-0.5 text-sm text-muted-foreground backdrop-blur-sm">
          nothing downloaded yet. finished downloads show up here.
        </p>
      ) : (
        <ul className="flex flex-col rounded-xl border bg-background/60 p-2 backdrop-blur-sm">
          {history.map((item) => (
            <li key={item.id} className="group flex items-center gap-3 rounded-lg p-2 hover:bg-muted/50">
              {item.thumbnail ? (
                <img src={item.thumbnail} alt="" className="h-10 w-16 shrink-0 rounded-md border bg-muted object-cover" />
              ) : (
                <div className="h-10 w-16 shrink-0 rounded-md border bg-muted" />
              )}
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <Hint label={item.title}>
                  <p className="truncate text-sm">{item.title}</p>
                </Hint>
                <p className="truncate text-[11px] text-muted-foreground">
                  {MODE_LABELS[item.mode]} · .{item.fileType} · {new Date(item.date).toLocaleString()}
                </p>
              </div>
              <div className="flex shrink-0 items-center">
                {item.filePath && (
                  <Hint label="show in folder">
                    <Button variant="ghost" size="icon" aria-label="show in folder" onClick={() => showInFolder(item.filePath)} className="size-8">
                      <FolderOpen className="size-4" />
                    </Button>
                  </Hint>
                )}
                {item.filePath && (
                  <Hint label={item.mode === 'audio' ? 'edit audio' : 'edit video'}>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={item.mode === 'audio' ? 'edit audio' : 'edit video'}
                      onClick={() => navigate(`${item.mode === 'audio' ? '/editor' : '/video-editor'}?file=${encodeURIComponent(item.filePath)}`)}
                      className="size-8"
                    >
                      {item.mode === 'audio' ? <AudioWaveform className="size-4" /> : <SquarePlay className="size-4" />}
                    </Button>
                  </Hint>
                )}
                <Hint label="copy link">
                  <Button variant="ghost" size="icon" aria-label="copy link" onClick={() => copyLink(item.url)} className="size-8">
                    <Copy className="size-4" />
                  </Button>
                </Hint>
                <Hint label="open link">
                  <Button variant="ghost" size="icon" aria-label="open link" onClick={() => open(item.url)} className="size-8">
                    <ExternalLink className="size-4" />
                  </Button>
                </Hint>
                <Hint label="remove from history">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label="remove from history"
                    onClick={() => removeHistory(item.id)}
                    className="size-8 text-muted-foreground"
                  >
                    <X className="size-4" />
                  </Button>
                </Hint>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
