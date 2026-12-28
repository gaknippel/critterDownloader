import { useNavigate } from 'react-router-dom'
import { Terminal } from 'lucide-react'
import { siGithub, siDeno } from 'simple-icons'
import BrandIcon from '@/components/BrandIcon'
import { useDownloadQueue } from '@/components/download-queue'
import { cn } from '@/lib/utils'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'

const DOT = {
  ok: 'bg-emerald-500',
  checking: 'bg-muted-foreground animate-pulse',
  warn: 'bg-amber-500',
}

// tiny status icons in the window's bottom-right: yt-dlp up to date + github reachable
export default function YtDlpBadge() {
  const navigate = useNavigate()
  const { ytdlp, ytdlpChannel, deno } = useDownloadQueue()
  const checking = ytdlp.state === 'checking'
  const connected = ytdlp.state === 'latest' || ytdlp.state === 'updated'
  const version = ytdlp.version ? `v${ytdlp.version}` : 'unknown version'

  const icons = [
    {
      key: 'ytdlp',
      icon: <Terminal className="size-3.5" />,
      dot: checking ? DOT.checking : connected ? DOT.ok : DOT.warn,
      heading: checking ? 'checking yt-dlp…' : connected ? 'yt-dlp is up to date' : "couldn't confirm yt-dlp is latest",
      detail: `${version} · ${ytdlpChannel} channel`,
    },
    {
      key: 'deno',
      icon: <BrandIcon icon={siDeno} className="size-3.5" />,
      dot: deno.state === 'checking' || deno.state === 'installing' ? DOT.checking : deno.state === 'error' ? DOT.warn : DOT.ok,
      heading: {
        checking: 'checking deno…',
        installing: 'setting up deno…',
        ready: 'deno is up to date',
        updated: 'deno is up to date',
        error: deno.version ? "couldn't update deno" : "couldn't set up deno",
      }[deno.state],
      detail:
        deno.state === 'installing'
          ? 'downloading it from github so youtube downloads keep working'
          : deno.state === 'error'
            ? deno.error || 'check your internet connection'
            : `v${deno.version} · solves youtube's js challenges for yt-dlp`,
    },
    {
      key: 'github',
      icon: <BrandIcon icon={siGithub} className="size-3.5" />,
      dot: checking ? DOT.checking : connected ? DOT.ok : DOT.warn,
      heading: checking ? 'connecting to github…' : connected ? 'connected to github' : "couldn't reach github",
      detail: checking
        ? 'looking for yt-dlp updates'
        : connected
          ? `checked at ${ytdlp.checkedAt ? new Date(ytdlp.checkedAt).toLocaleTimeString() : 'launch'}`
          : ytdlp.error || 'check your internet connection',
    },
  ]

  return (
    <div className="fixed bottom-2 right-3 z-50 flex items-center gap-1">
      {icons.map((i) => (
        <Tooltip key={i.key}>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={i.heading}
              onClick={() => navigate('/settings?tab=updates')}
              className="relative flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {i.icon}
              <span className={cn('absolute bottom-1 right-1 size-1.5 rounded-full ring-2 ring-background', i.dot)} />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} className="max-w-64">
            <p className="font-semibold">{i.heading}</p>
            <p className="line-clamp-3 text-[11px] opacity-75">{i.detail}</p>
          </TooltipContent>
        </Tooltip>
      ))}
    </div>
  )
}
