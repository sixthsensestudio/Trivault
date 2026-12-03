/**
 * Every sound in Trivault is synthesised here with the Web Audio API: no audio files to load.
 * Browsers only allow sound after a tap or key press, so the context starts on the first one.
 */

type Loop = 'lobby' | 'think' | 'suspense'

const MUTE_KEY = 'trivault:muted'
let ctx: AudioContext | null = null
let master: GainNode | null = null
let muted = false
try {
  muted = localStorage.getItem(MUTE_KEY) === '1'
} catch {
  /* private mode: keep sound on */
}
const listeners = new Set<() => void>()

function audio(): AudioContext | null {
  if (ctx) return ctx
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  ctx = new Ctor()
  master = ctx.createGain()
  master.gain.value = muted ? 0 : 0.5
  master.connect(ctx.destination)
  return ctx
}

function unlock() {
  const a = audio()
  if (a && a.state === 'suspended') void a.resume()
}
if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', unlock, { passive: true })
  window.addEventListener('keydown', unlock)
}

const ready = () => !!ctx && ctx.state === 'running' && !muted

/** One enveloped oscillator note. `at` is seconds from now. */
function note(freq: number, at: number, length: number, type: OscillatorType = 'triangle', gain = 0.22, slideTo?: number) {
  if (!ready() || !ctx || !master) return
  const t = ctx.currentTime + at
  const osc = ctx.createOscillator()
  const env = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(freq, t)
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + length)
  env.gain.setValueAtTime(0.0001, t)
  env.gain.exponentialRampToValueAtTime(gain, t + 0.012)
  env.gain.exponentialRampToValueAtTime(0.0001, t + length)
  osc.connect(env).connect(master)
  osc.start(t)
  osc.stop(t + length + 0.03)
}

/** A short burst of filtered noise: snares, shakers, whooshes. */
function noise(at: number, length: number, gain = 0.15, from = 6000, to = 1200) {
  if (!ready() || !ctx || !master) return
  const t = ctx.currentTime + at
  const frames = Math.max(1, Math.floor(ctx.sampleRate * length))
  const buffer = ctx.createBuffer(1, frames, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < frames; i++) data[i] = Math.random() * 2 - 1
  const src = ctx.createBufferSource()
  src.buffer = buffer
  const filter = ctx.createBiquadFilter()
  filter.type = 'bandpass'
  filter.frequency.setValueAtTime(from, t)
  filter.frequency.exponentialRampToValueAtTime(to, t + length)
  const env = ctx.createGain()
  env.gain.setValueAtTime(gain, t)
  env.gain.exponentialRampToValueAtTime(0.0001, t + length)
  src.connect(filter).connect(env).connect(master)
  src.start(t)
}

// Notes of a bright pentatonic scale, so anything played together sounds like it belongs.
const N = { C4: 261.6, D4: 293.7, E4: 329.6, G4: 392, A4: 440, C5: 523.3, D5: 587.3, E5: 659.3, G5: 784, A5: 880, C6: 1046.5 }

export const sfx = {
  /** A player dropped into the lobby. */
  join() {
    note(N.E5, 0, 0.12, 'sine', 0.2)
    note(N.A5, 0.07, 0.18, 'sine', 0.2)
  },
  /** A button or tile was pressed. */
  tap() {
    note(N.C5, 0, 0.07, 'square', 0.1)
  },
  /** The answer was sealed and sent. */
  lock() {
    note(180, 0, 0.09, 'square', 0.16, 90)
    note(N.G4, 0.08, 0.1, 'triangle', 0.2)
    note(N.C5, 0.16, 0.22, 'triangle', 0.22)
  },
  /** Last seconds of a round. */
  tick(urgent = false) {
    note(urgent ? N.A5 : N.E5, 0, 0.06, 'square', urgent ? 0.14 : 0.08)
  },
  timeUp() {
    note(N.E4, 0, 0.18, 'sawtooth', 0.14, N.C4)
    note(N.C4, 0.16, 0.35, 'sawtooth', 0.14, 196)
  },
  /** Something slides or pops into view. */
  whoosh() {
    noise(0, 0.28, 0.12, 800, 5200)
  },
  pop(step = 0) {
    note([N.C5, N.D5, N.E5, N.G5][step % 4], 0, 0.1, 'triangle', 0.18)
  },
  correct() {
    ;[N.C5, N.E5, N.G5, N.C6].forEach((f, i) => note(f, i * 0.085, 0.22, 'triangle', 0.24))
    noise(0.3, 0.25, 0.08, 9000, 4000)
  },
  wrong() {
    note(N.E4, 0, 0.2, 'sawtooth', 0.13, 277)
    note(233, 0.2, 0.42, 'sawtooth', 0.13, 185)
  },
  /** A row climbing the leaderboard. */
  climb(step = 0) {
    note(N.G4 * Math.pow(1.122, step), 0, 0.1, 'sine', 0.16)
  },
  /** One podium place stepping up. */
  place(rank: number) {
    const base = rank === 1 ? N.C5 : rank === 2 ? N.A4 : N.G4
    note(base, 0, 0.14, 'triangle', 0.22)
    note(base * 1.5, 0.12, 0.3, 'triangle', 0.22)
    noise(0, 0.2, 0.1, 4000, 900)
  },
  fanfare() {
    const line: [number, number, number][] = [
      [N.C5, 0, 0.16],
      [N.C5, 0.18, 0.1],
      [N.C5, 0.3, 0.1],
      [N.E5, 0.42, 0.2],
      [N.G5, 0.64, 0.2],
      [N.E5, 0.86, 0.12],
      [N.G5, 1.0, 0.7],
    ]
    for (const [f, at, len] of line) {
      note(f, at, len, 'triangle', 0.26)
      note(f / 2, at, len, 'square', 0.07)
    }
    noise(1.0, 0.8, 0.1, 9000, 3000)
  },
  /** A tumbler of the combination falls into place. */
  clunk() {
    note(140, 0, 0.08, 'square', 0.2, 70)
    note(N.G5, 0.04, 0.14, 'triangle', 0.16)
  },
  /** The seal comes down on an answer. */
  stamp() {
    noise(0, 0.12, 0.25, 320, 120)
    note(110, 0, 0.16, 'sine', 0.3, 55)
  },
  /** The vault doors slide apart. */
  doors() {
    noise(0.2, 0.75, 0.14, 300, 2600)
    note(98, 0.2, 0.6, 'sawtooth', 0.06, 196)
  },
  /** Coins leaving the vault. */
  payout() {
    for (let i = 0; i < 7; i++) note(N.C6 * (1 + (i % 3) * 0.12), i * 0.07, 0.09, 'sine', 0.16)
  },
}

// ---------------------------------------------------------------------------------- loops

let loop: Loop | null = null
let timer: ReturnType<typeof setInterval> | null = null
let step = 0

const PATTERNS: Record<Loop, { ms: number; play: (i: number) => void }> = {
  // A relaxed bounce while people join.
  lobby: {
    ms: 250,
    play(i) {
      const bass = [N.C4, 0, N.C4, 0, N.A4 / 2, 0, N.A4 / 2, 0, 174.6, 0, 174.6, 0, 196, 0, 196, 196][i % 16]
      if (bass) note(bass / 2, 0, 0.2, 'triangle', 0.2)
      const lead = [N.E5, 0, N.G5, 0, 0, N.E5, 0, N.D5, N.C5, 0, N.E5, 0, 0, N.D5, 0, 0][i % 16]
      if (lead) note(lead, 0, 0.16, 'sine', 0.1)
      if (i % 4 === 2) noise(0, 0.06, 0.05, 8000, 6000)
    },
  },
  // A ticking pulse while a question is open.
  think: {
    ms: 300,
    play(i) {
      note(i % 2 ? N.E4 : N.C4, 0, 0.09, 'square', 0.05)
      if (i % 8 === 0) note(N.C4 / 2, 0, 0.4, 'triangle', 0.16)
      if (i % 8 === 4) note(196 / 2, 0, 0.4, 'triangle', 0.16)
      if (i % 4 === 3) noise(0, 0.05, 0.04, 9000, 7000)
    },
  },
  // A drum roll while the network unseals a result.
  suspense: {
    ms: 90,
    play(i) {
      noise(0, 0.08, 0.05 + (i % 4 === 0 ? 0.05 : 0), 2400, 900)
      if (i % 16 === 0) note(98, 0, 0.9, 'sawtooth', 0.05)
    },
  },
}

export const music = {
  /** Starts a loop, replacing whichever one is playing. `null` is silence. */
  play(next: Loop | null) {
    if (next === loop) return
    if (timer) clearInterval(timer)
    timer = null
    loop = next
    step = 0
    if (!next) return
    const pattern = PATTERNS[next]
    timer = setInterval(() => {
      if (document.hidden) return
      pattern.play(step++)
    }, pattern.ms)
  },
}

export const sound = {
  get muted() {
    return muted
  },
  toggle() {
    muted = !muted
    try {
      localStorage.setItem(MUTE_KEY, muted ? '1' : '0')
    } catch {
      /* ignore */
    }
    audio()
    if (master && ctx) master.gain.setTargetAtTime(muted ? 0 : 0.5, ctx.currentTime, 0.02)
    if (!muted) unlock()
    listeners.forEach((l) => l())
  },
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}
