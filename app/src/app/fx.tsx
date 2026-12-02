import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { sound } from './sound'

export const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/** Milliseconds since `key` last changed, ticking until `limit`. Drives staged reveals. */
export function useElapsed(key: string | number, limit = 20_000): number {
  const [elapsed, setElapsed] = useState(0)
  useEffect(() => {
    const start = performance.now()
    setElapsed(0) // eslint-disable-line react-hooks/set-state-in-effect
    const timer = setInterval(() => {
      const ms = performance.now() - start
      setElapsed(ms)
      if (ms > limit) clearInterval(timer)
    }, 100)
    return () => clearInterval(timer)
  }, [key, limit])
  return elapsed
}

/** Animates a number towards `target`. */
export function useCountUp(target: number, ms = 900): number {
  const [value, setValue] = useState(target)
  const from = useRef(target)
  useEffect(() => {
    const start = from.current
    if (start === target || reducedMotion()) {
      from.current = target
      setValue(target) // eslint-disable-line react-hooks/set-state-in-effect
      return
    }
    const began = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const t = Math.min(1, (now - began) / ms)
      const eased = 1 - Math.pow(1 - t, 3)
      const current = Math.round(start + (target - start) * eased)
      from.current = current
      setValue(current)
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target, ms])
  return value
}

/**
 * FLIP animation for a list whose rows change order: each child with a `data-flip` key slides from
 * where it was to where it is now.
 */
export function useFlip(container: RefObject<HTMLElement | null>, order: string) {
  const seen = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const root = container.current
    if (!root) return
    const rows = [...root.querySelectorAll<HTMLElement>('[data-flip]')]
    const next = new Map<string, number>()
    for (const row of rows) {
      const key = row.dataset.flip!
      const top = row.offsetTop
      next.set(key, top)
      const before = seen.current.get(key)
      if (before !== undefined && before !== top && !reducedMotion()) {
        row.animate([{ transform: `translateY(${before - top}px)` }, { transform: 'translateY(0)' }], {
          duration: 700,
          easing: 'cubic-bezier(0.2, 0.9, 0.2, 1)',
        })
        row.classList.toggle('moved-up', before > top)
      }
    }
    seen.current = next
  }, [container, order])
}

const CONFETTI_COLORS = ['#ffc933', '#3ddba5', '#b9a8ff', '#ff6b5e', '#f7f5ff']

/** A burst of paper confetti. Change `burst` to fire again; 0 fires nothing. */
export function Confetti({ burst, count = 60 }: { burst: number; count?: number }) {
  const pieces = useMemo(
    () =>
      Array.from({ length: burst ? count : 0 }, (_, i) => ({
        left: Math.random() * 100,
        delay: Math.random() * 0.5,
        fall: 1.8 + Math.random() * 1.6,
        drift: (Math.random() - 0.5) * 240,
        spin: (Math.random() - 0.5) * 1080,
        color: CONFETTI_COLORS[i % CONFETTI_COLORS.length],
        wide: Math.random() > 0.5,
      })),
    [burst, count],
  )
  if (!burst || reducedMotion()) return null
  return (
    <div className="confetti" aria-hidden key={burst}>
      {pieces.map((p, i) => (
        <i
          key={i}
          style={
            {
              left: `${p.left}%`,
              background: p.color,
              width: p.wide ? 14 : 8,
              height: p.wide ? 8 : 14,
              animationDelay: `${p.delay}s`,
              animationDuration: `${p.fall}s`,
              '--drift': `${p.drift}px`,
              '--spin': `${p.spin}deg`,
            } as React.CSSProperties
          }
        />
      ))}
    </div>
  )
}

/** Lines that take turns while the network works, so a wait reads as part of the show. */
export function Tips({ lines, every = 3600 }: { lines: string[]; every?: number }) {
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timer = setInterval(() => setIndex((i) => (i + 1) % lines.length), every)
    return () => clearInterval(timer)
  }, [lines.length, every])
  return (
    <p className="tip" key={index} aria-live="polite">
      {lines[index % lines.length]}
    </p>
  )
}

/** A round clock: a ring that drains and the seconds in the middle. */
export function TimerRing({ secondsLeft, total, size = 108 }: { secondsLeft: number; total: number; size?: number }) {
  const left = Math.max(0, secondsLeft)
  const fraction = total > 0 ? Math.min(1, left / total) : 0
  const r = 44
  const circumference = 2 * Math.PI * r
  return (
    <div className={`ring ${left <= 5 ? 'low' : ''}`} style={{ width: size, height: size }} role="timer" aria-label={`${left} seconds left`}>
      <svg viewBox="0 0 100 100" aria-hidden>
        <circle cx="50" cy="50" r={r} className="ring-track" />
        <circle
          cx="50"
          cy="50"
          r={r}
          className="ring-fill"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - fraction)}
          transform="rotate(-90 50 50)"
        />
      </svg>
      <span>{left}</span>
    </div>
  )
}

/** The four answer tiles each carry a mark from the vault's world, so they differ by more than colour. */
export function Glyph({ index }: { index: number }) {
  const marks = [
    // key
    <g key="key" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round">
      <circle cx="8" cy="8" r="4.5" />
      <path d="M11.5 11.5 20 20M16.5 16.5 14 19M19.5 19.5 17 22" />
    </g>,
    // coin
    <g key="coin">
      <circle cx="12" cy="12" r="9.5" fill="currentColor" />
      <circle cx="12" cy="12" r="5.5" fill="none" stroke="rgb(255 255 255 / 0.6)" strokeWidth="2" />
    </g>,
    // gem
    <g key="gem">
      <polygon points="7,3 17,3 22,9 12,21 2,9" fill="currentColor" />
      <path d="M2 9h20M9 3 7.5 9 12 21l4.5-12L15 3" fill="none" stroke="rgb(255 255 255 / 0.6)" strokeWidth="1.5" strokeLinejoin="round" />
    </g>,
    // star
    <polygon key="star" points="12,2.5 14.8,8.6 21.5,9.4 16.5,13.9 17.9,20.5 12,17.2 6.1,20.5 7.5,13.9 2.5,9.4 9.2,8.6" fill="currentColor" />,
  ]
  return (
    <svg className="glyph" viewBox="0 0 24 24" width="26" height="26" aria-hidden>
      {marks[index % 4]}
    </svg>
  )
}

export function SoundToggle() {
  const muted = useSyncExternalStore(
    (listener) => sound.subscribe(listener),
    () => sound.muted,
  )
  return (
    <button className="sound-toggle" type="button" aria-pressed={!muted} onClick={() => sound.toggle()} title={muted ? 'Turn sound on' : 'Turn sound off'}>
      <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden>
        <path d="M4 9v6h4l5 4V5L8 9H4Z" fill="currentColor" />
        {muted ? (
          <path d="m16 9 5 6m0-6-5 6" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        ) : (
          <path d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" />
        )}
      </svg>
      <span>{muted ? 'Sound off' : 'Sound on'}</span>
    </button>
  )
}

/** A full-width scene: the mascot, a headline and whatever is going on. */
export function Scene({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <section className={`scene ${tone}`}>{children}</section>
}
