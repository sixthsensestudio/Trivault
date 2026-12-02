// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

/// @notice The slice of the game contract the vault relies on.
interface ITrivaultFunding {
    /// @return host the game's host while the game can still be funded, otherwise the zero address.
    function fundableHost(uint256 gameId) external view returns (address host);
}

/// @notice The slice of the vault the game contract relies on.
interface ITrivaultVault {
    function isFunded(uint256 gameId) external view returns (bool);

    function payShare(uint256 gameId, address to, uint64 numerator, uint64 denominator) external returns (bytes32);

    function refundRemainder(uint256 gameId, address to) external;
}
