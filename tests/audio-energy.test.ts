// run: npm test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pushAudioLevel, resetAudioEnergy, getAudioEnergy } from '../src/lib/audio-energy.ts'

let now = 0
const frames = (db: number, count: number) => {
  for (let i = 0; i < count; i++) {
    now += 16
    pushAudioLevel(db, now)
  }
}

test('steady sound is loud but not beaty; a sudden hit counts one beat', () => {
  resetAudioEnergy()
  frames(-25, 120) // settle on a steady sound
  const settled = getAudioEnergy()
  assert.ok(settled.level > 0.3, `level ${settled.level}`)
  assert.ok(settled.beat < 0.05, `steady sound shouldn't look like a beat: ${settled.beat}`)

  frames(-3, 1) // a hit
  const hit = getAudioEnergy()
  assert.equal(hit.beats, settled.beats + 1)
  assert.ok(hit.beat > 0.5, `beat ${hit.beat}`)

  frames(-3, 60) // stays loud: no more beats, beat strength fades
  const after = getAudioEnergy()
  assert.equal(after.beats, settled.beats + 1)
  assert.ok(after.beat < 0.1, `beat should fade on steady sound: ${after.beat}`)

  resetAudioEnergy()
  assert.equal(getAudioEnergy().level, 0)
  assert.equal(getAudioEnergy().beat, 0)
})

test('hits closer than the cooldown count once', () => {
  resetAudioEnergy()
  frames(-30, 120)
  const before = getAudioEnergy().beats
  frames(-3, 1)
  frames(-30, 2) // drop and hit again within ~50ms
  frames(-3, 1)
  assert.equal(getAudioEnergy().beats, before + 1)
})
