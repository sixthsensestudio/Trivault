// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {IERC7984Receiver} from "@openzeppelin/confidential-contracts/interfaces/IERC7984Receiver.sol";
import {ITrivaultFunding, ITrivaultVault} from "./interfaces/ITrivault.sol";

/// @title TrivaultVault
/// @notice Escrow for Trivault prize pools, held as an ERC-7984 confidential token.
/// @dev A host locks a pool with `token.confidentialTransferAndCall(vault, amount, proof, abi.encode(gameId))`.
///      The amount stays encrypted end to end: the vault only ever handles ciphertexts, and computes
///      each winner's share homomorphically. Only the game contract can release funds.
contract TrivaultVault is ZamaEthereumConfig, IERC7984Receiver, ITrivaultVault {
    /// @notice The ERC-7984 token prizes are paid in.
    IERC7984 public immutable token;
    /// @notice The Trivault game contract, the only caller allowed to release funds.
    address public immutable game;

    mapping(uint256 gameId => euint64) private _pool;
    mapping(uint256 gameId => euint64) private _remaining;
    mapping(uint256 gameId => bool) private _disclosed;

    event PoolFunded(uint256 indexed gameId, address indexed host, euint64 amount);
    event PoolDisclosed(uint256 indexed gameId, euint64 pool);
    event SharePaid(uint256 indexed gameId, address indexed to, euint64 amount);
    event RemainderRefunded(uint256 indexed gameId, address indexed to, euint64 amount);

    error OnlyToken();
    error OnlyGame();
    error OnlyHost();
    error NotFundable();
    error NotFunded();

    modifier onlyGame() {
        require(msg.sender == game, OnlyGame());
        _;
    }

    constructor(IERC7984 token_, address game_) {
        token = token_;
        game = game_;
    }

    /// @notice ERC-7984 receive hook: locks `amount` as (part of) the prize pool of the game in `data`.
    /// @dev Only the host can fund, and only while the game is still in its lobby. Reverting here
    ///      reverts the whole transfer, so a rejected deposit never leaves the sender's balance.
    function onConfidentialTransferReceived(
        address,
        address from,
        euint64 amount,
        bytes calldata data
    ) external returns (ebool) {
        require(msg.sender == address(token), OnlyToken());
        uint256 gameId = abi.decode(data, (uint256));
        address host = ITrivaultFunding(game).fundableHost(gameId);
        require(host != address(0), NotFundable());
        require(from == host, OnlyHost());

        euint64 pool = FHE.isInitialized(_pool[gameId]) ? FHE.add(_pool[gameId], amount) : amount;
        _pool[gameId] = pool;
        _remaining[gameId] = pool;
        FHE.allowThis(pool);
        FHE.allow(pool, host);
        if (_disclosed[gameId]) FHE.makePubliclyDecryptable(pool);
        emit PoolFunded(gameId, host, amount);

        ebool ok = FHE.asEbool(true);
        FHE.allowTransient(ok, msg.sender);
        return ok;
    }

    /// @notice Lets the host make the size of the prize pool public, so players know what they play for.
    ///         Optional: by default only the host can decrypt it.
    function disclosePool(uint256 gameId) external {
        require(isFunded(gameId), NotFunded());
        require(msg.sender == ITrivaultFunding(game).fundableHost(gameId), OnlyHost());
        _disclosed[gameId] = true;
        FHE.makePubliclyDecryptable(_pool[gameId]);
        emit PoolDisclosed(gameId, _pool[gameId]);
    }

    /// @notice Pays `pool * numerator / denominator` to `to`. The amount is never decrypted on-chain;
    ///         the recipient is granted access to decrypt it.
    /// @return handle the ciphertext handle of the amount paid.
    function payShare(
        uint256 gameId,
        address to,
        uint64 numerator,
        uint64 denominator
    ) external onlyGame returns (bytes32 handle) {
        require(isFunded(gameId), NotFunded());
        euint64 share = FHE.div(FHE.mul(_pool[gameId], numerator), denominator);
        FHE.allowTransient(share, address(token));
        euint64 paid = token.confidentialTransfer(to, share);

        euint64 remaining = FHE.sub(_remaining[gameId], paid);
        _remaining[gameId] = remaining;
        FHE.allowThis(remaining);
        FHE.allowThis(paid);
        FHE.allow(paid, to);
        emit SharePaid(gameId, to, paid);
        return euint64.unwrap(paid);
    }

    /// @notice Sends whatever is left of a pool (unclaimed places, rounding dust, or a cancelled game) to `to`.
    function refundRemainder(uint256 gameId, address to) external onlyGame {
        if (!isFunded(gameId)) return;
        euint64 remaining = _remaining[gameId];
        FHE.allowTransient(remaining, address(token));
        euint64 paid = token.confidentialTransfer(to, remaining);

        euint64 left = FHE.sub(remaining, paid);
        _remaining[gameId] = left;
        FHE.allowThis(left);
        FHE.allowThis(paid);
        FHE.allow(paid, to);
        emit RemainderRefunded(gameId, to, paid);
    }

    /// @notice Whether a prize pool has been locked for `gameId`.
    function isFunded(uint256 gameId) public view returns (bool) {
        return FHE.isInitialized(_pool[gameId]);
    }

    /// @notice Whether the host made the pool size public.
    function isDisclosed(uint256 gameId) external view returns (bool) {
        return _disclosed[gameId];
    }

    /// @notice Encrypted size of the pool locked for `gameId` (decryptable by the host, or by anyone once disclosed).
    function poolOf(uint256 gameId) external view returns (euint64) {
        return _pool[gameId];
    }

    /// @notice Encrypted amount still held for `gameId`.
    function remainingOf(uint256 gameId) external view returns (euint64) {
        return _remaining[gameId];
    }
}
