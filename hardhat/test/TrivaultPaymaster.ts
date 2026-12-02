import { expect } from "chai";
import { ethers } from "hardhat";

const ACCOUNT = new ethers.Interface([
  "function execute(address target, uint256 value, bytes data)",
  "function executeBatch((address target, uint256 value, bytes data)[] calls)",
]);

describe("TrivaultPaymaster", function () {
  async function deploy() {
    const [owner, entryPoint, game, token, other] = await ethers.getSigners();
    const paymaster = await (
      await ethers.getContractFactory("TrivaultPaymaster")
    ).deploy(entryPoint.address, owner.address, [game.address, token.address]);
    const op = (callData: string) => ({
      sender: other.address,
      nonce: 0,
      initCode: "0x",
      callData,
      accountGasLimits: ethers.ZeroHash,
      preVerificationGas: 0,
      gasFees: ethers.ZeroHash,
      paymasterAndData: "0x",
      signature: "0x",
    });
    return { paymaster, owner, entryPoint, game, token, other, op };
  }

  it("sponsors single and batched calls to allow-listed contracts", async function () {
    const { paymaster, entryPoint, game, token, op } = await deploy();
    const single = ACCOUNT.encodeFunctionData("execute", [game.address, 0, "0x1234"]);
    const batch = ACCOUNT.encodeFunctionData("executeBatch", [
      [
        { target: token.address, value: 0, data: "0x" },
        { target: game.address, value: 0, data: "0xabcd" },
      ],
    ]);
    for (const callData of [single, batch]) {
      const [context, validationData] = await paymaster
        .connect(entryPoint)
        .validatePaymasterUserOp(op(callData), ethers.ZeroHash, 1n);
      expect(context).to.eq("0x");
      expect(validationData).to.eq(0n);
    }
  });

  it("refuses other targets, value transfers, unknown selectors and expensive operations", async function () {
    const { paymaster, entryPoint, game, other, op } = await deploy();
    const pm = paymaster.connect(entryPoint);
    const call = (target: string, value: bigint) => ACCOUNT.encodeFunctionData("execute", [target, value, "0x"]);
    await expect(pm.validatePaymasterUserOp(op(call(other.address, 0n)), ethers.ZeroHash, 1n)).to.be.revertedWithCustomError(
      paymaster,
      "TargetNotSponsored",
    );
    await expect(pm.validatePaymasterUserOp(op(call(game.address, 1n)), ethers.ZeroHash, 1n)).to.be.revertedWithCustomError(
      paymaster,
      "ValueNotSponsored",
    );
    const mixed = ACCOUNT.encodeFunctionData("executeBatch", [
      [
        { target: game.address, value: 0, data: "0x" },
        { target: other.address, value: 0, data: "0x" },
      ],
    ]);
    await expect(pm.validatePaymasterUserOp(op(mixed), ethers.ZeroHash, 1n)).to.be.revertedWithCustomError(
      paymaster,
      "TargetNotSponsored",
    );
    await expect(pm.validatePaymasterUserOp(op("0xdeadbeef"), ethers.ZeroHash, 1n)).to.be.revertedWithCustomError(
      paymaster,
      "UnsupportedCall",
    );
    await expect(
      pm.validatePaymasterUserOp(op(call(game.address, 0n)), ethers.ZeroHash, ethers.parseEther("1")),
    ).to.be.revertedWithCustomError(paymaster, "CostTooHigh");
  });

  it("only answers the EntryPoint, and only the owner changes the policy", async function () {
    const { paymaster, game, other, op } = await deploy();
    const callData = ACCOUNT.encodeFunctionData("execute", [game.address, 0, "0x"]);
    await expect(paymaster.validatePaymasterUserOp(op(callData), ethers.ZeroHash, 1n)).to.be.revertedWithCustomError(
      paymaster,
      "OnlyEntryPoint",
    );
    await expect(paymaster.connect(other).setSponsored(other.address, true)).to.be.revertedWithCustomError(
      paymaster,
      "OwnableUnauthorizedAccount",
    );
    await (await paymaster.setSponsored(other.address, true)).wait();
    expect(await paymaster.sponsored(other.address)).to.eq(true);
  });
});
