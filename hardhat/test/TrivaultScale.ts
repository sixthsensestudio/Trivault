import { expect } from "chai";
import { ethers, fhevm } from "hardhat";
import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { Leaderboard, Phase, TieBreak, answer, balanceOf, createGame, deployEnv, fund, openRound, publish } from "./helpers";

// Sepolia caps a transaction at ~16.7M gas (EIP-7825). The heaviest calls must fit with room to spare,
// because they are relayed inside an ERC-4337 bundle.
const GAS_BUDGET = 12_000_000n;

describe("Trivault at full capacity", function () {
  it("runs a full game within the per-transaction gas cap", async function () {
    if (!fhevm.isMock) this.skip();
    this.timeout(600_000);
    const [funder, host] = await ethers.getSigners();
    const env = await deployEnv();
    const max = Number(await env.game.MAX_PLAYERS());
    const players: HardhatEthersSigner[] = [];
    for (let i = 0; i < max; i++) {
      const wallet = ethers.Wallet.createRandom().connect(ethers.provider) as unknown as HardhatEthersSigner;
      await (await funder.sendTransaction({ to: wallet.address, value: ethers.parseEther("1") })).wait();
      players.push(wallet);
    }

    const { gameId, bank } = await createGame(env, host, {
      rounds: 1,
      leaderboard: Leaderboard.EveryRound,
      tieBreak: TieBreak.SplitPrize,
      prizeBps: [5000, 2000, 1500, 1000, 500],
    });
    await (await fund(env, host, gameId, BigInt(max) * 10_000_000n)).wait();
    for (const [i, p] of players.entries()) await (await env.game.connect(p).joinGame(gameId, `P${i}`)).wait();
    await expect(env.game.connect(funder).joinGame(gameId, "late")).to.be.revertedWithCustomError(env.game, "GameFull");

    await (await env.game.connect(host).startGame(gameId)).wait();
    const q = await openRound(env, host, gameId, bank, []);
    for (const p of players) await (await answer(env, gameId, p, bank[q].answer, true)).wait();

    const close = await (await env.game.connect(host).closeRound(gameId)).wait();
    const { tx } = await publish(env, gameId, funder);
    const reveal = await tx.wait();
    console.log(`      closeRound: ${close!.gasUsed} gas, final publishResults: ${reveal!.gasUsed} gas`);
    expect(close!.gasUsed).to.be.lt(GAS_BUDGET);
    expect(reveal!.gasUsed).to.be.lt(GAS_BUDGET);

    // Everyone tied: the whole pool is split between everyone, paid 5 winners per transaction.
    let rounds = 0;
    while (!(await env.game.getGame(gameId)).settled) {
      const receipt = await (await env.game.connect(funder).processPayouts(gameId)).wait();
      expect(receipt!.gasUsed).to.be.lt(GAS_BUDGET);
      rounds++;
    }
    console.log(`      settled after ${rounds} follow-up payout transaction(s)`);
    expect((await env.game.getGame(gameId)).phase).to.eq(Phase.Finished);
    expect(await balanceOf(env, players[0])).to.eq(10_000_000n);
    expect(await balanceOf(env, players[max - 1])).to.eq(10_000_000n);
  });
});
