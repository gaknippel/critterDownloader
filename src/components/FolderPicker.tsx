import { useEffect, useState } from 'react'
import { Store } from '@tauri-apps/plugin-store'
import { open } from '@tauri-apps/plugin-dialog'
import { downloadDir } from '@tauri-apps/api/path'
import { FolderOpen, History } from 'lucide-react'
import { toast } from 'sonner'
import Hint from '@/components/Hint'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
} from '@/components/ui/dropdown-menu'

interface FolderPickerProps {
  // where settings.json keeps the folder and the last 5 used, so each page can have its own
  pathKey: string
  historyKey: string
  // also called with the saved folder once it's loaded; has to be stable (a state setter)
  onChange: (path: string) => void
}

export default function FolderPicker({ pathKey, historyKey, onChange }: FolderPickerProps) {
  const [store, setStore] = useState<Store | null>(null)
  const [folder, setFolder] = useState<string | null>(null)
  const [history, setHistory] = useState<string[]>([])

  useEffect(() => {
    const load = async () => {
      const newStore = await Store.load('settings.json')
      setStore(newStore)
      let saved = await newStore.get<string>(pathKey)
      if (!saved) {
        saved = await downloadDir()
        await newStore.set(pathKey, saved)
      }
      let recent = (await newStore.get<string[]>(historyKey) || []).filter(Boolean)
      if (!recent.includes(saved)) {
        recent = [saved, ...recent].slice(0, 5)
        await newStore.set(historyKey, recent)
      }
      setFolder(saved)
      setHistory(recent)
      onChange(saved)
      await newStore.save()
    }
    load()
  }, [pathKey, historyKey, onChange])

  const choose = async (path: string) => {
    if (!store) return
    const recent = [path, ...history.filter((p) => p !== path)].slice(0, 5)
    setFolder(path)
    setHistory(recent)
    onChange(path)
    await store.set(pathKey, path)
    await store.set(historyKey, recent)
    await store.save()
    toast.success('folder updated!')
  }

  const browse = async () => {
    try {
      const selected = await open({ directory: true, multiple: false })
      if (selected) await choose(selected)
    } catch (error) {
      console.error('Browse error:', error)
      toast.error('failed to select folder: ' + String(error))
    }
  }

  if (folder === null) return null

  return (
    <section className="flex items-center gap-2 border bg-background/80 p-2 pl-4">
      <FolderOpen className="size-4 shrink-0 text-muted-foreground" />
      <Hint label={folder}>
        <span className="flex-1 truncate text-xs text-muted-foreground">{folder}</span>
      </Hint>
      {history.length > 1 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="sm" className="h-8 gap-1.5 text-xs">
              <History className="size-4" />
              recent locations
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80 max-w-[90vw] rounded-none">
            <DropdownMenuLabel className="text-[11px] text-muted-foreground">recent folders</DropdownMenuLabel>
            {history.map((path) => (
              <DropdownMenuItem key={path} onClick={() => choose(path)} className="justify-between gap-2 text-xs">
                <Hint label={path}>
                  <span className="truncate">{path}</span>
                </Hint>
                {path === folder && <span className="shrink-0 text-[10px] text-emerald-600">active</span>}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <Button variant="outline" size="sm" onClick={browse} className="h-8 bg-background/70 text-xs">
        change
      </Button>
    </section>
  )
}
