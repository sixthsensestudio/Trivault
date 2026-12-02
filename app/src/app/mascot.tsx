import type { CSSProperties } from 'react'

export type Mood = 'idle' | 'wave' | 'think' | 'spin' | 'hush' | 'cheer' | 'sad' | 'peek'

const MOUTHS: Record<Mood, string> = {
  idle: 'M49 71 Q60 80 71 71',
  wave: 'M47 69 Q60 84 73 69 Z',
  think: 'M53 72 Q61 77 68 70',
  spin: 'M54 73 a6 6 0 1 0 12 0 a6 6 0 1 0 -12 0',
  hush: 'M51 73 H69',
  cheer: 'M45 67 Q60 90 75 67 Z',
  sad: 'M50 77 Q60 68 70 77',
  peek: 'M52 73 Q60 78 68 73',
}

/**
 * Dial, the Trivault mascot: a little safe whose face sits inside its combination dial.
 * The mood drives the mouth, the eyes, the arms and a CSS animation.
 */
export function Mascot({ mood = 'idle', size = 140, label }: { mood?: Mood; size?: number; label?: string }) {
  const eyesUp = mood === 'think'
  const closed = mood === 'cheer'
  const armsUp = mood === 'cheer' || mood === 'wave'
  return (
    <svg
      className={`mascot mood-${mood}`}
      width={size}
      height={size}
      viewBox="0 0 120 120"
      role={label ? 'img' : 'presentation'}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      <ellipse className="m-shadow" cx="60" cy="112" rx="34" ry="5" />
      <g className="m-body">
        {/* feet */}
        <rect x="34" y="98" width="18" height="11" rx="5" fill="#0e1440" />
        <rect x="68" y="98" width="18" height="11" rx="5" fill="#0e1440" />
        {/* arms: the safe's handle bars */}
        <g className="m-arm m-arm-l" style={{ transformOrigin: '20px 62px' }}>
          <path d={armsUp ? 'M20 62 L7 40' : 'M20 62 L8 76'} stroke="#0e1440" strokeWidth="6" strokeLinecap="round" />
          <circle cx={armsUp ? 7 : 8} cy={armsUp ? 40 : 76} r="6" fill="#ffc933" stroke="#0e1440" strokeWidth="4" />
        </g>
        <g className="m-arm m-arm-r" style={{ transformOrigin: '100px 62px' }}>
          <path d={mood === 'cheer' ? 'M100 62 L113 40' : mood === 'hush' ? 'M100 62 L84 72' : 'M100 62 L112 76'} stroke="#0e1440" strokeWidth="6" strokeLinecap="round" />
          <circle
            cx={mood === 'cheer' ? 113 : mood === 'hush' ? 84 : 112}
            cy={mood === 'cheer' ? 40 : mood === 'hush' ? 72 : 76}
            r="6"
            fill="#ffc933"
            stroke="#0e1440"
            strokeWidth="4"
          />
        </g>
        {/* the safe */}
        <rect x="18" y="16" width="84" height="86" rx="20" fill="#ffc933" stroke="#0e1440" strokeWidth="5" />
        <rect x="26" y="24" width="68" height="70" rx="14" fill="none" stroke="#0e1440" strokeOpacity="0.18" strokeWidth="3" />
        {[
          [29, 27],
          [91, 27],
          [29, 91],
          [91, 91],
        ].map(([x, y]) => (
          <circle key={`${x}-${y}`} cx={x} cy={y} r="2.6" fill="#0e1440" />
        ))}
        {/* the dial */}
        <g className="m-dial" style={{ transformOrigin: '60px 59px' }}>
          <circle cx="60" cy="59" r="31" fill="#f7f5ff" stroke="#0e1440" strokeWidth="5" />
          {Array.from({ length: 12 }, (_, i) => (
            <line
              key={i}
              x1="60"
              y1="31"
              x2="60"
              y2={i % 3 === 0 ? 37 : 34.5}
              stroke="#0e1440"
              strokeWidth={i % 3 === 0 ? 3 : 2}
              strokeLinecap="round"
              transform={`rotate(${i * 30} 60 59)`}
            />
          ))}
        </g>
        {/* the face */}
        <g className="m-face">
          {closed ? (
            <>
              <path d="M43 56 Q49 49 55 56" fill="none" stroke="#0e1440" strokeWidth="4" strokeLinecap="round" />
              <path d="M65 56 Q71 49 77 56" fill="none" stroke="#0e1440" strokeWidth="4" strokeLinecap="round" />
            </>
          ) : (
            <g className="m-eyes">
              <ellipse cx="49" cy={eyesUp ? 53 : 56} rx="5.5" ry="7" fill="#0e1440" />
              <ellipse cx="71" cy={eyesUp ? 53 : 56} rx="5.5" ry="7" fill="#0e1440" />
              <circle cx={eyesUp ? 51 : 50.5} cy={eyesUp ? 49.5 : 53} r="2" fill="#f7f5ff" />
              <circle cx={eyesUp ? 73 : 72.5} cy={eyesUp ? 49.5 : 53} r="2" fill="#f7f5ff" />
            </g>
          )}
          {mood === 'sad' && <path d="M43 46 L54 49 M77 46 L66 49" stroke="#0e1440" strokeWidth="3" strokeLinecap="round" />}
          <path
            d={MOUTHS[mood]}
            fill={mood === 'cheer' || mood === 'wave' ? '#ff6b5e' : 'none'}
            stroke="#0e1440"
            strokeWidth="4"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <circle cx="40" cy="67" r="4" fill="#ff6b5e" opacity="0.55" />
          <circle cx="80" cy="67" r="4" fill="#ff6b5e" opacity="0.55" />
        </g>
      </g>
    </svg>
  )
}

const TINTS = ['#ffc933', '#3ddba5', '#b9a8ff', '#ff6b5e', '#7fd4ff', '#ffa1d0', '#c8f05a', '#ffb072']

function hash(text: string) {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}

/** A small face for each player, picked from their wallet address so it is the same on every screen. */
export function Avatar({ address, size = 40, sealed = false }: { address: string; size?: number; sealed?: boolean }) {
  const h = hash(address.toLowerCase())
  const tint = TINTS[h % TINTS.length]
  const eyes = (h >> 4) % 3
  const mouth = (h >> 8) % 3
  const style: CSSProperties = { flex: 'none' }
  return (
    <svg className="avatar" width={size} height={size} viewBox="0 0 40 40" style={style} aria-hidden>
      <rect x="3" y="3" width="34" height="34" rx="11" fill={tint} stroke="#0e1440" strokeWidth="3" />
      {sealed ? (
        <>
          <path d="M11 17 h6 M23 17 h6" stroke="#0e1440" strokeWidth="3" strokeLinecap="round" />
          <path d="M13 26 H27" stroke="#0e1440" strokeWidth="3" strokeLinecap="round" strokeDasharray="1 4" />
        </>
      ) : (
        <>
          {eyes === 0 && (
            <>
              <circle cx="14" cy="17" r="3" fill="#0e1440" />
              <circle cx="26" cy="17" r="3" fill="#0e1440" />
            </>
          )}
          {eyes === 1 && (
            <>
              <ellipse cx="14" cy="17" rx="2.4" ry="4" fill="#0e1440" />
              <ellipse cx="26" cy="17" rx="2.4" ry="4" fill="#0e1440" />
            </>
          )}
          {eyes === 2 && <path d="M10.5 18 Q14 13 17.5 18 M22.5 18 Q26 13 29.5 18" fill="none" stroke="#0e1440" strokeWidth="3" strokeLinecap="round" />}
          <path
            d={mouth === 0 ? 'M14 25 Q20 31 26 25' : mouth === 1 ? 'M15 26 Q20 29 25 26' : 'M14 25 Q20 32 26 25 Z'}
            fill={mouth === 2 ? '#0e1440' : 'none'}
            stroke="#0e1440"
            strokeWidth="3"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  )
}
