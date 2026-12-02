/**
 * Plays a whole game headlessly, through the same client code the app uses: embedded wallets,
 * sponsored user operations, encrypted answers, private and public decryption, vault payout.
 *
 *   npx tsx scripts/e2e.ts                 (local Hardhat node + local server)
 *   CHAIN_ID=11155111 npx tsx scripts/e2e.ts
 */
import { generatePrivateKey } from 'viem/accounts'
import { node } from '@zama-fhe/sdk/node'
import { SAMPLE_BANK, decodeContent } from '../src/lib/bank.ts'
import { defaultRpc } from '../src/lib/chain.ts'
import { Leaderboard, Phase, TieBreak, TrivaultClient, explain } from '../src/lib/client.ts'
import { localFhe } from '../src/lib/fhe-local.ts'
import { zamaFhe } from '../src/lib/fhe-zama.ts'
import { layoutOf } from '../src/lib/shuffle.ts'

const chainId = Number(process.env.CHAIN_ID ?? 31337)
const rpcUrl = process.env.RPC_URL || defaultRpc(chainId)
const bundlerUrl = process.env.BUNDLER_URL ?? 'http://127.0.0.1:8787/api/bundler'
const leaderboard = process.env.LEADERBOARD === 'final' ? Leaderboard.FinalOnly : Leaderboard.EveryRound
const USDT = 1_000_000n

const make = () =>
  new TrivaultClient({
    chainId,
    rpcUrl,
    bundlerUrl,
    privateKey: (process.env.E2E_KEYS?.split(',')[made++] as `0x${string}` | undefined) ?? generatePrivateKey(),
    fhe: chainId === 31337 ? localFhe : zamaFhe(node()),
  })
let made = 0

const step = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t = Date.now()
  try {
    const out = await fn()
    console.log(`  ✓ ${label} (${((Date.now() - t) / 1000).toFixed(1)}s)`)
    // Each wallet reads through a load-balanced public RPC. Give every node a block to see the step.
    if (chainId !== 31337) await new Promise((r) => setTimeout(r, 13_000))
    return out
  } catch (e) {
    console.log(`  ✗ ${label}: ${explain(e)}`)
    throw e
  }
}

function expect(cond: boolean, message: string) {
  if (!cond) throw new Error(`Assertion failed: ${message}`)
}

async function main() {
  const host = make()
  const count = Math.max(3, Number(process.env.PLAYERS ?? 3)) // PLAYERS=10 fills a game
  const players = Array.from({ length: count }, make)
  const names = ['Ada', 'Bo', 'Cy', ...Array.from({ length: count - 3 }, (_, i) => `P${i + 4}`)]
  const bank = SAMPLE_BANK.slice(0, 6)
  // Ada always answers right, Bo is right on the first round only, Cy never is.
  const plan = (player: number, round: number) => player === 0 || (player === 1 && round === 1)
  const rounds = 2

  console.log(`Trivault e2e on chain ${chainId}`)
  console.log(`  host ${host.address}`)

  const { gameId, pin, bank: hostBank } = await step('host creates a game with a sealed answer key', () =>
    host.createGame(
      { name: 'E2E quiz', rounds, roundDuration: 120, leaderboard, tieBreak: TieBreak.SplitPrize, prizeBps: [7000, 3000] },
      bank,
    ),
  )
  console.log(`    game ${gameId}, PIN ${pin}`)
  expect((await host.gameOfPin(pin)) === gameId, 'PIN resolves to the game')

  await step('host mints test cUSDT, locks 100 in the vault and discloses the pool', () =>
    host.fundGame(gameId, 100n * USDT, { mintFirst: true, disclose: true }),
  )
  expect((await host.poolSize(gameId, true)) === 100n * USDT, 'host reads the pool')
  expect((await players[0].poolSize(gameId, false)) === 100n * USDT, 'players read the disclosed pool')

  await step(`${count} players join with the PIN`, () => Promise.all(players.map((p, i) => p.joinGame(gameId, names[i]))))
  const seeds = await step('each player privately decrypts their shuffle seed', () => Promise.all(players.map((p) => p.mySeed(gameId))))

  await step('host starts the game (first question is drawn with FHE randomness)', () => host.startGame(gameId))

  for (let round = 1; round <= rounds; round++) {
    const question = await step(`round ${round}: host proves the draw and opens the question`, () => host.openRound(gameId, hostBank))
    const game = await host.getGame(gameId)
    expect(game.phase === Phase.Open && game.round === round, 'round is open')
    expect(decodeContent(game.content)?.text === bank[question].text, 'the published question is the drawn one')

    await step(`round ${round}: players submit encrypted answers`, () =>
      Promise.all(
        players.map((p, i) => {
          const layout = layoutOf(seeds[i], round)
          const option = plan(i, round) ? bank[question].answer : (bank[question].answer + 1) % 4
          return p.submitAnswer(gameId, layout.indexOf(option))
        }),
      ),
    )
    await step(`round ${round}: a player closes the round (everyone answered)`, () => players[2].closeRound(gameId))
    await step(`round ${round}: a player publishes the KMS-signed results`, () => players[1].publishResults(gameId))

    const after = await host.getGame(gameId)
    expect(after.answerRevealed && after.answer === bank[question].answer, 'the correct answer is revealed')
    const mine = await step(`round ${round}: each player privately decrypts their own score`, () =>
      Promise.all(players.map((p) => p.myScore(gameId))),
    )
    console.log(`    private scores: ${mine.join(', ')}`)
    // Joins land on-chain in any order, so match standings to wallets by address.
    const standings = await host.getPlayers(gameId)
    const publicScores = players.map((p) => standings.find((s) => s.account === p.address)?.score)
    if (round < rounds) {
      if (leaderboard === Leaderboard.FinalOnly) expect(after.scoresRound === 0, 'standings are still sealed')
      else expect(publicScores.join() === mine.map(Number).join(), 'public standings match')
    }
  }

  const final = await host.getGame(gameId)
  expect(final.phase === Phase.Finished, 'game is finished')
  expect(final.settled, 'vault is settled')
  const winners = await host.getWinners(gameId)
  console.log(`    podium: ${winners.map((w) => `#${w.place} ${names[players.findIndex((p) => p.address === w.player)]}`).join(', ')}`)
  expect(winners.length === 2 && winners[0].player === players[0].address && winners[1].player === players[1].address, 'podium order')

  const balances = await step('winners privately decrypt their cUSDT balance', () => Promise.all(players.map((p) => p.myBalance())))
  console.log(`    balances: ${balances.map((b) => Number(b) / 1e6).join(', ')} cUSDT`)
  expect(balances[0] === 70n * USDT && balances[1] === 30n * USDT && balances.slice(2).every((b) => b === 0n), 'prizes paid from the vault')
  expect((await players[0].myPrize(winners[0].prize)) === 70n * USDT, 'winner decrypts the prize handle')

  console.log('All good.')
  process.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
