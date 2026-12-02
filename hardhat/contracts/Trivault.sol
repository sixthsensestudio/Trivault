// SPDX-License-Identifier: BSD-3-Clause-Clear
pragma solidity ^0.8.27;

import {FHE, ebool, euint8, euint16, euint64, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984} from "@openzeppelin/confidential-contracts/interfaces/IERC7984.sol";
import {ITrivaultFunding, ITrivaultVault} from "./interfaces/ITrivault.sol";
import {TrivaultVault} from "./TrivaultVault.sol";

/// @title Trivault
/// @notice Live trivia where the answer key, every player's answers and every score stay encrypted on-chain.
///
/// What is encrypted, and who can read it:
///  - the answer key        -> nobody, until a round closes (then only that question's answer is revealed)
///  - each player's answer  -> nobody, ever
///  - each player's score   -> that player, at any time; everyone only when the host's leaderboard mode says so
///  - each player's shuffle -> that player only (it decides the order the options are shown in)
///  - the prize pool        -> the host (and everyone, if the host discloses it); winners decrypt their own prize
///
/// What is random, and why it cannot be gamed:
///  - the next question is drawn with `FHE.randEuint16`, then publicly decrypted with a KMS proof that this
///    contract verifies, so neither the host nor the players can choose or predict it;
///  - question texts are only committed to (hashed) up front and published once drawn, so the bank cannot
///    be studied in advance;
///  - each player gets a private `FHE.randEuint64` seed that lays the options out differently for them every
///    round, so "it's the second one" means nothing to anyone else. Players submit the *position* they
///    tapped, and the contract undoes the shuffle homomorphically before scoring.
contract Trivault is ZamaEthereumConfig, ITrivaultFunding {
    // ------------------------------------------------------------------ types

    enum Phase {
        None,
        Lobby, // players join, host may lock a prize
        Ready, // next question is drawn, waiting for the host to open the round
        Open, // players answer
        Reveal, // waiting for the KMS-signed results of the round (or of the whole game)
        Finished,
        Cancelled
    }

    /// @notice When scores become public.
    enum Leaderboard {
        EveryRound, // standings are decrypted and shown between rounds
        FinalOnly // standings stay sealed until the final podium
    }

    /// @notice How equal scores are settled.
    enum TieBreak {
        SplitPrize, // tied players share the places they occupy
        FastestAnswers // lower total answer time ranks higher (then earlier join)
    }

    struct GameConfig {
        string name;
        uint8 rounds;
        uint32 roundDuration; // seconds
        Leaderboard leaderboard;
        TieBreak tieBreak;
        uint16[] prizeBps; // share of the pool per place, in basis points, summing to 10_000
    }

    struct Player {
        bool joined;
        uint8 answeredRound; // last round this player answered
        uint32 totalTime; // seconds spent answering, summed over rounds (public, used for tie-breaks)
        string nickname;
        euint64 seed; // private shuffle seed
        euint16 score;
    }

    struct Winner {
        address player;
        uint8 place; // 1-based
        uint64 numerator; // share of the pool = numerator / denominator
        uint64 denominator;
        bytes32 prize; // ciphertext handle of the amount paid, once paid
    }

    struct Game {
        address host;
        uint32 pin;
        Phase phase;
        Leaderboard leaderboard;
        TieBreak tieBreak;
        uint8 rounds;
        uint8 round; // rounds opened so far
        uint8 question; // bank index of the current / last question
        uint8 answer; // revealed answer of the last closed round
        uint8 answers; // answers received in the current round
        bool answerPending;
        bool scoresPending;
        bool finalPending;
        bool answerRevealed;
        bool settled;
        uint32 roundDuration;
        uint64 openedAt;
        uint64 deadline;
        uint64 lastActivity;
        uint8 scoresRound; // round the public standings refer to (0 = never revealed)
        uint16 payoutCursor;
        string name;
        bytes content; // abi.encode(string question, string[4] options) of the current / last question
        euint16 draw; // encrypted random draw for the next question
        uint16[] prizeBps;
        bytes32[] commits; // keccak256(salt, content) per bank question
        euint8[] key; // encrypted correct option per bank question
        uint8[] unused; // bank indices not asked yet
        address[] players;
        uint16[] scores; // public standings, aligned with `players`
        Winner[] winners;
    }

    struct GameView {
        address host;
        uint32 pin;
        Phase phase;
        Leaderboard leaderboard;
        TieBreak tieBreak;
        uint8 rounds;
        uint8 round;
        uint8 question;
        uint8 answer;
        uint8 answers;
        bool answerRevealed;
        bool finalPending;
        bool settled;
        uint32 roundDuration;
        uint64 openedAt;
        uint64 deadline;
        uint64 lastActivity;
        uint8 scoresRound;
        uint16 bankSize;
        string name;
        bytes content;
        uint16[] prizeBps;
        bytes32 draw;
    }

    struct PlayerView {
        address account;
        string nickname;
        bool answered; // answered the current round
        uint32 totalTime;
        uint16 score; // public score, meaningful only if `scoresRound > 0`
    }

    // -------------------------------------------------------------- constants

    uint256 public constant MAX_PLAYERS = 40;
    uint256 public constant MAX_BANK = 40;
    uint256 public constant MAX_ROUNDS = 20;
    uint256 public constant MAX_PLACES = 5;
    uint256 public constant OPTIONS = 4;
    uint16 public constant POINTS = 100;
    uint256 public constant MAX_PAYOUTS_PER_TX = 5;
    /// @notice Gas that must be available before each vault call. A payout uses about half of this on Sepolia.
    uint256 public constant PAYOUT_GAS = 1_000_000;
    /// @notice After this long without progress anyone may end a game the host walked away from.
    uint256 public constant STALL_TIMEOUT = 15 minutes;

    // ---------------------------------------------------------------- storage

    /// @notice Escrow holding every prize pool.
    ITrivaultVault public immutable vault;

    uint256 public gameCount;
    mapping(uint32 pin => uint256 gameId) public gameOfPin;
    mapping(uint256 gameId => Game) private _games;
    mapping(uint256 gameId => mapping(address => Player)) private _players;

    // ----------------------------------------------------------------- events

    event GameCreated(uint256 indexed gameId, uint32 indexed pin, address indexed host);
    event PlayerJoined(uint256 indexed gameId, address indexed player, string nickname);
    event QuestionDrawn(uint256 indexed gameId, uint8 nextRound, euint16 draw);
    event RoundOpened(uint256 indexed gameId, uint8 round, uint8 question, uint64 deadline, bytes content);
    event AnswerSubmitted(uint256 indexed gameId, uint8 round, address indexed player);
    event RoundClosed(uint256 indexed gameId, uint8 round, bool isFinal);
    event AnswerRevealed(uint256 indexed gameId, uint8 round, uint8 question, uint8 answer);
    event StandingsRevealed(uint256 indexed gameId, uint8 round, uint16[] scores);
    event GameFinished(uint256 indexed gameId);
    event PrizePaid(uint256 indexed gameId, address indexed player, uint8 place, bytes32 amount);
    event GameCancelled(uint256 indexed gameId);

    // ----------------------------------------------------------------- errors

    error BadConfig();
    error WrongPhase();
    error OnlyHost();
    error HostCannotPlay();
    error AlreadyJoined();
    error GameFull();
    error BadNickname();
    error NoPlayers();
    error NotAPlayer();
    error AlreadyAnswered();
    error RoundOver();
    error RoundStillOpen();
    error WrongQuestion();
    error BadResults();
    error NotStalled();
    error InsufficientGas();

    constructor(IERC7984 prizeToken) {
        vault = new TrivaultVault(prizeToken, address(this));
    }

    // ------------------------------------------------------------------ host

    /// @notice Creates a game and loads its sealed question bank.
    /// @param cfg how the game runs
    /// @param commits `keccak256(abi.encodePacked(salt, content))` for each bank question
    /// @param answers encrypted correct option (0-3) for each bank question
    /// @param inputProof proof for `answers`
    function createGame(
        GameConfig calldata cfg,
        bytes32[] calldata commits,
        externalEuint8[] calldata answers,
        bytes calldata inputProof
    ) external returns (uint256 gameId) {
        uint256 bank = commits.length;
        require(
            bank == answers.length &&
                bank <= MAX_BANK &&
                cfg.rounds > 0 &&
                cfg.rounds <= MAX_ROUNDS &&
                cfg.rounds <= bank &&
                cfg.roundDuration >= 20 &&
                cfg.roundDuration <= 600 &&
                bytes(cfg.name).length <= 64 &&
                cfg.prizeBps.length > 0 &&
                cfg.prizeBps.length <= MAX_PLACES,
            BadConfig()
        );
        uint256 totalBps;
        for (uint256 i = 0; i < cfg.prizeBps.length; i++) {
            require(cfg.prizeBps[i] > 0, BadConfig());
            totalBps += cfg.prizeBps[i];
        }
        require(totalBps == 10_000, BadConfig());

        gameId = ++gameCount;
        Game storage g = _games[gameId];
        g.host = msg.sender;
        g.pin = _newPin(gameId);
        g.phase = Phase.Lobby;
        g.leaderboard = cfg.leaderboard;
        g.tieBreak = cfg.tieBreak;
        g.rounds = cfg.rounds;
        g.roundDuration = cfg.roundDuration;
        g.name = cfg.name;
        g.prizeBps = cfg.prizeBps;
        g.lastActivity = uint64(block.timestamp);

        for (uint256 i = 0; i < bank; i++) {
            euint8 answer = FHE.fromExternal(answers[i], inputProof);
            FHE.allowThis(answer);
            g.commits.push(commits[i]);
            g.key.push(answer);
            g.unused.push(uint8(i));
        }
        emit GameCreated(gameId, g.pin, msg.sender);
    }

    /// @notice Closes the lobby and draws the first question.
    function startGame(uint256 gameId) external {
        Game storage g = _hostGame(gameId, Phase.Lobby);
        require(g.players.length > 0, NoPlayers());
        _draw(gameId, g);
        g.phase = Phase.Ready;
        _touch(g);
    }

    /// @notice Opens the next round with the question the encrypted draw picked.
    /// @param clearDraw the decrypted draw, proven by `decryptionProof`
    /// @param content the drawn question, `abi.encode(string question, string[4] options)`
    /// @param salt the salt the question was committed with
    function openRound(
        uint256 gameId,
        uint16 clearDraw,
        bytes calldata decryptionProof,
        bytes calldata content,
        bytes32 salt
    ) external {
        Game storage g = _hostGame(gameId, Phase.Ready);

        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint16.unwrap(g.draw);
        FHE.checkSignatures(handles, abi.encode(clearDraw), decryptionProof);

        // Map the draw onto the questions not asked yet (swap-and-pop keeps it repeat-free).
        uint256 slot = clearDraw % g.unused.length;
        uint8 question = g.unused[slot];
        g.unused[slot] = g.unused[g.unused.length - 1];
        g.unused.pop();
        require(keccak256(abi.encodePacked(salt, content)) == g.commits[question], WrongQuestion());

        g.round += 1;
        g.question = question;
        g.content = content;
        g.answers = 0;
        g.answerRevealed = false;
        g.openedAt = uint64(block.timestamp);
        g.deadline = uint64(block.timestamp) + g.roundDuration;
        g.phase = Phase.Open;
        _touch(g);
        emit RoundOpened(gameId, g.round, question, g.deadline, content);
    }

    /// @notice Closes the current round. The host can close early; anyone can once time is up or everyone answered.
    /// @dev Marks what the round reveals as publicly decryptable (the answer, and the standings when the
    ///      host's leaderboard mode or the end of the game calls for it) and draws the next question.
    function closeRound(uint256 gameId) external {
        Game storage g = _games[gameId];
        require(g.phase == Phase.Open, WrongPhase());
        require(
            msg.sender == g.host || block.timestamp > g.deadline || g.answers == g.players.length,
            RoundStillOpen()
        );

        bool isFinal = g.round == g.rounds;
        for (uint256 i = 0; i < g.players.length; i++) {
            Player storage p = _players[gameId][g.players[i]];
            if (p.answeredRound != g.round) p.totalTime += g.roundDuration;
        }

        FHE.makePubliclyDecryptable(g.key[g.question]);
        g.answerPending = true;
        if (isFinal || g.leaderboard == Leaderboard.EveryRound) _unsealScores(gameId, g);
        if (isFinal) g.finalPending = true;
        else _draw(gameId, g);

        g.phase = Phase.Reveal;
        _touch(g);
        emit RoundClosed(gameId, g.round, isFinal);
    }

    /// @notice Ends the game before all rounds are played, settling on the scores so far.
    ///         The host can do this between rounds; anyone can if the host has been away for `STALL_TIMEOUT`.
    function endEarly(uint256 gameId) external {
        Game storage g = _games[gameId];
        require(g.phase == Phase.Ready, WrongPhase());
        if (msg.sender != g.host) require(block.timestamp > g.lastActivity + STALL_TIMEOUT, NotStalled());
        _unsealScores(gameId, g);
        g.finalPending = true;
        g.phase = Phase.Reveal;
        _touch(g);
        emit RoundClosed(gameId, g.round, true);
    }

    /// @notice Cancels a game that has not started and returns the prize pool to the host.
    function cancelGame(uint256 gameId) external {
        Game storage g = _hostGame(gameId, Phase.Lobby);
        g.phase = Phase.Cancelled;
        g.settled = true;
        vault.refundRemainder(gameId, g.host);
        emit GameCancelled(gameId);
    }

    // --------------------------------------------------------------- players

    /// @notice Joins a game in its lobby. Draws the player's private shuffle seed.
    function joinGame(uint256 gameId, string calldata nickname) external {
        Game storage g = _games[gameId];
        require(g.phase == Phase.Lobby, WrongPhase());
        require(msg.sender != g.host, HostCannotPlay());
        require(g.players.length < MAX_PLAYERS, GameFull());
        require(bytes(nickname).length > 0 && bytes(nickname).length <= 20, BadNickname());
        Player storage p = _players[gameId][msg.sender];
        require(!p.joined, AlreadyJoined());

        p.joined = true;
        p.nickname = nickname;
        p.seed = FHE.randEuint64();
        p.score = FHE.asEuint16(0);
        FHE.allowThis(p.seed);
        FHE.allow(p.seed, msg.sender);
        FHE.allowThis(p.score);
        FHE.allow(p.score, msg.sender);

        g.players.push(msg.sender);
        g.scores.push(0);
        emit PlayerJoined(gameId, msg.sender, nickname);
    }

    /// @notice Submits an encrypted answer: the *position* (0-3) the player tapped in their own shuffled layout.
    /// @dev The contract undoes the player's private shuffle and compares against the encrypted key, then
    ///      adds the points to the encrypted score. Nothing about the answer or its correctness is revealed.
    function submitAnswer(uint256 gameId, externalEuint8 position, bytes calldata inputProof) external {
        Game storage g = _games[gameId];
        require(g.phase == Phase.Open, WrongPhase());
        require(block.timestamp <= g.deadline, RoundOver());
        Player storage p = _players[gameId][msg.sender];
        require(p.joined, NotAPlayer());
        require(p.answeredRound != g.round, AlreadyAnswered());

        euint8 option = _unshuffle(FHE.fromExternal(position, inputProof), p.seed, g.round);
        ebool correct = FHE.eq(option, g.key[g.question]);
        p.score = FHE.add(p.score, FHE.select(correct, FHE.asEuint16(POINTS), FHE.asEuint16(0)));
        FHE.allowThis(p.score);
        FHE.allow(p.score, msg.sender);

        p.answeredRound = g.round;
        p.totalTime += uint32(block.timestamp - g.openedAt);
        g.answers += 1;
        emit AnswerSubmitted(gameId, g.round, msg.sender);
    }

    // ------------------------------------------------------- results & payout

    /// @notice Publishes the KMS-signed results of a closed round. Anyone can call it: the proof is what counts.
    /// @param cleartexts one 32-byte word per handle of `pendingReveal(gameId)`, in order
    /// @dev On the final reveal this also ranks the players and pays the winners from the vault.
    function publishResults(uint256 gameId, bytes calldata cleartexts, bytes calldata decryptionProof) external {
        Game storage g = _games[gameId];
        require(g.phase == Phase.Reveal, WrongPhase());

        bytes32[] memory handles = pendingReveal(gameId);
        require(cleartexts.length == handles.length * 32, BadResults());
        FHE.checkSignatures(handles, cleartexts, decryptionProof);

        uint256 offset;
        if (g.answerPending) {
            g.answer = uint8(uint256(bytes32(cleartexts[0:32])));
            g.answerPending = false;
            g.answerRevealed = true;
            offset = 32;
            emit AnswerRevealed(gameId, g.round, g.question, g.answer);
        }
        if (g.scoresPending) {
            for (uint256 i = 0; i < g.players.length; i++) {
                g.scores[i] = uint16(uint256(bytes32(cleartexts[offset + i * 32:offset + (i + 1) * 32])));
            }
            g.scoresPending = false;
            g.scoresRound = g.round == 0 ? 1 : g.round;
            emit StandingsRevealed(gameId, g.round, g.scores);
        }

        if (g.finalPending) {
            g.finalPending = false;
            g.phase = Phase.Finished;
            _rank(gameId, g);
            emit GameFinished(gameId);
            _payOut(gameId, g);
        } else {
            g.phase = Phase.Ready;
        }
        _touch(g);
    }

    /// @notice Continues paying winners when there were more than fit in the final transaction
    ///         (only possible with large split ties). Anyone can call it.
    function processPayouts(uint256 gameId) external {
        Game storage g = _games[gameId];
        require(g.phase == Phase.Finished, WrongPhase());
        _payOut(gameId, g);
    }

    // ------------------------------------------------------------------ views

    /// @inheritdoc ITrivaultFunding
    function fundableHost(uint256 gameId) external view returns (address) {
        Game storage g = _games[gameId];
        return g.phase == Phase.Lobby ? g.host : address(0);
    }

    function getGame(uint256 gameId) external view returns (GameView memory v) {
        Game storage g = _games[gameId];
        v.host = g.host;
        v.pin = g.pin;
        v.phase = g.phase;
        v.leaderboard = g.leaderboard;
        v.tieBreak = g.tieBreak;
        v.rounds = g.rounds;
        v.round = g.round;
        v.question = g.question;
        v.answer = g.answer;
        v.answers = g.answers;
        v.answerRevealed = g.answerRevealed;
        v.finalPending = g.finalPending;
        v.settled = g.settled;
        v.roundDuration = g.roundDuration;
        v.openedAt = g.openedAt;
        v.deadline = g.deadline;
        v.lastActivity = g.lastActivity;
        v.scoresRound = g.scoresRound;
        v.bankSize = uint16(g.commits.length);
        v.name = g.name;
        v.content = g.content;
        v.prizeBps = g.prizeBps;
        v.draw = euint16.unwrap(g.draw);
    }

    function getPlayers(uint256 gameId) external view returns (PlayerView[] memory list) {
        Game storage g = _games[gameId];
        list = new PlayerView[](g.players.length);
        for (uint256 i = 0; i < list.length; i++) {
            Player storage p = _players[gameId][g.players[i]];
            list[i] = PlayerView({
                account: g.players[i],
                nickname: p.nickname,
                answered: g.phase == Phase.Open && p.answeredRound == g.round,
                totalTime: p.totalTime,
                score: g.scores[i]
            });
        }
    }

    /// @notice Bank indices not asked yet. The next question is `unused[draw % unused.length]`.
    function unusedQuestions(uint256 gameId) external view returns (uint8[] memory) {
        return _games[gameId].unused;
    }

    function getWinners(uint256 gameId) external view returns (Winner[] memory) {
        return _games[gameId].winners;
    }

    /// @notice A player's encrypted handles: only that player can decrypt them.
    function playerState(
        uint256 gameId,
        address account
    ) external view returns (bool joined, bool answered, euint64 seed, euint16 score) {
        Game storage g = _games[gameId];
        Player storage p = _players[gameId][account];
        return (p.joined, g.phase == Phase.Open && p.answeredRound == g.round, p.seed, p.score);
    }

    /// @notice The ciphertext handles `publishResults` expects cleartexts for, in order.
    function pendingReveal(uint256 gameId) public view returns (bytes32[] memory handles) {
        Game storage g = _games[gameId];
        uint256 n = (g.answerPending ? 1 : 0) + (g.scoresPending ? g.players.length : 0);
        handles = new bytes32[](n);
        uint256 k;
        if (g.answerPending) handles[k++] = euint8.unwrap(g.key[g.question]);
        if (g.scoresPending) {
            for (uint256 i = 0; i < g.players.length; i++) {
                handles[k++] = euint16.unwrap(_players[gameId][g.players[i]].score);
            }
        }
    }

    // --------------------------------------------------------------- internal

    function _hostGame(uint256 gameId, Phase phase) private view returns (Game storage g) {
        g = _games[gameId];
        require(g.phase == phase, WrongPhase());
        require(msg.sender == g.host, OnlyHost());
    }

    function _touch(Game storage g) private {
        g.lastActivity = uint64(block.timestamp);
    }

    function _newPin(uint256 gameId) private returns (uint32 pin) {
        uint256 n;
        do {
            pin = uint32((uint256(keccak256(abi.encode(block.prevrandao, msg.sender, gameId, n++))) % 900_000) + 100_000);
        } while (gameOfPin[pin] != 0);
        gameOfPin[pin] = gameId;
    }

    /// @dev Draws the next question with on-chain encrypted randomness and marks the draw for public
    ///      decryption. The draw only becomes a question once `openRound` verifies the KMS proof.
    function _draw(uint256 gameId, Game storage g) private {
        g.draw = FHE.randEuint16();
        FHE.allowThis(g.draw);
        FHE.makePubliclyDecryptable(g.draw);
        emit QuestionDrawn(gameId, g.round + 1, g.draw);
    }

    function _unsealScores(uint256 gameId, Game storage g) private {
        for (uint256 i = 0; i < g.players.length; i++) {
            FHE.makePubliclyDecryptable(_players[gameId][g.players[i]].score);
        }
        g.scoresPending = true;
    }

    /// @dev Maps the position a player tapped back to the canonical option, under encryption.
    ///      Each round consumes 3 bits of the player's seed: 2 bits of rotation and 1 bit of mirroring,
    ///      i.e. one of the 8 layouts of the dihedral group D4: option = ((position ^ (3 * flip)) + rot) % 4.
    ///      The client applies the same formula (see `layoutOf` in the app) after privately decrypting the seed.
    function _unshuffle(euint8 position, euint64 seed, uint8 round) private returns (euint8) {
        euint8 bits = FHE.asEuint8(FHE.shr(seed, 3 * (round - 1)));
        euint8 rot = FHE.and(bits, 3);
        euint8 mirror = FHE.mul(FHE.and(FHE.shr(bits, 2), 1), 3);
        return FHE.and(FHE.add(FHE.xor(FHE.and(position, 3), mirror), rot), 3);
    }

    /// @dev Ranks players on their now-public final scores and records who is owed which share.
    ///      Players with no points never win; whatever is not awarded returns to the host.
    function _rank(uint256 gameId, Game storage g) private {
        uint256 n = g.players.length;
        bool bySpeed = g.tieBreak == TieBreak.FastestAnswers;
        uint256[] memory order = new uint256[](n);
        uint32[] memory time = new uint32[](n);
        for (uint256 i = 0; i < n; i++) {
            order[i] = i;
            time[i] = bySpeed ? _players[gameId][g.players[i]].totalTime : 0;
        }
        // insertion sort: score desc, then (speed mode) time asc, then join order
        for (uint256 i = 1; i < n; i++) {
            uint256 cur = order[i];
            uint256 j = i;
            while (j > 0 && _before(g, time, cur, order[j - 1])) {
                order[j] = order[j - 1];
                j--;
            }
            order[j] = cur;
        }

        uint256 places = g.prizeBps.length;
        uint256 a;
        while (a < n && a < places) {
            uint16 score = g.scores[order[a]];
            if (score == 0) break;
            uint256 b = a + 1;
            if (!bySpeed) {
                while (b < n && g.scores[order[b]] == score) b++;
            }
            uint64 bps;
            for (uint256 k = a; k < b && k < places; k++) bps += g.prizeBps[k];
            for (uint256 k = a; k < b; k++) {
                g.winners.push(
                    Winner({
                        player: g.players[order[k]],
                        place: uint8(a + 1),
                        numerator: bps,
                        denominator: uint64(10_000 * (b - a)),
                        prize: bytes32(0)
                    })
                );
            }
            a = b;
        }
    }

    function _before(Game storage g, uint32[] memory time, uint256 x, uint256 y) private view returns (bool) {
        if (g.scores[x] != g.scores[y]) return g.scores[x] > g.scores[y];
        if (time[x] != time[y]) return time[x] < time[y];
        return false; // stable: earlier join stays ahead
    }

    /// @dev Pays up to `MAX_PAYOUTS_PER_TX` winners, then returns the remainder to the host.
    ///      A failing vault call never blocks the game: it can be retried through `processPayouts`.
    function _payOut(uint256 gameId, Game storage g) private {
        if (g.settled) return;
        if (!vault.isFunded(gameId)) {
            g.settled = true;
            return;
        }
        uint256 paid;
        while (g.payoutCursor < g.winners.length && paid < MAX_PAYOUTS_PER_TX) {
            Winner storage w = g.winners[g.payoutCursor];
            _requirePayoutGas();
            try vault.payShare(gameId, w.player, w.numerator, w.denominator) returns (bytes32 amount) {
                w.prize = amount;
                g.payoutCursor += 1;
                paid += 1;
                emit PrizePaid(gameId, w.player, w.place, amount);
            } catch {
                return;
            }
        }
        if (g.payoutCursor == g.winners.length) {
            _requirePayoutGas();
            try vault.refundRemainder(gameId, g.host) {
                g.settled = true;
            } catch {
                return;
            }
        }
    }

    /// @dev Vault calls are wrapped in try/catch so a failing token can never block a game. That also means a
    ///      call that merely ran out of gas would be swallowed, and gas estimation would then settle on an
    ///      amount that skips payouts. Requiring a full payout's worth of gas before each call rules that out:
    ///      an under-funded transaction reverts instead.
    function _requirePayoutGas() private view {
        require(gasleft() > PAYOUT_GAS, InsufficientGas());
    }
}
