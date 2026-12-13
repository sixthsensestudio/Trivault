# Trivault

Live trivia on Sepolia where the answers are sealed and the prize sits in a vault.

A host writes the questions, loads the correct answers encrypted with FHEVM, and locks a prize pool in an
escrow contract as an ERC-7984 confidential token. Players join with a six-digit PIN. Nobody installs a
wallet or pays gas: each device gets an embedded wallet and a paymaster covers every transaction. Answers
are submitted encrypted, scored on-chain against the encrypted key, and when the game ends the vault pays
the winners.

Built for the Zama Developer Program, Mainnet Season 5 (Confidential Gaming).

| | |
| --- | --- |
| **Play** | https://trivault-app.vercel.app (host from one device, join from phones with the PIN) |
| **Video pitch** | VIDEO_LINK |
| **X post** | X_POST_LINK |
| **Contracts** | [Trivault](https://sepolia.etherscan.io/address/0xEE2feBA8eE0DC4d718Ba8ecbE69F66382E4A901F) · [TrivaultVault](https://sepolia.etherscan.io/address/0xeb0e72687F1aBEf5B22B3138ED1A8b54241b1AFF) · [TrivaultPaymaster](https://sepolia.etherscan.io/address/0x23007a6eE0cFAA594ED857e8BbF3BC3C0331Ab42) on Sepolia |

> **Disclaimer.** Trivault is an experimental hackathon project running on the Sepolia test network. It has
> not been audited, and it is not affiliated with, endorsed by or operated by Zama. Prizes are testnet
> tokens with no monetary value, and nothing here is gambling, a financial product or financial advice.
> Your wallet key is stored in this browser only: clearing site data deletes it. Use at your own risk.

The same disclaimer is shown at the bottom of every screen of the app (`app/src/app/disclaimer.ts`).

## For judges

Where to look for each criterion of the Confidential Gaming bounty:

| Criterion | In Trivault |
| --- | --- |
| Gameplay and UX | No wallet, no gas, no install: join with a PIN like a party quiz. On-chain waits are staged as part of the show ([How it feels to play](#how-it-feels-to-play)). |
| Confidentiality design | Answer key, every answer, scores, per-player option order and prizes are encrypted, and the game could not work otherwise ([What stays encrypted](#what-stays-encrypted)). |
| Fairness | Questions are drawn with `FHE.randEuint16()` and the draw is accepted only with a KMS proof. Question texts are committed up front, and every result is checked against a KMS proof ([Fairness](#fairness)). |
| Functionality | Deployed on Sepolia and played end to end there, from prize lock to payout. `npm run e2e` replays a whole game against the live contracts ([Deploy to Sepolia](#deploy-to-sepolia)). |
| Code quality | 29 contract tests on the FHEVM mock, plus scripts that play a full game headlessly, through the UI, and on a Sepolia fork ([Tests](#tests)). |

### Try it in two minutes

1. Open https://trivault-app.vercel.app on a laptop and choose to host. The app mints test cUSDT for you; write
   questions or keep the eight sample ones it fills in, lock a prize and start the lobby.
2. Open the same address on a phone (or a private window) and enter the six-digit PIN.
3. Play a round. Your score is decrypted only on your device. When the game ends the vault pays the
   winner, and the wallet page (the address in the top bar) shows the decrypted prize.

The bundler runs on a free instance that sleeps when idle, so the very first action after a quiet spell can
take up to a minute.

## How a game goes

1. **Host sets up.** Questions, number of rounds, time per question, and two rules:
   - leaderboard: shown after every round, or sealed until the final podium;
   - ties: tied players split the prize, or the fastest answers win.
   The correct answers are encrypted in the browser. Question texts are only committed to (hashed), so the
   bank cannot be read from the chain ahead of time.
2. **Host locks a prize.** Test cUSDT is transferred to the vault with `confidentialTransferAndCall`. The
   amount is encrypted; the host can choose to disclose it to players.
3. **Players join with the PIN.** Joining draws each player a private random seed on-chain.
4. **Each round:**
   - the contract draws the next question with `FHE.randEuint16()`; the draw is publicly decrypted and the
     contract verifies the KMS proof before accepting it, so neither host nor players can pick or predict
     the question;
   - every player sees the four options in an order derived from their private seed, so "the second one"
     means nothing to anyone else;
   - a player taps a position; the app sends it encrypted (all four possible taps are encrypted ahead of
     time, so the tap itself is instant); the contract undoes that player's shuffle under encryption, compares with the encrypted key, and adds the points to the player's encrypted score;
   - when the round closes, the correct answer is revealed (with a proof). Standings are revealed too if
     the host chose a round-by-round leaderboard. Otherwise they stay sealed.
5. **Players can decrypt their own score at any time.** Nobody else can.
6. **The end.** The final scores are decrypted with a proof, the contract ranks the players, and in that
   same transaction the vault pays the winners' wallets. Each winner decrypts their own prize.

## How it feels to play

The waits a blockchain game has are played as part of the show instead of being hidden behind spinners.

- **Dial**, a small safe with a face in its combination dial, reacts to every phase: waving in the lobby,
  spinning while a question is drawn, hushing when an answer is sealed, cheering or sulking at the result.
- **Sound** is synthesised in the browser (no audio files): a lobby groove, a ticking pulse while a question
  is open, a drum roll while the network unseals, stingers for right and wrong, a podium fanfare. The top
  bar has a sound toggle.
- **Each question** opens with a get-ready beat, then four coloured tiles pop in next to a round clock.
- **Results** arrive as a verdict with confetti, the answer flipping in, and standings whose rows slide to
  their new rank while scores count up. The podium steps up one place at a time.

`app/src/app/sound.ts`, `mascot.tsx` and `fx.tsx` hold all of it. Motion is switched off for visitors who
ask for reduced motion.

## What stays encrypted

| Data | Who can read it |
| --- | --- |
| Answer key | Nobody. After a round closes, only that question's answer is revealed. |
| A player's answers | Nobody, ever. Not the host, not other players. |
| A player's score | That player, at any time. Everyone only when the leaderboard rule (or the end of the game) reveals it. |
| A player's option order | That player only. |
| Prize pool | The host. Everyone, if the host discloses it. |
| Prize paid to a winner | That winner. |

If this state were public the game would not work: the first player to answer would hand the answer to
everyone else, and a sealed leaderboard would be impossible.

What is public: who joined, who has answered (not what), when they answered (used for the fastest-answers
tie rule), and question texts once drawn.

## Fairness

- **Question order** comes from on-chain encrypted randomness. The draw is revealed through a public
  decryption whose KMS signatures are checked by the contract (`FHE.checkSignatures`), then mapped onto the
  questions not yet asked.
- **Question texts** are bound by commitments made when the game is created. The host cannot swap a
  question after seeing the draw: `openRound` rejects content that does not match the commitment.
- **The answer key** is fixed, encrypted, at creation.
- **Results** (answers and scores) only enter the contract with a KMS proof, and anyone may submit them.
  The host cannot withhold or alter an outcome.
- **The prize** is escrowed before the game starts and only the game contract can release it. If the host
  walks away mid-game, anyone can end the game after 15 minutes and the vault settles on the scores so far.

## Architecture

```
hardhat/                    contracts, tests, deploy script
  contracts/Trivault.sol         game logic: rounds, encrypted scoring, reveals, ranking
  contracts/TrivaultVault.sol    ERC-7984 escrow: encrypted pool, homomorphic prize shares
  contracts/TrivaultPaymaster.sol  ERC-4337 paymaster with an on-chain sponsorship policy
app/                        web app and server
  src/lib/                   framework-free client: wallet, sponsored sends, FHE, game actions
  src/pages/                 React screens: join, host setup, host control room, player
  server/bundler.ts          minimal ERC-4337 bundler (EntryPoint v0.8)
  scripts/e2e.ts             plays a whole game headlessly through the client
  scripts/ui-check.ts        plays a whole game through the UI in a headless browser
```

### Embedded wallets and gas

- The wallet is a key generated on the device on first visit.
- The wallet page (the address in the top bar) shows the cUSDT balance, decrypted for its owner only, sends
  cUSDT as a confidential transfer, and backs up or imports the key. `scripts/wallet-check.ts` exercises it.
- [EIP-7702](https://eips.ethereum.org/EIPS/eip-7702) delegates that address to the canonical
  `Simple7702Account`, turning it into a smart account **without changing its address**. This matters for
  FHE: the ACL grants and the decryption permits are tied to an address that can still sign with a plain
  key, and encrypted inputs stay bound to the real sender (a shared forwarder would let players replay each
  other's ciphertexts).
- Every action is an ERC-4337 user operation. `TrivaultPaymaster` sponsors it if every call targets the
  Trivault contracts or the prize token, with no ETH value attached.
- `app/server/bundler.ts` relays the operations. It implements the standard bundler JSON-RPC methods, so
  the app can be pointed at any EntryPoint v0.8 bundler by setting `VITE_BUNDLER_URL`.

### FHE

- Contracts use `@fhevm/solidity` and OpenZeppelin Confidential Contracts (ERC-7984).
- The app uses the Zama SDK (`@zama-fhe/sdk`) for encryption, private decryption and public decryption.
  Because the wallet is a local key, the decryption permit is signed silently.
- The prize token on Sepolia is `cUSDTMock` from the Zama confidential token registry
  (`0x4E7B06D78965594eB5EF5414c357ca21E1554491`); the app mints and wraps test USDT for the host.

## Run it locally

Needs Node 22 or newer. Four terminals:

```bash
# 1. local chain with a mock FHEVM
cd hardhat && npm install && npx hardhat node

# 2. deploy (also installs the ERC-4337 contracts and mock tokens locally)
cd hardhat && npm run deploy:localhost

# 3. server: bundler + local FHE helper (any funded local key works as relayer)
cd app && npm install
CHAIN_ID=31337 RELAYER_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d npm run server

# 4. app
cd app && VITE_CHAIN_ID=31337 npm run dev
```

Open http://localhost:5173. Host in one browser profile and join from another (or a private window): each
profile has its own wallet, and a host cannot join their own game.

## Tests

```bash
cd hardhat && npm test                      # contracts: 29 tests on the FHEVM mock
cd app && CHAIN_ID=31337 npm run e2e        # a full game through wallets, bundler, paymaster and vault
cd app && APP_URL=http://localhost:5173 npm run ui-check   # a full game through the UI (headless browser)
cd app && PLAYERS=12 npm run fork-check     # a full game on a local fork of Sepolia (see the script header)
```

`fork-check` is a dress rehearsal that costs no test ETH. It plays a game against a fork of Sepolia, so Zama's
real ACL, executor and input verifier, the real cUSDT, the real EntryPoint and real relayer input proofs are all
in play. Only decryption is faked, because a fork's ciphertexts never reach Zama's coprocessor. Treat its gas
figures as a lower bound: FHE calls measured about three times higher on Sepolia itself.

The contract tests cover both leaderboard modes, both tie rules, forged draws and results, the vault
(deposits, refunds, split payouts), ending early, the paymaster policy, and a game at full capacity checked against
Sepolia's per-transaction gas cap.

## Deploy to Sepolia

1. Put a funded key in `hardhat/.env` (`DEPLOYER_PRIVATE_KEY`). About 0.1 Sepolia ETH covers deployment,
   the paymaster deposit (0.1 ETH by default, `PAYMASTER_DEPOSIT` to change it) and the relayer float.
   On Sepolia a 3-player, 2-round game cost the sponsor about 0.0003 ETH and a full 10-player one about
   0.0005 ETH. Wallets offer a tip between 0.01 and 0.2 gwei, so a fee spike can make a game at most 20
   times dearer.
2. `cd hardhat && npm run deploy:sepolia`. This deploys the contracts, deposits ETH for the paymaster, and
   writes the addresses to `app/src/lib/generated.ts`.
3. Put a relayer key in `app/.env` (`RELAYER_PRIVATE_KEY`; it can be the same key).
4. Run the app and the bundler. Either:
   - **One server:** `cd app && npm run build && npm start` serves both. The included `render.yaml` deploys
     this to Render; set `RELAYER_PRIVATE_KEY` there.
   - **Static app plus bundler (the live setup):** the bundler runs on Render (`cd app && npm ci`, then
     `npm start`, with `CHAIN_ID=11155111`, `RELAYER_PRIVATE_KEY`, and `ALLOWED_ORIGINS` set to the app's
     origin). The app is built with `VITE_CHAIN_ID=11155111` and `VITE_BUNDLER_URL=https://<bundler>/api/bundler`
     and served by Vercel (`app/vercel.json` adds the cross-origin isolation headers the FHE runtime needs).
5. Check `GET /api/health` on the bundler for the relayer balance and paymaster deposit.

To verify the deployment end to end: `cd app && CHAIN_ID=11155111 npm run e2e` while the server is running.

The server and the app read the chain through several keyless public RPCs with failover. Set `RPC_URL` (server)
and `VITE_RPC_URL` (app) to your own endpoint, or a comma-separated list, if you have one.

### Current Sepolia deployment

| Contract | Address |
| --- | --- |
| Trivault | `0xEE2feBA8eE0DC4d718Ba8ecbE69F66382E4A901F` |
| TrivaultVault | `0xeb0e72687F1aBEf5B22B3138ED1A8b54241b1AFF` |
| TrivaultPaymaster | `0x23007a6eE0cFAA594ED857e8BbF3BC3C0331Ab42` |
| cUSDT (Zama mock) | `0x4E7B06D78965594eB5EF5414c357ca21E1554491` |

## Limits worth knowing

- **Speed.** Sepolia produces a block every 12 seconds and decryptions take a few seconds, so a round takes
  about a minute and a half. The host sets thinking time only; the app adds 40 seconds on-chain so the
  question can reach every screen and answers can land. An answer locks in 10 to 20 seconds after the tap.
- **Shuffle.** Each player gets one of 8 layouts per round (rotation and mirroring of the four options),
  chosen by 3 bits of their private seed. That is enough to make positions meaningless between players,
  while keeping the encrypted un-shuffle to a handful of cheap operations.
- **Capacity.** Up to 10 players, 40 bank questions and 20 rounds per game.
- **The host knows the answers.** The contract keeps the host from joining with the hosting wallet, but a
  host could play from another device. The host is the one funding the prize.
- **Question bank storage.** The texts and the commitment secret live in the host's browser. Hosting must
  continue from the same browser profile.
- **Wallet keys** are kept in browser storage, which suits a testnet game and nothing more.

## Licence

Contracts are based on Zama's FHEVM Hardhat template, BSD-3-Clause-Clear (see `hardhat/LICENSE`).
