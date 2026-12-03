import { useEffect, useRef, useState } from 'react'
import { Tips, reducedMotion, useElapsed } from './fx'
import { Mascot } from './mascot'
import { sfx } from './sound'

/** One thing the chain has to do. `done` follows the game; `after` completes on the scene's own clock. */
export type Step = { label: string; done?: boolean; after?: number }

function digitsFor(code: string, count: number) {
  let h = 2166136261
  for (let i = 0; i < code.length; i++) h = Math.imul(h ^ code.charCodeAt(i), 16777619)
  return Array.from({ length: count }, (_, i) => (Math.imul(h ^ (h >>> 13), 2654435761 + i * 40503) >>> 16) % 10)
}

/**
 * The wait, staged as cracking a combination: one reel per step keeps rolling until the chain has
 * done that step, then locks with a clunk. Tapping Dial rattles the vault, so there is something to do.
 */
export function VaultCrack({ id, title, steps, tips, chip }: { id: string; title: string; steps: Step[]; tips: string[]; chip?: string }) {
  const elapsed = useElapsed(id, 90_000)
  const state = steps.map((s) => s.done ?? (s.after !== undefined && elapsed >= s.after))
  // A step only counts once every step before it has: the reels lock left to right.
  const locked = state.map((_, i) => state.slice(0, i + 1).every(Boolean))
  const count = locked.filter(Boolean).length
  const digits = digitsFor(id, steps.length)
  const before = useRef(count)
  const [rattle, setRattle] = useState(0)
  useEffect(() => {
    if (count > before.current) sfx.clunk()
    before.current = count
  }, [count])
  return (
    <section className="scene crack">
      <button
        type="button"
        className="rattle"
        key={rattle}
        data-on={rattle > 0}
        onClick={() => {
          sfx.pop(rattle)
          setRattle((r) => r + 1)
        }}
        aria-label="Rattle the vault"
      >
        <Mascot mood="spin" size={150} />
      </button>
      <h1>{title}</h1>
      <div className="combo" aria-hidden>
        {digits.map((d, i) =>
          locked[i] ? (
            <span key={i} className="reel locked">
              {d}
            </span>
          ) : (
            <span key={i} className="reel rolling">
              <span className="strip" style={{ animationDuration: `${0.45 + i * 0.13}s` }}>
                {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => (
                  <span key={n}>{(n + d) % 10}</span>
                ))}
              </span>
            </span>
          ),
        )}
      </div>
      <ol className="steps" role="status">
        {steps.map((s, i) => (
          <li key={i} className={locked[i] ? 'done' : i === count ? 'now' : ''}>
            <span className="dot" aria-hidden />
            {s.label}
          </li>
        ))}
      </ol>
      {chip && <span className="chip">{chip}</span>}
      <Tips lines={tips} />
      <p className="quiet">Tap Dial to rattle the vault.</p>
    </section>
  )
}

/** Vault doors that cover the screen for a beat and slide apart: every reveal walks out of the vault. */
export function Doors() {
  const [gone, setGone] = useState(reducedMotion)
  useEffect(() => {
    if (gone) return
    sfx.doors()
    const timer = setTimeout(() => setGone(true), 1400)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  if (gone) return null
  return (
    <div className="doors" aria-hidden>
      <i />
      <i />
    </div>
  )
}

function Words({ text, step }: { text: string; step: number }) {
  return (
    <>
      {text.split(' ').map((word, i) => (
        <span key={i}>
          <span className="w" style={{ animationDelay: `${i * step}ms` }}>
            {word}
          </span>{' '}
        </span>
      ))}
    </>
  )
}

/** Text that arrives under redaction bars, which lift off word by word. */
export function Unredact({ text, step = 70 }: { text: string; step?: number }) {
  return (
    <span className="unredact">
      <Words text={text} step={step} />
    </span>
  )
}

/**
 * The moment after a tap. The answer was encrypted before the tap, so it is sealed at once: the card
 * is redacted and stamped while the transaction travels, and the last step ticks when it lands.
 */
export function SealScene({ text, landed, sealedCount, total }: { text: string; landed: boolean; sealedCount: number; total: number }) {
  return (
    <section className="scene compact">
      <div className={`seal-card ${landed ? 'landed' : ''}`}>
        <span className="redact">
          <Words text={text} step={45} />
        </span>
        <span className="stamp" aria-hidden>
          <svg viewBox="0 0 24 24" width="30" height="30">
            <rect x="5" y="10.5" width="14" height="10" rx="2.5" fill="currentColor" />
            <path d="M8 10.5V8a4 4 0 0 1 8 0v2.5" fill="none" stroke="currentColor" strokeWidth="2.6" />
          </svg>
        </span>
      </div>
      <p className="picked-line">You chose “{text}”</p>
      <p className="result-banner">{landed ? 'Locked in. Nobody can see what you picked.' : 'Sealed. Nobody can see what you picked.'}</p>
      <ol className="steps" role="status">
        <li className="done">
          <span className="dot" aria-hidden />
          Encrypted on your device
        </li>
        <li className={landed ? 'done' : 'now'}>
          <span className="dot" aria-hidden />
          {landed ? 'Stored in the vault' : 'On its way to the vault'}
        </li>
      </ol>
      <div className="row" style={{ justifyContent: 'center' }}>
        <Mascot mood="hush" size={84} />
        <p className="quiet">
          {sealedCount} of {total} answers sealed
        </p>
      </div>
    </section>
  )
}

/** A full-screen wait for the slow one-off steps: creating a game, taking a seat. */
export function Working({ title, tips }: { title: string; tips: string[] }) {
  return (
    <div className="working" role="status">
      <Mascot mood="spin" size={170} />
      <h1>{title}</h1>
      <div className="creep" aria-hidden>
        <i />
      </div>
      <Tips lines={tips} />
    </div>
  )
}
