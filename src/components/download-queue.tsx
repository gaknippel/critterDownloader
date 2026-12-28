import { createContext, useContext, useEffect, useRef, useState } from "react"
import { getMasterVolume } from "@/lib/volume"
import { invoke } from "@tauri-apps/api/core"
import { listen } from "@tauri-apps/api/event"
import { Store } from "@tauri-apps/plugin-store"
import { toast } from "sonner"
import { useNavigate } from "react-router-dom"
import { toastYtdlpError } from "@/lib/ytdlp-errors"

export type Mode = "video" | "videoonly" | "audio"
export type JobStatus = "queued" | "downloading" | "done" | "error" | "cancelled"

export interface DownloadRequest {
  url: string
  title: string
  thumbnail: string
  mode: Mode
  format: string // yt-dlp format id, or "audio-320k" etc.
  fileType: string
  downloadPath: string | null
}

export interface Job extends DownloadRequest {
  id: string
  status: JobStatus
  progress: number
  speed: string
  eta: string
  error?: string
  filePath?: string
}

export interface HistoryEntry {
  id: string
  url: string
  title: string
  thumbnail: string
  mode: Mode
  fileType: string
  filePath: string
  date: number
}

const HISTORY_LIMIT = 200

export interface DenoStatus {
  state: "checking" | "installing" | "ready" | "updated" | "error"
  version: string
  checkedAt?: number
  error?: string
}

export interface AppUpdate {
  version: string
  notes?: string | null
}

export type YtDlpChannel = "nightly" | "stable"
export interface YtDlpStatus {
  state: "checking" | "latest" | "updated" | "offline" | "unmanaged"
  version: string
  checkedAt?: number
  error?: string
}

type QueueState = {
  jobs: Job[]
  enqueue: (req: DownloadRequest) => void
  cancel: (id: string) => void
  remove: (id: string) => void
  clearFinished: () => void
  maxConcurrent: number
  setMaxConcurrent: (n: number) => void
  history: HistoryEntry[]
  removeHistory: (id: string) => void
  clearHistory: () => void
  ytdlp: YtDlpStatus
  ytdlpChannel: YtDlpChannel
  setYtdlpChannel: (channel: YtDlpChannel) => void
  checkYtdlp: (channel?: YtDlpChannel) => Promise<YtDlpStatus>
  deno: DenoStatus
  appUpdate: AppUpdate | null | undefined // undefined while checking
  installingUpdate: boolean
  installAppUpdate: () => void
}

const QueueContext = createContext<QueueState | null>(null)

export function DownloadQueueProvider({ children }: { children: React.ReactNode }) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [maxConcurrent, setMaxConcurrentState] = useState(2)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const started = useRef(new Set<string>())
  const historyRef = useRef<HistoryEntry[]>([]) // latest history for async completions
  const [ytdlp, setYtdlp] = useState<YtDlpStatus>({ state: "checking", version: "" })
  const [ytdlpChannel, setYtdlpChannelState] = useState<YtDlpChannel>("nightly")
  const [deno, setDeno] = useState<DenoStatus>({ state: "checking", version: "" })
  const navigate = useNavigate()
  const [appUpdate, setAppUpdate] = useState<AppUpdate | null | undefined>(undefined)
  const [installingUpdate, setInstallingUpdate] = useState(false)
  const jobsRef = useRef<Job[]>([]) // current jobs for callbacks created at startup (toast actions)
  jobsRef.current = jobs

  // downloads, verifies and installs the signed release, then restarts the app
  const installAppUpdate = async () => {
    if (jobsRef.current.some((j) => j.status === "queued" || j.status === "downloading")) {
      toast.error("finish or cancel your downloads first, the app restarts to update")
      return
    }
    setInstallingUpdate(true)
    toast.loading("downloading update…", { id: "app-update" })
    try {
      await invoke("install_update")
    } catch (error) {
      toast.error(`update failed: ${error}`, { id: "app-update" })
      setInstallingUpdate(false)
    }
  }

  // deno lets yt-dlp solve youtube's JS challenges; install it on first run, then keep it updated
  const checkDeno = async () => {
    const existing = await invoke<string | null>("deno_version").catch(() => null)
    // only an in-place upgrade blocks the queue; a first-time install runs in the background
    setDeno({ state: existing ? "checking" : "installing", version: existing ?? "" })
    try {
      const r = await invoke<{ version: string; installed: boolean; updated: boolean }>("ensure_deno")
      setDeno({ state: r.installed || r.updated ? "updated" : "ready", version: r.version, checkedAt: Date.now() })
      if (r.installed) toast.success(`set up deno ${r.version} for youtube downloads`)
      else if (r.updated) toast.success(`deno updated to ${r.version}`)
    } catch (error) {
      setDeno({ state: "error", version: existing ?? "", error: String(error) })
      console.error("deno setup failed:", error)
    }
  }

  // update yt-dlp in place (queue waits while this runs so the binary isn't swapped mid-download)
  const checkYtdlp = async (channel: YtDlpChannel = ytdlpChannel): Promise<YtDlpStatus> => {
    setYtdlp((s) => ({ ...s, state: "checking" }))
    let status: YtDlpStatus
    try {
      const r = await invoke<{ version: string; updated: boolean }>("update_ytdlp", { channel })
      status = { state: r.updated ? "updated" : "latest", version: r.version, checkedAt: Date.now() }
      if (r.updated) toast.success(`yt-dlp updated to ${r.version}`)
    } catch (error) {
      const message = String(error)
      const version = await invoke<string>("ytdlp_version").catch(() => "")
      status = { state: message.includes("No local yt-dlp") ? "unmanaged" : "offline", version, error: message }
      console.error("yt-dlp update check failed:", error)
    }
    setYtdlp(status)
    return status
  }

  const update = (id: string, patch: Partial<Job>) =>
    setJobs((js) => js.map((j) => (j.id === id ? { ...j, ...patch } : j)))

  const saveHistory = async (items: HistoryEntry[]) => {
    historyRef.current = items
    setHistory(items)
    const store = await Store.load("history.json")
    await store.set("items", items)
    await store.save()
  }

  // load settings + history once
  useEffect(() => {
    ;(async () => {
      const settings = await Store.load("settings.json")
      setMaxConcurrentState((await settings.get<number>("maxConcurrent")) || 2)
      const channel = (await settings.get<YtDlpChannel>("ytdlpChannel")) || "nightly"
      setYtdlpChannelState(channel)
      checkYtdlp(channel)
      checkDeno()
      invoke<AppUpdate | null>("check_update")
        .then((u) => {
          setAppUpdate(u)
          if (u) {
            toast(`critterDownloader ${u.version} is out!`, {
              description: u.notes || undefined,
              action: { label: "update", onClick: installAppUpdate },
              duration: 15000,
            })
          }
        })
        .catch((e) => {
          console.error("app update check failed:", e)
          setAppUpdate(null)
        })
      const store = await Store.load("history.json")
      historyRef.current = (await store.get<HistoryEntry[]>("items")) || []
      setHistory(historyRef.current)
    })()
  }, [])

  // one listener for every download's progress, routed by id
  useEffect(() => {
    const unlisten = listen<{ id: string; progress: number; speed: string; eta: string }>(
      "download-progress",
      ({ payload }) => update(payload.id, { progress: payload.progress, speed: payload.speed, eta: payload.eta })
    )
    return () => {
      unlisten.then((fn) => fn())
    }
  }, [])

  const run = async (job: Job) => {
    try {
      const settings = await Store.load("settings.json")
      const browser = (await settings.get<string>("cookiesBrowser")) || "none"
      const cookiesFile = (await settings.get<string>("cookiesFilePath")) || null
      const filePath = await invoke<string>("download_video", {
        id: job.id,
        url: job.url,
        format: job.format,
        downloadPath: job.downloadPath,
        cookiesBrowser: browser === "none" ? null : browser,
        cookiesFile: browser === "custom" ? cookiesFile : null,
        fileType: job.fileType,
        videoOnly: job.mode === "videoonly",
      })
      update(job.id, { status: "done", progress: 100, filePath })
      toast.success(`downloaded "${job.title}"`, {
        // straight into the matching editor (audio: trim, fix the volume, split sounds; video: cut out a part)
        action: filePath
          ? job.mode === "audio"
            ? { label: "edit audio", onClick: () => navigate(`/editor?file=${encodeURIComponent(filePath)}`) }
            : { label: "edit video", onClick: () => navigate(`/video-editor?file=${encodeURIComponent(filePath)}`) }
          : undefined,
      })

      const entry: HistoryEntry = {
        id: job.id,
        url: job.url,
        title: job.title,
        thumbnail: job.thumbnail,
        mode: job.mode,
        fileType: job.fileType,
        filePath,
        date: Date.now(),
      }
      saveHistory([entry, ...historyRef.current].slice(0, HISTORY_LIMIT)).catch((e) =>
        console.error("Failed to save history:", e)
      )

      if ((await settings.get<boolean>("soundEnabled")) !== false) {
        const soundType = (await settings.get<string>("soundType")) || "default"
        const soundFilePath = (await settings.get<string>("soundFilePath")) || ""
        const soundVolume = await settings.get<number>("soundVolume")
        invoke("play_sound", {
          soundPath: soundType === "custom" ? soundFilePath : "default",
          volume: (soundVolume ?? 0.5) * getMasterVolume(),
        }).catch((err) => console.error("Failed to play completion sound:", err))
      }
    } catch (error) {
      const message = String(error)
      if (message === "cancelled") {
        update(job.id, { status: "cancelled" })
      } else {
        update(job.id, { status: "error", error: message })
        toastYtdlpError(`"${job.title}" failed`, message, () => navigate("/settings?tab=downloads"))
        console.error("download error:", error)
      }
    }
  }

  // start queued jobs while there are free slots
  useEffect(() => {
    if (ytdlp.state === "checking" || deno.state === "checking") return
    const active = jobs.filter((j) => j.status === "downloading").length
    const next = jobs
      .filter((j) => j.status === "queued" && !started.current.has(j.id))
      .slice(0, Math.max(0, maxConcurrent - active))
    if (!next.length) return
    next.forEach((j) => started.current.add(j.id))
    setJobs((js) => js.map((j) => (next.some((n) => n.id === j.id) ? { ...j, status: "downloading" } : j)))
    next.forEach(run)
  }, [jobs, maxConcurrent, ytdlp.state, deno.state])

  const value: QueueState = {
    jobs,
    enqueue: (req) =>
      setJobs((js) => [...js, { ...req, id: crypto.randomUUID(), status: "queued", progress: 0, speed: "", eta: "" }]),
    cancel: (id) => {
      const job = jobs.find((j) => j.id === id)
      if (job?.status === "queued") update(id, { status: "cancelled" })
      else if (job?.status === "downloading") invoke("cancel_download", { id }).catch(console.error)
    },
    remove: (id) => setJobs((js) => js.filter((j) => j.id !== id)),
    clearFinished: () => setJobs((js) => js.filter((j) => j.status === "queued" || j.status === "downloading")),
    maxConcurrent,
    setMaxConcurrent: (n) => {
      setMaxConcurrentState(n)
      Store.load("settings.json")
        .then(async (s) => {
          await s.set("maxConcurrent", n)
          await s.save()
        })
        .catch(console.error)
    },
    history,
    removeHistory: (id) => saveHistory(historyRef.current.filter((h) => h.id !== id)).catch(console.error),
    clearHistory: () => saveHistory([]).catch(console.error),
    ytdlp,
    ytdlpChannel,
    setYtdlpChannel: (channel) => {
      setYtdlpChannelState(channel)
      Store.load("settings.json")
        .then(async (s) => {
          await s.set("ytdlpChannel", channel)
          await s.save()
        })
        .catch(console.error)
    },
    checkYtdlp,
    deno,
    appUpdate,
    installingUpdate,
    installAppUpdate,
  }

  return <QueueContext.Provider value={value}>{children}</QueueContext.Provider>
}

export const useDownloadQueue = () => {
  const context = useContext(QueueContext)
  if (!context) throw new Error("useDownloadQueue must be used within a DownloadQueueProvider")
  return context
}
