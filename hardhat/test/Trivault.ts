import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { time } from "@nomicfoundation/hardhat-network-helpers";
import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import {
  Env,
  Leaderboard,
  POINTS,
  Phase,
  TieBreak,
  answer,
  balanceOf,
  commitOf,
  contentOf,
  createGame,
  deployEnv,
  fund,
  layoutOf,
  makeBank,
  openRound,
  publish,
  scoreOf,
  seedOf,
} from "./helpers";

const USDT = 1_000_000n;

describe("Trivault", function () {
  let env: Env;
  let host: HardhatEthersSigner, ada: HardhatEthersSigner, bo: HardhatEthersSigner, cy: HardhatEthersSigner;
  let outsider: HardhatEthersSigner;

  before(async function () {
    [, host, ada, bo, cy, outsider] = await ethers.getSigners();
  });

  beforeEach(async function () {
    if (!fhevm.isMock) this.skip();
    env = await deployEnv();
  });

  async function join(gameId: bigint, players: HardhatEthersSigner[]) {
    const names = ["Ada", "Bo", "Cy", "Di"];
    for (const [i, p] of players.entries()) await (await env.game.connect(p).joinGame(gameId, names[i])).wait();
  }

  /** Plays one round. `plan[i]` is true (right), false (wrong) or null (no answer) for each player. */
  async function playRound(
    gameId: bigint,
    bank: ReturnType<typeof makeBank>,
    asked: number[],
    players: HardhatEthersSigner[],
    plan: (boolean | null)[],
  ) {
    const question = await openRound(env, host, gameId, bank, asked);
    for (const [i, p] of players.entries()) {
      if (plan[i] !== null) await (await answer(env, gameId, p, bank[question].answer, plan[i] as boolean)).wait();
    }
    await (await env.game.connect(host).closeRound(gameId)).wait();
    return question;
  }

  describe("creating and joining", function () {
    it("creates a game with a 6-digit PIN and a sealed bank", async function () {
      const { gameId } = await createGame(env, host);
      const g = await env.game.getGame(gameId);
      expect(g.phase).to.eq(Phase.Lobby);
      expect(g.pin).to.be.gte(100000).and.lte(999999);
      expect(await env.game.gameOfPin(g.pin)).to.eq(gameId);
      expect(g.bankSize).to.eq(6);
      expect(g.content).to.eq("0x");
    });

    it("rejects bad configurations", async function () {
      await expect(createGame(env, host, { prizeBps: [5000, 4000] })).to.be.revertedWithCustomError(env.game, "BadConfig");
      await expect(createGame(env, host, { rounds: 7 })).to.be.revertedWithCustomError(env.game, "BadConfig");
      await expect(createGame(env, host, { roundDuration: 5 })).to.be.revertedWithCustomError(env.game, "BadConfig");
    });

    it("lets players join once, and keeps the host out", async function () {
      const { gameId } = await createGame(env, host);
      await join(gameId, [ada]);
      await expect(env.game.connect(ada).joinGame(gameId, "Ada2")).to.be.revertedWithCustomError(env.game, "AlreadyJoined");
      await expect(env.game.connect(host).joinGame(gameId, "Host")).to.be.revertedWithCustomError(env.game, "HostCannotPlay");
      await expect(env.game.connect(bo).joinGame(gameId, "")).to.be.revertedWithCustomError(env.game, "BadNickname");
      expect((await env.game.getPlayers(gameId)).map((p) => p.nickname)).to.deep.eq(["Ada"]);
    });

    it("gives every player a private shuffle seed and a zero score only they can read", async function () {
      const { gameId } = await createGame(env, host);
      await join(gameId, [ada, bo]);
      expect(await scoreOf(env, gameId, ada)).to.eq(0n);
      expect(await seedOf(env, gameId, ada)).to.not.eq(await seedOf(env, gameId, bo));
      const adaState = await env.game.playerState(gameId, ada.address);
      await expect(fhevm.userDecryptEuint(5, adaState.seed, env.gameAddress, bo)).to.be.rejected;
    });

    it("cannot start without players, and only the host can start", async function () {
      const { gameId } = await createGame(env, host);
      await expect(env.game.connect(host).startGame(gameId)).to.be.revertedWithCustomError(env.game, "NoPlayers");
      await join(gameId, [ada]);
      await expect(env.game.connect(ada).startGame(gameId)).to.be.revertedWithCustomError(env.game, "OnlyHost");
    });
  });

  describe("shuffle", function () {
    it("layoutOf is always a permutation, and covers 8 layouts", function () {
      const seen = new Set<string>();
      for (let bits = 0n; bits < 8n; bits++) {
        const layout = layoutOf(bits, 1);
        expect([...layout].sort()).to.deep.eq([0, 1, 2, 3]);
        seen.add(layout.join(""));
      }
      expect(seen.size).to.eq(8);
      expect(layoutOf(0b101_000n, 2)).to.deep.eq(layoutOf(0b101n, 1));
    });

    it("scores the tapped position through the player's own layout", async function () {
      // Whatever layouts the seeds produce, tapping the position that *shows* the right option scores,
      // and the same position tapped by someone with a different layout would not.
      const { gameId, bank } = await createGame(env, host, { rounds: 3 });
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const asked: number[] = [];
      for (let round = 1; round <= 3; round++) {
        await playRound(gameId, bank, asked, [ada, bo], [true, false]);
        await publish(env, gameId, outsider);
        expect(await scoreOf(env, gameId, ada)).to.eq(POINTS * BigInt(round));
        expect(await scoreOf(env, gameId, bo)).to.eq(0n);
      }
    });
  });

  describe("rounds", function () {
    it("draws questions with verified encrypted randomness, never repeating", async function () {
      const bank = makeBank(4);
      const { gameId } = await createGame(env, host, { rounds: 4, bank });
      await join(gameId, [ada]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const asked: number[] = [];
      for (let round = 1; round <= 4; round++) {
        const q = await playRound(gameId, bank, asked, [ada], [true]);
        const g = await env.game.getGame(gameId);
        expect(g.question).to.eq(q);
        expect(g.content).to.eq(contentOf(bank[q]));
        await publish(env, gameId, host);
      }
      expect([...asked].sort()).to.deep.eq([0, 1, 2, 3]);
    });

    it("rejects a forged draw, and a question that is not the drawn one", async function () {
      const { gameId, bank } = await createGame(env, host);
      await join(gameId, [ada]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const draw = (await env.game.getGame(gameId)).draw;
      const res = await fhevm.publicDecrypt([draw]);
      const clear = BigInt(res.clearValues[draw as `0x${string}`] as bigint);
      const drawn = Number(clear % 6n);
      const other = bank[(drawn + 1) % 6];
      await expect(
        env.game.connect(host).openRound(gameId, clear + 1n, res.decryptionProof, contentOf(bank[drawn]), bank[drawn].salt),
      ).to.be.reverted;
      await expect(
        env.game.connect(host).openRound(gameId, clear, res.decryptionProof, contentOf(other), other.salt),
      ).to.be.revertedWithCustomError(env.game, "WrongQuestion");
      expect(commitOf(bank[drawn])).to.not.eq(commitOf(other));
    });

    it("accepts one answer per player per round, only while the round is open", async function () {
      const { gameId, bank } = await createGame(env, host);
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const q = await openRound(env, host, gameId, bank, []);
      await (await answer(env, gameId, ada, bank[q].answer, true)).wait();
      await expect(answer(env, gameId, ada, bank[q].answer, true)).to.be.revertedWithCustomError(env.game, "AlreadyAnswered");
      await expect(answer(env, gameId, outsider, 0, true)).to.be.rejected;
      expect((await env.game.getPlayers(gameId)).map((p) => p.answered)).to.deep.eq([true, false]);

      await expect(env.game.connect(ada).closeRound(gameId)).to.be.revertedWithCustomError(env.game, "RoundStillOpen");
      await time.increase(61);
      await expect(answer(env, gameId, bo, bank[q].answer, true)).to.be.revertedWithCustomError(env.game, "RoundOver");
      await (await env.game.connect(ada).closeRound(gameId)).wait(); // anyone, once time is up
      expect((await env.game.getGame(gameId)).phase).to.eq(Phase.Reveal);
    });

    it("lets anyone close as soon as everybody answered", async function () {
      const { gameId, bank } = await createGame(env, host);
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const q = await openRound(env, host, gameId, bank, []);
      await (await answer(env, gameId, ada, bank[q].answer, true)).wait();
      await (await answer(env, gameId, bo, bank[q].answer, false)).wait();
      await (await env.game.connect(outsider).closeRound(gameId)).wait();
    });

    it("reveals the answer after the round, and rejects forged results", async function () {
      const { gameId, bank } = await createGame(env, host);
      await join(gameId, [ada]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const q = await playRound(gameId, bank, [], [ada], [true]);
      const handles = [...(await env.game.pendingReveal(gameId))];
      const res = await fhevm.publicDecrypt(handles);
      const forged = "0x" + "00".repeat(31) + "09" + res.abiEncodedClearValues.slice(66);
      await expect(env.game.publishResults(gameId, forged, res.decryptionProof)).to.be.reverted;
      await expect(env.game.publishResults(gameId, "0x", res.decryptionProof)).to.be.revertedWithCustomError(env.game, "BadResults");
      await (await env.game.connect(outsider).publishResults(gameId, res.abiEncodedClearValues, res.decryptionProof)).wait();
      const g = await env.game.getGame(gameId);
      expect(g.answerRevealed).to.eq(true);
      expect(g.answer).to.eq(bank[q].answer);
      expect(g.phase).to.eq(Phase.Ready);
    });
  });

  describe("leaderboard modes", function () {
    it("EveryRound: standings are decrypted and published between rounds", async function () {
      const { gameId, bank } = await createGame(env, host, { leaderboard: Leaderboard.EveryRound });
      await join(gameId, [ada, bo, cy]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await playRound(gameId, bank, [], [ada, bo, cy], [true, false, null]);
      expect((await env.game.pendingReveal(gameId)).length).to.eq(4); // answer + 3 scores
      await publish(env, gameId, outsider);
      const g = await env.game.getGame(gameId);
      expect(g.scoresRound).to.eq(1);
      expect((await env.game.getPlayers(gameId)).map((p) => p.score)).to.deep.eq([POINTS, 0n, 0n]);
    });

    it("FinalOnly: scores stay sealed until the last round, yet each player can read their own", async function () {
      const { gameId, bank } = await createGame(env, host, { leaderboard: Leaderboard.FinalOnly, rounds: 2 });
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const asked: number[] = [];
      await playRound(gameId, bank, asked, [ada, bo], [true, false]);
      expect((await env.game.pendingReveal(gameId)).length).to.eq(1); // the answer only
      await publish(env, gameId, outsider);
      expect((await env.game.getGame(gameId)).scoresRound).to.eq(0);
      expect((await env.game.getPlayers(gameId)).map((p) => p.score)).to.deep.eq([0n, 0n]);
      const adaState = await env.game.playerState(gameId, ada.address);
      await expect(fhevm.publicDecrypt([adaState.score])).to.be.rejected; // still sealed to the public
      expect(await scoreOf(env, gameId, ada)).to.eq(POINTS); // but not to Ada

      await playRound(gameId, bank, asked, [ada, bo], [true, true]);
      expect((await env.game.pendingReveal(gameId)).length).to.eq(3);
      await publish(env, gameId, outsider);
      expect((await env.game.getGame(gameId)).phase).to.eq(Phase.Finished);
      expect((await env.game.getPlayers(gameId)).map((p) => p.score)).to.deep.eq([POINTS * 2n, POINTS]);
    });
  });

  describe("prize vault", function () {
    it("locks the pool as an ERC-7984 confidential token, readable only by the host", async function () {
      const { gameId } = await createGame(env, host);
      await (await fund(env, host, gameId, 90n * USDT)).wait();
      expect(await env.vault.isFunded(gameId)).to.eq(true);
      expect(await balanceOf(env, host)).to.eq(0n);
      const pool = await env.vault.poolOf(gameId);
      expect(await fhevm.userDecryptEuint(5, pool, env.vaultAddress, host)).to.eq(90n * USDT);
      await expect(fhevm.userDecryptEuint(5, pool, env.vaultAddress, ada)).to.be.rejected;
      await expect(fhevm.publicDecrypt([pool])).to.be.rejected;

      await (await env.vault.connect(host).disclosePool(gameId)).wait();
      expect(await fhevm.publicDecryptEuint(5, pool)).to.eq(90n * USDT);
    });

    it("tops up, and only takes deposits from the host while in the lobby", async function () {
      const { gameId } = await createGame(env, host);
      await (await fund(env, host, gameId, 40n * USDT)).wait();
      await (await fund(env, host, gameId, 60n * USDT)).wait();
      const pool = await env.vault.poolOf(gameId);
      expect(await fhevm.userDecryptEuint(5, pool, env.vaultAddress, host)).to.eq(100n * USDT);

      await expect(fund(env, ada, gameId, USDT)).to.be.revertedWithCustomError(env.vault, "OnlyHost");
      expect(await balanceOf(env, ada)).to.eq(USDT); // the rejected deposit never left Ada's balance
      await join(gameId, [ada]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await expect(fund(env, host, gameId, USDT)).to.be.revertedWithCustomError(env.vault, "NotFundable");
      await expect(env.vault.connect(host).payShare(gameId, host.address, 1, 1)).to.be.revertedWithCustomError(env.vault, "OnlyGame");
      await expect(env.vault.connect(host).refundRemainder(gameId, host.address)).to.be.revertedWithCustomError(env.vault, "OnlyGame");
    });

    it("refunds the host when a game is cancelled", async function () {
      const { gameId } = await createGame(env, host);
      await (await fund(env, host, gameId, 50n * USDT)).wait();
      await expect(env.game.connect(ada).cancelGame(gameId)).to.be.revertedWithCustomError(env.game, "OnlyHost");
      await (await env.game.connect(host).cancelGame(gameId)).wait();
      expect(await balanceOf(env, host)).to.eq(50n * USDT);
      expect((await env.game.getGame(gameId)).phase).to.eq(Phase.Cancelled);
    });
  });

  describe("settlement", function () {
    it("pays the podium from the vault in the same transaction as the final reveal", async function () {
      const { gameId, bank } = await createGame(env, host, { rounds: 3, prizeBps: [6000, 3000, 1000] });
      await (await fund(env, host, gameId, 100n * USDT)).wait();
      await join(gameId, [ada, bo, cy]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const asked: number[] = [];
      const plans = [
        [true, true, true],
        [true, true, false],
        [true, false, false],
      ];
      for (const plan of plans) {
        await playRound(gameId, bank, asked, [ada, bo, cy], plan);
        await publish(env, gameId, outsider);
      }
      const g = await env.game.getGame(gameId);
      expect(g.phase).to.eq(Phase.Finished);
      expect(g.settled).to.eq(true);
      const winners = await env.game.getWinners(gameId);
      expect(winners.map((w) => [w.player, w.place])).to.deep.eq([
        [ada.address, 1n],
        [bo.address, 2n],
        [cy.address, 3n],
      ]);
      expect(await balanceOf(env, ada)).to.eq(60n * USDT);
      expect(await balanceOf(env, bo)).to.eq(30n * USDT);
      expect(await balanceOf(env, cy)).to.eq(10n * USDT);
      // each winner can decrypt the prize handle recorded for them
      expect(await fhevm.userDecryptEuint(5, winners[0].prize, env.vaultAddress, ada)).to.eq(60n * USDT);
      expect(await balanceOf(env, host)).to.eq(0n);
    });

    it("SplitPrize: tied players share the places they occupy", async function () {
      const { gameId, bank } = await createGame(env, host, {
        rounds: 1,
        tieBreak: TieBreak.SplitPrize,
        prizeBps: [6000, 3000, 1000],
      });
      await (await fund(env, host, gameId, 100n * USDT)).wait();
      await join(gameId, [ada, bo, cy]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await playRound(gameId, bank, [], [ada, bo, cy], [true, true, false]);
      await publish(env, gameId, outsider);
      // Ada and Bo tie for 1st-2nd: (60 + 30) / 2 each. Cy scored nothing, so 3rd place returns to the host.
      expect(await balanceOf(env, ada)).to.eq(45n * USDT);
      expect(await balanceOf(env, bo)).to.eq(45n * USDT);
      expect(await balanceOf(env, cy)).to.eq(0n);
      expect(await balanceOf(env, host)).to.eq(10n * USDT);
      expect((await env.game.getWinners(gameId)).map((w) => w.place)).to.deep.eq([1n, 1n]);
    });

    it("FastestAnswers: the quicker of two tied players takes the higher place", async function () {
      const { gameId, bank } = await createGame(env, host, {
        rounds: 1,
        tieBreak: TieBreak.FastestAnswers,
        prizeBps: [7000, 3000],
      });
      await (await fund(env, host, gameId, 100n * USDT)).wait();
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      const q = await openRound(env, host, gameId, bank, []);
      await (await answer(env, gameId, bo, bank[q].answer, true)).wait(); // Bo answers first
      await time.increase(20);
      await (await answer(env, gameId, ada, bank[q].answer, true)).wait();
      await (await env.game.connect(host).closeRound(gameId)).wait();
      await publish(env, gameId, outsider);
      expect((await env.game.getWinners(gameId)).map((w) => w.player)).to.deep.eq([bo.address, ada.address]);
      expect(await balanceOf(env, bo)).to.eq(70n * USDT);
      expect(await balanceOf(env, ada)).to.eq(30n * USDT);
    });

    it("returns the whole pool to the host when nobody scores", async function () {
      const { gameId, bank } = await createGame(env, host, { rounds: 1 });
      await (await fund(env, host, gameId, 100n * USDT)).wait();
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await playRound(gameId, bank, [], [ada, bo], [false, null]);
      await publish(env, gameId, outsider);
      expect((await env.game.getWinners(gameId)).length).to.eq(0);
      expect(await balanceOf(env, host)).to.eq(100n * USDT);
    });

    it("pays large split ties across transactions without losing anyone", async function () {
      const signers = (await ethers.getSigners()).slice(6, 13); // 7 players, all tied
      const { gameId, bank } = await createGame(env, host, { rounds: 1, prizeBps: [10000] });
      await (await fund(env, host, gameId, 70n * USDT)).wait();
      for (const [i, p] of signers.entries()) await (await env.game.connect(p).joinGame(gameId, `P${i}`)).wait();
      await (await env.game.connect(host).startGame(gameId)).wait();
      await playRound(gameId, bank, [], signers, signers.map(() => true));
      await publish(env, gameId, outsider);
      expect((await env.game.getGame(gameId)).settled).to.eq(false);
      // Too little gas for a payout must revert, not succeed while paying nobody.
      await expect(env.game.connect(outsider).processPayouts(gameId, { gasLimit: 400_000 })).to.be.revertedWithCustomError(
        env.game,
        "InsufficientGas",
      );
      await (await env.game.connect(outsider).processPayouts(gameId)).wait();
      expect((await env.game.getGame(gameId)).settled).to.eq(true);
      for (const p of signers) expect(await balanceOf(env, p)).to.eq(10n * USDT);
    });

    it("finishes cleanly with no prize pool", async function () {
      const { gameId, bank } = await createGame(env, host, { rounds: 1 });
      await join(gameId, [ada]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await playRound(gameId, bank, [], [ada], [true]);
      await publish(env, gameId, outsider);
      const g = await env.game.getGame(gameId);
      expect(g.phase).to.eq(Phase.Finished);
      expect(g.settled).to.eq(true);
    });
  });

  describe("ending early", function () {
    it("lets the host end between rounds and settles on the scores so far", async function () {
      const { gameId, bank } = await createGame(env, host, { rounds: 3, prizeBps: [10000], leaderboard: Leaderboard.FinalOnly });
      await (await fund(env, host, gameId, 10n * USDT)).wait();
      await join(gameId, [ada, bo]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await playRound(gameId, bank, [], [ada, bo], [false, true]);
      await publish(env, gameId, outsider);
      await (await env.game.connect(host).endEarly(gameId)).wait();
      await publish(env, gameId, outsider);
      expect((await env.game.getGame(gameId)).phase).to.eq(Phase.Finished);
      expect(await balanceOf(env, bo)).to.eq(10n * USDT);
    });

    it("lets anyone end a game the host abandoned, but only after the timeout", async function () {
      const { gameId } = await createGame(env, host);
      await join(gameId, [ada]);
      await (await env.game.connect(host).startGame(gameId)).wait();
      await expect(env.game.connect(ada).endEarly(gameId)).to.be.revertedWithCustomError(env.game, "NotStalled");
      await time.increase(15 * 60 + 1);
      await (await env.game.connect(ada).endEarly(gameId)).wait();
      await publish(env, gameId, ada);
      expect((await env.game.getGame(gameId)).phase).to.eq(Phase.Finished);
    });
  });
});
