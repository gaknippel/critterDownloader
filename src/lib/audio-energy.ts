// How the audio editor's playback is moving right now, so the background can react to it.
//   level: overall loudness (0..1), jumps up instantly and eases down
//   beat:  how far the sound just jumped above its recent average (0..1): spikes on hits, ~0 on steady sound
//   beats: counts strong hits, for one-shot effects (a ripple per beat)
// Everything is 0 when nothing's playing.
import { useSyncExternalStore } from 'react'

export type AudioReactive = { level: number; beat: number; beats: number }

let state: AudioReactive = { level: 0, beat: 0, beats: 0 }
let emitted = state // what subscribers last saw (stable object for useSyncExternalStore)
let average = 0 // ~1s running average of the level
let lastBeatAt = -Infinity
let armed = true // a new beat only counts after the last one has settled (stops one long hit counting many times)
const listeners = new Set<() => void>()

const BEAT_THRESHOLD = 0.35
const BEAT_COOLDOWN_MS = 180

function update(next: AudioReactive) {
  state = next
  // skip invisible changes (fewer re-renders), but always publish new beats and returns to 0
  const small = Math.abs(next.level - emitted.level) < 0.005 && Math.abs(next.beat - emitted.beat) < 0.005
  if (small && next.beats === emitted.beats && (next.level !== 0 || emitted.level === 0)) return
  emitted = next
  listeners.forEach((l) => l())
}

// call once per animation frame while playing, with the loudest channel's level in dBFS
export function pushAudioLevel(db: number, now = performance.now()) {
  const target = Math.min(1, Math.max(0, (db + 45) / 45)) // -45 dB and below = 0, 0 dB = 1
  const level = target > state.level ? target : Math.max(target, state.level - 0.03) // ~0.5s to fall back
  average += (target - average) * 0.05
  const onset = Math.min(1, Math.max(0, (target - average - 0.05) * 5))
  const beat = onset > state.beat ? onset : state.beat * 0.85
  let beats = state.beats
  if (onset < 0.1) armed = true
  if (armed && onset > BEAT_THRESHOLD && now - lastBeatAt > BEAT_COOLDOWN_MS) {
    beats++
    lastBeatAt = now
    armed = false
  }
  update({ level, beat, beats })
}

export function resetAudioEnergy() {
  average = 0
  armed = true
  update({ level: 0, beat: 0, beats: state.beats })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export const getAudioEnergy = () => emitted
export const useAudioEnergy = () => useSyncExternalStore(subscribe, getAudioEnergy)
