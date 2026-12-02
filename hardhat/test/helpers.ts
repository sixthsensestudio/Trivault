import { HardhatEthersSigner } from "@nomicfoundation/hardhat-ethers/signers";
import { FhevmType } from "@fhevm/hardhat-plugin";
import { ethers, fhevm } from "hardhat";
import { MockConfidentialUSDT, MockUSDT, Trivault, TrivaultVault } from "../types";

export const Phase = { None: 0n, Lobby: 1n, Ready: 2n, Open: 3n, Reveal: 4n, Finished: 5n, Cancelled: 6n };
export const Leaderboard = { EveryRound: 0, FinalOnly: 1 };
export const TieBreak = { SplitPrize: 0, FastestAnswers: 1 };
export const POINTS = 100n;

export type Question = { text: string; options: [string, string, string, string]; answer: number; salt: string };

const coder = ethers.AbiCoder.defaultAbiCoder();

export function makeBank(size: number): Question[] {
  return Array.from({ length: size }, (_, i) => ({
    text: `Question ${i}?`,
    options: [`A${i}`, `B${i}`, `C${i}`, `D${i}`] as [string, string, string, string],
    answer: (i * 7 + 1) % 4,
    salt: ethers.keccak256(ethers.toUtf8Bytes(`salt-${i}`)),
  }));
}

export const contentOf = (q: Question) => coder.encode(["string", "string[4]"], [q.text, q.options]);
export const commitOf = (q: Question) => ethers.solidityPackedKeccak256(["bytes32", "bytes"], [q.salt, contentOf(q)]);

/** Mirrors Trivault._unshuffle: layout[position] is the canonical option shown at that position. */
export function layoutOf(seed: bigint, round: number): number[] {
  const bits = Number((seed >> BigInt(3 * (round - 1))) & 7n);
  const rot = bits & 3;
  const mirror = bits >> 2 ? 3 : 0;
  return [0, 1, 2, 3].map((position) => ((position ^ mirror) + rot) & 3);
}

export type Env = {
  game: Trivault;
  vault: TrivaultVault;
  usdt: MockUSDT;
  cusdt: MockConfidentialUSDT;
  gameAddress: string;
  vaultAddress: string;
  cusdtAddress: string;
};

export async function deployEnv(): Promise<Env> {
  const usdt = (await (await ethers.getContractFactory("MockUSDT")).deploy()) as unknown as MockUSDT;
  const cusdt = (await (
    await ethers.getContractFactory("MockConfidentialUSDT")
  ).deploy(await usdt.getAddress())) as unknown as MockConfidentialUSDT;
  const cusdtAddress = await cusdt.getAddress();
  const game = (await (await ethers.getContractFactory("Trivault")).deploy(cusdtAddress)) as unknown as Trivault;
  const vaultAddress = await game.vault();
  const vault = (await ethers.getContractAt("TrivaultVault", vaultAddress)) as unknown as TrivaultVault;
  return { game, vault, usdt, cusdt, gameAddress: await game.getAddress(), vaultAddress, cusdtAddress };
}

export type CreateOptions = {
  rounds?: number;
  bank?: Question[];
  leaderboard?: number;
  tieBreak?: number;
  prizeBps?: number[];
  roundDuration?: number;
};

export async function createGame(env: Env, host: HardhatEthersSigner, o: CreateOptions = {}) {
  const bank = o.bank ?? makeBank(6);
  const input = fhevm.createEncryptedInput(env.gameAddress, host.address);
  bank.forEach((q) => input.add8(q.answer));
  const enc = await input.encrypt();
  await (
    await env.game.connect(host).createGame(
      {
        name: "Friday quiz",
        rounds: o.rounds ?? 3,
        roundDuration: o.roundDuration ?? 60,
        leaderboard: o.leaderboard ?? Leaderboard.EveryRound,
        tieBreak: o.tieBreak ?? TieBreak.SplitPrize,
        prizeBps: o.prizeBps ?? [6000, 3000, 1000],
      },
      bank.map(commitOf),
      enc.handles,
      enc.inputProof,
    )
  ).wait();
  const gameId = await env.game.gameCount();
  return { gameId, bank };
}

/** Mints test USDT, wraps it into the confidential token and locks it in the vault for `gameId`. */
export async function fund(env: Env, host: HardhatEthersSigner, gameId: bigint, amount: bigint) {
  await (await env.usdt.mint(host.address, amount)).wait();
  await (await env.usdt.connect(host).approve(env.cusdtAddress, amount)).wait();
  await (await env.cusdt.connect(host).wrap(host.address, amount)).wait();
  const enc = await fhevm.createEncryptedInput(env.cusdtAddress, host.address).add64(amount).encrypt();
  return env.cusdt
    .connect(host)
    ["confidentialTransferAndCall(address,bytes32,bytes,bytes)"](
      env.vaultAddress,
      enc.handles[0],
      enc.inputProof,
      coder.encode(["uint256"], [gameId]),
    );
}

/** Host side of opening a round: decrypt the draw, prove it, publish the drawn question. */
export async function openRound(env: Env, host: HardhatEthersSigner, gameId: bigint, bank: Question[], asked: number[]) {
  const view = await env.game.getGame(gameId);
  const res = await fhevm.publicDecrypt([view.draw]);
  const clearDraw = BigInt(res.clearValues[view.draw as `0x${string}`] as bigint);
  // Replay the contract's swap-and-pop to know which question the draw lands on.
  const question = replayUnused(bank.length, asked)[Number(clearDraw % BigInt(bank.length - asked.length))];
  const q = bank[question];
  await (await env.game.connect(host).openRound(gameId, clearDraw, res.decryptionProof, contentOf(q), q.salt)).wait();
  asked.push(question);
  return question;
}

function replayUnused(size: number, asked: number[]) {
  const unused = Array.from({ length: size }, (_, i) => i);
  for (const q of asked) {
    const at = unused.indexOf(q);
    unused[at] = unused[unused.length - 1];
    unused.pop();
  }
  return unused;
}

export async function seedOf(env: Env, gameId: bigint, player: HardhatEthersSigner) {
  const state = await env.game.playerState(gameId, player.address);
  return fhevm.userDecryptEuint(FhevmType.euint64, state.seed, env.gameAddress, player);
}

export async function scoreOf(env: Env, gameId: bigint, player: HardhatEthersSigner) {
  const state = await env.game.playerState(gameId, player.address);
  return fhevm.userDecryptEuint(FhevmType.euint16, state.score, env.gameAddress, player);
}

/** Player side of answering: tap the position that shows the right (or a wrong) option in *their* layout. */
export async function answer(
  env: Env,
  gameId: bigint,
  player: HardhatEthersSigner,
  correctOption: number,
  right: boolean,
) {
  const round = Number((await env.game.getGame(gameId)).round);
  const layout = layoutOf(await seedOf(env, gameId, player), round);
  const option = right ? correctOption : (correctOption + 1) % 4;
  const position = layout.indexOf(option);
  const enc = await fhevm.createEncryptedInput(env.gameAddress, player.address).add8(position).encrypt();
  return env.game.connect(player).submitAnswer(gameId, enc.handles[0], enc.inputProof);
}

/** Anyone's side of a reveal: fetch the KMS-signed cleartexts and post them. */
export async function publish(env: Env, gameId: bigint, caller: HardhatEthersSigner) {
  const handles = [...(await env.game.pendingReveal(gameId))];
  const res = await fhevm.publicDecrypt(handles);
  const tx = await env.game.connect(caller).publishResults(gameId, res.abiEncodedClearValues, res.decryptionProof);
  await tx.wait();
  return { handles, res, tx };
}

export async function balanceOf(env: Env, who: HardhatEthersSigner) {
  const handle = await env.cusdt.confidentialBalanceOf(who.address);
  if (handle === ethers.ZeroHash) return 0n;
  return fhevm.userDecryptEuint(FhevmType.euint64, handle, env.cusdtAddress, who);
}
