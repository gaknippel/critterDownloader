// run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectSounds, measureLevels, waveformPeaks, dbToGain } from '../src/lib/audio.ts'

const RATE = 1000
// mono signal: silence, then `amp` for each [start, end) second range
const signal = (seconds: number, loud: [number, number][], amp = 0.5) => {
  const data = new Float32Array(seconds * RATE)
  for (const [a, b] of loud) data.fill(amp, a * RATE, b * RATE)
  return [data]
}

test('detectSounds finds separate sounds and skips the leading delay', () => {
  const regions = detectSounds(signal(3, [[0.5, 0.8], [1.5, 1.7]]), RATE, { pad: 0 })
  assert.equal(regions.length, 2)
  assert.ok(Math.abs(regions[0].start - 0.5) < 0.011 && Math.abs(regions[0].end - 0.8) < 0.011)
  assert.ok(Math.abs(regions[1].start - 1.5) < 0.011 && Math.abs(regions[1].end - 1.7) < 0.011)
})

test('detectSounds merges sounds closer than minGap and drops tiny blips', () => {
  const regions = detectSounds(signal(2, [[0.2, 0.4], [0.42, 0.6], [1.5, 1.52]]), RATE, { pad: 0 })
  assert.equal(regions.length, 1)
  assert.ok(Math.abs(regions[0].end - 0.6) < 0.011)
})

test('detectSounds on silence finds nothing', () => {
  assert.deepEqual(detectSounds(signal(1, []), RATE), [])
})

test('measureLevels reports peak and rms in dBFS, with gain', () => {
  const { peakDb, rmsDb } = measureLevels(signal(1, [[0, 1]], 0.5), RATE, { start: 0, end: 1 })
  assert.ok(Math.abs(peakDb - -6.02) < 0.01)
  assert.ok(Math.abs(rmsDb - -6.02) < 0.01)
  const boosted = measureLevels(signal(1, [[0, 1]], 0.5), RATE, { start: 0, end: 1 }, dbToGain(6))
  assert.ok(Math.abs(boosted.peakDb - -0.02) < 0.01)
})

test('waveformPeaks gives min/max per column', () => {
  const data = new Float32Array([0, 1, -1, 0, 0.5, -0.25])
  const { min, max } = waveformPeaks([data], 2)
  assert.deepEqual([...max], [1, 0.5])
  assert.deepEqual([...min], [-1, -0.25])
})

test('detectSounds splits back-to-back sounds that never go silent (overlapping tails)', () => {
  // loud, then a quick fade to -30 dB (no silence), then loud again: like overlapping horns in an sfx pack
  const data = new Float32Array(1 * RATE)
  data.fill(0.5, 200, 500)
  data.fill(0.03, 500, 540)
  data.fill(0.5, 540, 800)
  const regions = detectSounds([data], RATE, { pad: 0 })
  assert.equal(regions.length, 2)
  assert.ok(Math.abs(regions[0].end - 0.54) < 0.011, `cut at ${regions[0].end}`)
  assert.equal(regions[1].start, regions[0].end)
})
