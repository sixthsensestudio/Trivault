// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @dev ERC-4337 packed user operation (EntryPoint v0.7 / v0.8 layout).
struct PackedUserOperation {
    address sender;
    uint256 nonce;
    bytes initCode;
    bytes callData;
    bytes32 accountGasLimits;
    uint256 preVerificationGas;
    bytes32 gasFees;
    bytes paymasterAndData;
    bytes signature;
}

interface IEntryPointFunds {
    function depositTo(address account) external payable;

    function withdrawTo(address payable withdrawAddress, uint256 withdrawAmount) external;

    function balanceOf(address account) external view returns (uint256);

    function addStake(uint32 unstakeDelaySec) external payable;

    function unlockStake() external;

    function withdrawStake(address payable withdrawAddress) external;
}

/// @title TrivaultPaymaster
/// @notice ERC-4337 paymaster that sponsors every Trivault transaction, so hosts and players never need ETH.
/// @dev Sponsorship policy, enforced on-chain: the user operation must be an `execute` / `executeBatch`
///      call of an EIP-7702 `Simple7702Account`, every call must target an allow-listed contract with zero
///      value, and the operation's maximum cost must stay under `maxCostPerOp`.
contract TrivaultPaymaster is Ownable {
    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    bytes4 private constant EXECUTE = 0xb61d27f6; // execute(address,uint256,bytes)
    bytes4 private constant EXECUTE_BATCH = 0x34fcd5be; // executeBatch((address,uint256,bytes)[])

    address public immutable entryPoint;
    uint256 public maxCostPerOp;
    mapping(address target => bool) public sponsored;

    event TargetSponsored(address indexed target, bool allowed);
    event MaxCostPerOpSet(uint256 maxCost);

    error OnlyEntryPoint();
    error CostTooHigh(uint256 maxCost);
    error UnsupportedCall();
    error TargetNotSponsored(address target);
    error ValueNotSponsored();

    constructor(address entryPoint_, address owner_, address[] memory targets) Ownable(owner_) {
        entryPoint = entryPoint_;
        maxCostPerOp = 0.05 ether;
        for (uint256 i = 0; i < targets.length; i++) {
            sponsored[targets[i]] = true;
            emit TargetSponsored(targets[i], true);
        }
    }

    receive() external payable {
        IEntryPointFunds(entryPoint).depositTo{value: msg.value}(address(this));
    }

    /// @notice ERC-4337 validation hook. Returns an empty context, so `postOp` is never invoked.
    function validatePaymasterUserOp(
        PackedUserOperation calldata userOp,
        bytes32,
        uint256 maxCost
    ) external view returns (bytes memory context, uint256 validationData) {
        require(msg.sender == entryPoint, OnlyEntryPoint());
        require(maxCost <= maxCostPerOp, CostTooHigh(maxCost));
        checkSponsored(userOp.callData);
        return ("", 0);
    }

    /// @notice ERC-4337 post-operation hook; unused because validation returns no context.
    function postOp(uint8, bytes calldata, uint256, uint256) external view {
        require(msg.sender == entryPoint, OnlyEntryPoint());
    }

    /// @notice Reverts unless `callData` only touches sponsored contracts.
    function checkSponsored(bytes calldata callData) public view {
        require(callData.length >= 4, UnsupportedCall());
        bytes4 selector = bytes4(callData[:4]);
        if (selector == EXECUTE) {
            (address target, uint256 value, ) = abi.decode(callData[4:], (address, uint256, bytes));
            _check(target, value);
        } else if (selector == EXECUTE_BATCH) {
            Call[] memory calls = abi.decode(callData[4:], (Call[]));
            require(calls.length > 0, UnsupportedCall());
            for (uint256 i = 0; i < calls.length; i++) {
                _check(calls[i].target, calls[i].value);
            }
        } else {
            revert UnsupportedCall();
        }
    }

    function _check(address target, uint256 value) private view {
        require(sponsored[target], TargetNotSponsored(target));
        require(value == 0, ValueNotSponsored());
    }

    // ---- owner controls ----

    function setSponsored(address target, bool allowed) external onlyOwner {
        sponsored[target] = allowed;
        emit TargetSponsored(target, allowed);
    }

    function setMaxCostPerOp(uint256 maxCost) external onlyOwner {
        maxCostPerOp = maxCost;
        emit MaxCostPerOpSet(maxCost);
    }

    function deposit() external payable {
        IEntryPointFunds(entryPoint).depositTo{value: msg.value}(address(this));
    }

    function balance() external view returns (uint256) {
        return IEntryPointFunds(entryPoint).balanceOf(address(this));
    }

    function withdrawTo(address payable to, uint256 amount) external onlyOwner {
        IEntryPointFunds(entryPoint).withdrawTo(to, amount);
    }

    function addStake(uint32 unstakeDelaySec) external payable onlyOwner {
        IEntryPointFunds(entryPoint).addStake{value: msg.value}(unstakeDelaySec);
    }

    function unlockStake() external onlyOwner {
        IEntryPointFunds(entryPoint).unlockStake();
    }

    function withdrawStake(address payable to) external onlyOwner {
        IEntryPointFunds(entryPoint).withdrawStake(to);
    }
}
