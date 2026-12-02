/**
 * The per-player option shuffle. Mirrors `Trivault._unshuffle` in the contract.
 *
 * Every round consumes 3 bits of the player's private seed: 2 bits of rotation and 1 bit of mirroring,
 * giving one of 8 layouts. `layout[position]` is the canonical option shown at that position.
 * The player submits the *position* they tapped; the contract undoes the shuffle under encryption.
 */
export function layoutOf(seed: bigint, round: number): number[] {
  const bits = Number((seed >> BigInt(3 * (round - 1))) & 7n)
  const rotation = bits & 3
  const mirror = bits >> 2 ? 3 : 0
  return [0, 1, 2, 3].map((position) => ((position ^ mirror) + rotation) & 3)
}
