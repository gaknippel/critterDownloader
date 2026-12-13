import { isRouteErrorResponse, useRouteError } from 'react-router-dom'
import { open } from '@tauri-apps/plugin-shell'
import { RotateCw, Home, Copy } from 'lucide-react'
import { siGithub } from 'simple-icons'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import BrandIcon from '@/components/BrandIcon'
import Honker from '@/components/Honker'
import { TitleBar } from '@/components/TitleBar'
import happyCat from '@/assets/happyCat.webm'

const ISSUES_URL = 'https://github.com/gaknippel/critterDownloader/issues/new'

// Shown instead of a crashed page. `standalone` is for crashes in the app shell itself, where the
// title bar is gone too: the window has no system frame, so without ours it couldn't be moved or closed.
export default function ErrorScreen({ standalone = false }: { standalone?: boolean }) {
  const error = useRouteError()
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : String(error)
  const details = error instanceof Error && error.stack ? error.stack : message

  const copy = () =>
    navigator.clipboard.writeText(details).then(
      () => toast.success('error copied!'),
      () => toast.error("couldn't copy the error")
    )

  const report = () => {
    const body = `**what were you doing?**\n\n\n**error**\n\`\`\`\n${details.slice(0, 1500)}\n\`\`\``
    open(`${ISSUES_URL}?title=${encodeURIComponent(`crash: ${message.slice(0, 80)}`)}&body=${encodeURIComponent(body)}`)
  }

  const screen = (
    <div className="mx-auto flex w-full max-w-xl flex-col items-center gap-5 px-8 py-12 text-center">
      <Honker>
        <video src={happyCat} autoPlay loop muted playsInline className="size-24 rounded-2xl object-cover" />
      </Honker>
      <div className="flex flex-col gap-2">
        <h1 className="text-3xl tracking-tight">uh oh, something broke</h1>
        <p className="text-sm text-muted-foreground">
          this part of the app crashed. reloading usually fixes it. if it keeps happening, please report it so i can fix it!
        </p>
      </div>

      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={() => window.location.reload()} className="gap-2">
          <RotateCw className="size-4" /> reload
        </Button>
        <Button variant="outline" onClick={() => window.location.assign('/')} className="gap-2 bg-background/70">
          <Home className="size-4" /> go home
        </Button>
        <Button variant="outline" onClick={copy} className="gap-2 bg-background/70">
          <Copy className="size-4" /> copy error
        </Button>
        <Button variant="outline" onClick={report} className="gap-2 bg-background/70">
          <BrandIcon icon={siGithub} className="size-4" /> report on github
        </Button>
      </div>

      <details className="w-full rounded-xl border bg-background/60 text-left backdrop-blur-sm">
        <summary className="cursor-pointer px-4 py-2.5 text-xs text-muted-foreground">
          error details: <span className="text-destructive">{message}</span>
        </summary>
        <pre className="max-h-60 select-text overflow-auto border-t px-4 py-3 text-[11px] leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]">
          {details}
        </pre>
      </details>
    </div>
  )

  if (!standalone) return screen
  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      <TitleBar />
      <div className="flex-1 overflow-auto">{screen}</div>
    </div>
  )
}
