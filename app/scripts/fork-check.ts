/**
 * Rehearses a whole game on a local fork of Sepolia, before spending real test ETH.
 *
 * What is real: Zama's ACL, FHEVM executor and input verifier (so access rules and the per-transaction
 * FHE budget are enforced), the cUSDT token, the EntryPoint, the 7702 account, input proofs from the
 * Zama relayer, and this repo's bundler and paymaster.
 * What is faked: decryption. The fork's ciphertexts never reach Zama's coprocessor, so the script
 * replaces the KMS verifier with a stub that accepts any proof and supplies the cleartexts itself.
 *
 *   anvil --fork-url https://ethereum-sepolia-rpc.publicnode.com --chain-id 11155111 --port 8546
 *   cast rpc -r http://127.0.0.1:8546 anvil_setBalance <deployer> 0x56BC75E2D63100000
 *   (cd ../hardhat && SEPOLIA_RPC_URL=http://127.0.0.1:8546 npx hardhat run scripts/deploy.ts --network sepolia)
 *   CHAIN_ID=11155111 RPC_URL=http://127.0.0.1:8546 PORT=8788 npm run server
 *   PLAYERS=3 npx tsx scripts/fork-check.ts        (also: LEADERBOARD=final, PLACES=5)
 *
 * The deploy step rewrites src/lib/generated.ts and hardhat/deployments/11155111.json with fork
 * addresses. Restore both afterwards: nothing was deployed to the real network.
 */
import { type Hex, concatHex, createPublicClient, formatEther, formatGwei, http, numberToHex, parseAbi } from 'viem'
import { generatePrivateKey } from 'viem/accounts'
import { node } from '@zama-fhe/sdk/node'
import { SAMPLE_BANK } from '../src/lib/bank.ts'
import { chainOf, deploymentOf } from '../src/lib/chain.ts'
import { Leaderboard, Phase, TieBreak, TrivaultClient, explain } from '../src/lib/client.ts'
import type { FheFactory } from '../src/lib/fhe.ts'
import { zamaFhe } from '../src/lib/fhe-zama.ts'

const chainId = 11155111
const rpcUrl = process.env.RPC_URL ?? 'http://127.0.0.1:8546'
const bundlerUrl = process.env.BUNDLER_URL ?? 'http://127.0.0.1:8788/api/bundler'
const playerCount = Number(process.env.PLAYERS ?? 3)
const leaderboard = process.env.LEADERBOARD === 'final' ? Leaderboard.FinalOnly : Leaderboard.EveryRound
// PLACES=5 pays five places, and everyone below second is tied and splits places 3 to 5: the widest payout there is.
const prizeBps = process.env.PLACES === '5' ? [4000, 2500, 1500, 1000, 1000] : [7000, 3000]
const USDT = 1_000_000n

const ACL = '0xf0Ffdc93b7E186bC2f8CB3dAA75D86d1930A433D'
const KMS_VERIFIER = '0xbE0E383937d564D7FF0BC3b46c51f0bF8d5C311A'
const ALWAYS_TRUE = '0x600160005260206000f3' // returns uint256(1) to every call
const aclAbi = parseAbi([
  'function persistAllowed(bytes32 handle, address account) view returns (bool)',
  'function isAllowedForDecryption(bytes32 handle) view returns (bool)',
])

const chain = createPublicClient({ transport: http(rpcUrl) })

/** Cleartexts the next public "decryption" hands back, in handle order. */
const reveal: { values: bigint[] } = { values: [] }
const real = zamaFhe(node())
// The SDK reads Zama's host contracts while it sets up. Point it at real Sepolia, where the KMS verifier is intact.
const sepoliaRpc = process.env.SEPOLIA_RPC_URL ?? 'https://ethereum-sepolia-rpc.publicnode.com'
const sepolia = createPublicClient({ chain: chainOf(chainId), transport: http(sepoliaRpc) })
const forkFhe: FheFactory = async (context) => {
  const zama = await real({ ...context, rpcUrl: sepoliaRpc, publicClient: sepolia })
  return {
    encrypt: zama.encrypt,
    decryptPrivately: async (_contract, handles) => handles.map(() => 0n),
    decryptPublicly: async (handles) => {
      if (reveal.values.length !== handles.length) {
        throw new Error(`Expected ${handles.length} cleartexts, the script prepared ${reveal.values.length}`)
      }
      for (const handle of handles) {
        const open = await chain.readContract({ address: ACL, abi: aclAbi, functionName: 'isAllowedForDecryption', args: [handle] })
        if (!open) throw new Error(`Handle ${handle} was not marked publicly decryptable`)
      }
      return {
        values: reveal.values,
        cleartexts: concatHex(reveal.values.map((v) => numberToHex(v, { size: 32 }))),
        proof: '0x00' as Hex,
      }
    },
  }
}

const make = () => new TrivaultClient({ chainId, rpcUrl, bundlerUrl, privateKey: generatePrivateKey(), fhe: forkFhe })

const step = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
  const t = Date.now()
  try {
    const out = await fn()
    console.log(`  ✓ ${label} (${((Date.now() - t) / 1000).toFixed(1)}s)`)
    return out
  } catch (e) {
    console.log(`  ✗ ${label}: ${explain(e)}`)
    throw e
  }
}

function expect(cond: boolean, message: string) {
  if (!cond) throw new Error(`Assertion failed: ${message}`)
}

/** Runs jobs a few at a time, so the relayer and the bundler are not hit by everyone at once. */
async function inBatches<T>(jobs: (() => Promise<T>)[], size = 5): Promise<T[]> {
  const out: T[] = []
  for (let i = 0; i < jobs.length; i += size) out.push(...(await Promise.all(jobs.slice(i, i + size).map((j) => j()))))
  return out
}

async function main() {
  expect((await chain.getChainId()) === chainId, 'the RPC is a Sepolia fork')
  const deployment = deploymentOf(chainId)
  expect(((await chain.getCode({ address: deployment.trivault })) ?? '0x') !== '0x', 'Trivault is deployed on the fork')
  await chain.request({ method: 'anvil_setCode' as never, params: [KMS_VERIFIER, ALWAYS_TRUE] as never })

  const depositOf = () =>
    chain.readContract({
      address: deployment.entryPoint,
      abi: parseAbi(['function balanceOf(address) view returns (uint256)']),
      functionName: 'balanceOf',
      args: [deployment.paymaster],
    })
  const [depositBefore, gasPrice] = await Promise.all([depositOf(), chain.getGasPrice()])

  const host = make()
  const players = Array.from({ length: playerCount }, make)
  const bank = SAMPLE_BANK.slice(0, 6)
  const rounds = 2
  console.log(`Trivault fork rehearsal: ${playerCount} players, ${rounds} rounds`)

  const { gameId, bank: hostBank } = await step('host creates a game (real input proof for the answer key)', () =>
    host.createGame(
      { name: 'Fork rehearsal', rounds, roundDuration: 600, leaderboard, tieBreak: TieBreak.SplitPrize, prizeBps },
      bank,
    ),
  )

  await step('host mints USDT, wraps it into the real cUSDT and locks 100 in the vault', () =>
    host.fundGame(gameId, 100n * USDT, { mintFirst: true, disclose: true }),
  )
  const vault = await host.vaultInfo(gameId)
  expect(vault.funded, 'the vault holds the pool')
  expect(vault.disclosed, 'the pool is disclosed')

  await step(`${playerCount} players join`, () => inBatches(players.map((p, i) => () => p.joinGame(gameId, `P${i + 1}`))))
  // Joins land in any order. Standings are indexed by on-chain join order, so follow that from here on.
  const joined = (await host.getPlayers(gameId)).map((p) => p.account)
  players.sort((a, b) => joined.indexOf(a.address) - joined.indexOf(b.address))
  for (const p of players.slice(0, 2)) {
    const { seed } = await p.playerState(gameId)
    const allowed = await chain.readContract({ address: ACL, abi: aclAbi, functionName: 'persistAllowed', args: [seed, p.address] })
    expect(allowed, 'a player may decrypt their own shuffle seed')
  }

  await step('host starts the game (FHE randomness draws the first question)', () => host.startGame(gameId))

  const rest = prizeBps.length === 2 ? 0n : 50n
  // Standings the stub KMS will "decrypt": the first player leads, the second follows, the rest are level.
  const scoresAfter = (round: number) => players.map((_, i) => (i === 0 ? 100n * BigInt(round) : i === 1 ? 100n : rest))

  for (let round = 1; round <= rounds; round++) {
    reveal.values = [BigInt(7 * round)]
    const question = await step(`round ${round}: host opens the drawn question`, () => host.openRound(gameId, hostBank))
    expect((await host.getGame(gameId)).phase === Phase.Open, 'round is open')

    await step(`round ${round}: ${playerCount} players submit encrypted answers`, () =>
      inBatches(players.map((p, i) => () => p.submitAnswer(gameId, i % 4))),
    )
    await step(`round ${round}: a player closes the round`, () => players[playerCount - 1].closeRound(gameId))

    const last = round === rounds
    const showScores = last || leaderboard === Leaderboard.EveryRound
    reveal.values = [BigInt(bank[question].answer), ...(showScores ? scoresAfter(round) : [])]
    await step(`round ${round}: results are published${last ? ' and the vault pays the podium' : ''}`, () =>
      players[0].publishResults(gameId),
    )
  }

  let final = await host.getGame(gameId)
  expect(final.phase === Phase.Finished, 'game is finished')
  for (let i = 0; !final.settled && i < 10; i++) {
    await step('remaining payouts are processed', () => host.processPayouts(gameId))
    final = await host.getGame(gameId)
  }
  expect(final.settled, 'vault is settled')

  const winners = await host.getWinners(gameId)
  console.log(`    podium: ${winners.map((w) => `#${w.place} P${players.findIndex((p) => p.address === w.player) + 1} ${w.numerator}/${w.denominator}`).join(', ')}`)
  expect(winners.length === (prizeBps.length === 2 ? 2 : playerCount) && winners[0].player === players[0].address && winners[1].player === players[1].address, 'podium order')
  for (const w of winners) {
    const allowed = await chain.readContract({ address: ACL, abi: aclAbi, functionName: 'persistAllowed', args: [w.prize, w.player] })
    expect(allowed, 'a winner may decrypt their prize')
    const balance = await chain.readContract({
      address: deployment.cusdt,
      abi: parseAbi(['function confidentialBalanceOf(address) view returns (bytes32)']),
      functionName: 'confidentialBalanceOf',
      args: [w.player],
    })
    expect(BigInt(balance) !== 0n, 'a winner holds a cUSDT balance')
    const own = await chain.readContract({ address: ACL, abi: aclAbi, functionName: 'persistAllowed', args: [balance, w.player] })
    expect(own, 'a winner may decrypt their cUSDT balance')
  }
  const spent = depositBefore - (await depositOf())
  console.log(`  sponsored gas: about ${(Number(spent / gasPrice) / 1e6).toFixed(1)}M gas for the whole game`)
  console.log(`  (${formatEther(spent)} ETH at the fork's ${formatGwei(gasPrice)} gwei)`)
  console.log('Rehearsal passed.')
  process.exit(0)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
