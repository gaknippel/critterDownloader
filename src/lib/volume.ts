// Master volume (0..1) for every sound the app plays: download chime, honks, audio editor playback.
// A module-level store (not a context) so it also works where providers don't exist, like the error screen.
import { useSyncExternalStore } from 'react'
import { Store } from '@tauri-apps/plugin-store'

const KEY = 'critter-master-volume'
const clamp = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1)

let volume = clamp(Number(localStorage.getItem(KEY) ?? 1))
const listeners = new Set<() => void>()
let saveTimer: ReturnType<typeof setTimeout> | undefined

export const getMasterVolume = () => volume

export function setMasterVolume(value: number, persist = true) {
  volume = clamp(value)
  localStorage.setItem(KEY, String(volume))
  listeners.forEach((l) => l())
  if (!persist) return
  // sliders fire constantly; write settings.json once the user stops dragging
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    Store.load('settings.json')
      .then(async (s) => {
        await s.set('masterVolume', volume)
        await s.save()
      })
      .catch((e) => console.error('Failed to save master volume:', e))
  }, 300)
}

// settings.json is the source of truth (localStorage just avoids a flash of the wrong value on start)
Store.load('settings.json')
  .then((s) => s.get<number>('masterVolume'))
  .then((v) => {
    if (typeof v === 'number') setMasterVolume(v, false)
  })
  .catch(() => {})

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const useMasterVolume = () => useSyncExternalStore(subscribe, getMasterVolume)
