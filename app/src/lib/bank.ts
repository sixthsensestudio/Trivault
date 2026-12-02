import { type Hex, concat, decodeAbiParameters, encodeAbiParameters, keccak256, numberToHex } from 'viem'

/** A trivia question. `answer` is the index (0-3) of the correct option, and never leaves the host unencrypted. */
export type Question = {
  text: string
  options: [string, string, string, string]
  answer: number
}

/** What players get to see once a question is drawn. */
export type QuestionContent = Pick<Question, 'text' | 'options'>

const CONTENT = [{ type: 'string' }, { type: 'string[4]' }] as const

export function encodeContent(q: QuestionContent): Hex {
  return encodeAbiParameters(CONTENT, [q.text, q.options])
}

export function decodeContent(content: Hex): QuestionContent | null {
  if (!content || content === '0x') return null
  try {
    const [text, options] = decodeAbiParameters(CONTENT, content)
    return { text, options: [...options] as QuestionContent['options'] }
  } catch {
    return null
  }
}

/** Per-question salt, derived from one secret the host keeps. */
export function saltOf(secret: Hex, index: number): Hex {
  return keccak256(concat([secret, numberToHex(index, { size: 32 })]))
}

/** The commitment stored on-chain for a question: it hides the text until the question is drawn. */
export function commitOf(q: QuestionContent, salt: Hex): Hex {
  return keccak256(concat([salt, encodeContent(q)]))
}

export function randomSecret(): Hex {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  return ('0x' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')) as Hex
}

/** What the host must keep to run a game: the question texts and the secret behind their salts. */
export type HostBank = { secret: Hex; questions: Question[] }

export function validateQuestion(q: Question): string | null {
  if (!q.text.trim()) return 'Every question needs a prompt.'
  if (q.options.some((o) => !o.trim())) return 'Every question needs four options.'
  if (new Set(q.options.map((o) => o.trim().toLowerCase())).size < 4) return 'Options must be different from each other.'
  if (!(q.answer >= 0 && q.answer <= 3)) return 'Mark the correct option.'
  return null
}

export const SAMPLE_BANK: Question[] = [
  { text: 'Which planet has the shortest day?', options: ['Jupiter', 'Mercury', 'Mars', 'Venus'], answer: 0 },
  { text: 'What does the "H" in FHE stand for?', options: ['Hashed', 'Homomorphic', 'Hybrid', 'Hidden'], answer: 1 },
  { text: 'Which ocean is the deepest?', options: ['Atlantic', 'Indian', 'Pacific', 'Arctic'], answer: 2 },
  { text: 'How many strings does a standard violin have?', options: ['Six', 'Five', 'Three', 'Four'], answer: 3 },
  { text: 'Which element has the chemical symbol "K"?', options: ['Potassium', 'Krypton', 'Calcium', 'Kalium oxide'], answer: 0 },
  { text: 'In which city would you find the Brandenburg Gate?', options: ['Vienna', 'Berlin', 'Prague', 'Munich'], answer: 1 },
  { text: 'What is the smallest prime number?', options: ['Zero', 'One', 'Two', 'Three'], answer: 2 },
  { text: 'Which language runs in the Ethereum Virtual Machine most often?', options: ['Rust', 'Move', 'Cairo', 'Solidity'], answer: 3 },
  { text: 'Which animal is the fastest on land?', options: ['Cheetah', 'Pronghorn', 'Lion', 'Greyhound'], answer: 0 },
  { text: 'Who painted "The Starry Night"?', options: ['Claude Monet', 'Vincent van Gogh', 'Paul Cézanne', 'Edvard Munch'], answer: 1 },
  { text: 'How many bits are in a byte?', options: ['Four', 'Sixteen', 'Eight', 'Two'], answer: 2 },
  { text: 'Which country has the most time zones, counting territories?', options: ['Russia', 'United States', 'China', 'France'], answer: 3 },
]
