// Pure audio analysis for the editor (no DOM), so it can be tested with node.

export type Region = { start: number; end: number } // seconds

export const dbToGain = (db: number) => Math.pow(10, db / 20)
export const gainToDb = (gain: number) => (gain > 0 ? 20 * Math.log10(gain) : -Infinity)

// min/max sample per column, across all channels, for drawing the waveform
export function waveformPeaks(channels: Float32Array[], columns: number) {
  const length = channels[0]?.length ?? 0
  const min = new Float32Array(columns)
  const max = new Float32Array(columns)
  const step = length / columns
  for (let c = 0; c < columns; c++) {
    let lo = 0
    let hi = 0
    const from = Math.floor(c * step)
    const to = Math.min(length, Math.max(from + 1, Math.floor((c + 1) * step)))
    for (const ch of channels) {
      for (let i = from; i < to; i++) {
        const v = ch[i]
        if (v < lo) lo = v
        if (v > hi) hi = v
      }
    }
    min[c] = lo
    max[c] = hi
  }
  return { min, max }
}

// peak and RMS level (dBFS) of [start, end) seconds, after applying gain
export function measureLevels(channels: Float32Array[], sampleRate: number, region: Region, gain = 1) {
  const from = Math.max(0, Math.floor(region.start * sampleRate))
  const to = Math.min(channels[0]?.length ?? 0, Math.ceil(region.end * sampleRate))
  let peak = 0
  let sumSquares = 0
  let count = 0
  for (const ch of channels) {
    for (let i = from; i < to; i++) {
      const v = Math.abs(ch[i])
      if (v > peak) peak = v
      sumSquares += v * v
      count++
    }
  }
  const rms = count ? Math.sqrt(sumSquares / count) : 0
  return { peakDb: gainToDb(peak * gain), rmsDb: gainToDb(rms * gain) }
}

// Finds separate sounds. A new sound starts after silence, or at a dip that's followed by a sharp jump in loudness
// (back-to-back sounds whose tails overlap never go silent). Works on 10ms loudness windows:
// - silence is thresholdDb below the file's loudest moment (so quiet files work too)
// - a dip counts when loudness jumps riseDb within 60ms after it, having dropped at least riseDb/2 from the 100ms before
// - sounds separated by silence shorter than minGap (30ms) are merged as stutters; sfx packs often leave only 30-60ms
export function detectSounds(
  channels: Float32Array[],
  sampleRate: number,
  { thresholdDb = -45, riseDb = 9, minGap = 0.03, minLength = 0.05, pad = 0.01 } = {}
): Region[] {
  const length = channels[0]?.length ?? 0
  const win = Math.max(1, Math.round(sampleRate * 0.01))
  const env: number[] = []
  for (let i = 0; i < length; i += win) {
    let sum = 0
    let n = 0
    for (const ch of channels) {
      for (let j = i; j < Math.min(length, i + win); j++) {
        sum += ch[j] * ch[j]
        n++
      }
    }
    env.push(sum > 0 ? 10 * Math.log10(sum / n) : -200)
  }
  let peak = -200
  for (const v of env) if (v > peak) peak = v
  const floor = Math.max(peak + thresholdDb, -70) // never treat near-digital-silence as sound
  const time = (k: number) => Math.min(length, k * win) / sampleRate
  const max = (from: number, to: number) => {
    let m = -200
    for (let k = Math.max(0, from); k < Math.min(env.length, to); k++) if (env[k] > m) m = env[k]
    return m
  }
  // last window of a dip, right before loudness shoots back up
  const isDip = (k: number) =>
    env[k] < env[k + 1] &&
    env[k] <= Math.min(...env.slice(Math.max(0, k - 4), k)) &&
    max(k + 1, k + 7) - env[k] >= riseDb &&
    max(k - 10, k) - env[k] >= riseDb / 2

  type Run = Region & { joined: boolean } // joined: starts exactly where the previous sound ended (dip split)
  const runs: Run[] = []
  let start = -1
  let joined = false
  for (let k = 0; k < env.length; k++) {
    const loud = env[k] > floor
    if (loud && start < 0) {
      start = k
      joined = false
    } else if (!loud && start >= 0) {
      runs.push({ start: time(start), end: time(k), joined })
      start = -1
    } else if (loud && k - start > 2 && isDip(k)) {
      runs.push({ start: time(start), end: time(k + 1), joined })
      start = k + 1
      joined = true
    }
  }
  if (start >= 0) runs.push({ start: time(start), end: length / sampleRate, joined })

  const merged: Run[] = []
  for (const r of runs) {
    const last = merged[merged.length - 1]
    if (last && !r.joined && r.start - last.end < minGap) last.end = r.end
    else merged.push({ ...r })
  }
  const kept = merged.filter((r) => r.end - r.start >= minLength)
  const duration = length / sampleRate
  // pad into silence only; a dip split is already an exact cut
  return kept.map((r, i) => ({
    start: r.joined ? r.start : Math.max(0, r.start - pad),
    end: kept[i + 1]?.joined ? r.end : Math.min(duration, r.end + pad),
  }))
}

export const formatTime = (s: number) => {
  const m = Math.floor(s / 60)
  return `${m}:${(s - m * 60).toFixed(2).padStart(5, '0')}`
}
