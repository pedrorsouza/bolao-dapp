// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Pool - um bolão individual criado pela PoolFactory
/// @notice Cada bolão guarda seu próprio saldo, palpites e regras, isolados dos demais.
/// @dev Palpite = placar exato (golsA x golsB). Regra de premiação:
///      1) quem acertar o placar exato divide o prêmio;
///      2) se ninguém acertar o placar, quem acertou o resultado (vitória A, empate, vitória B) divide;
///      3) se ninguém acertar nem o resultado, todos recebem a entrada de volta.
contract Pool {
    // ------------------------------------------------------------------
    // Tipos e estado
    // ------------------------------------------------------------------

    enum Status {
        Open, // aceitando palpites
        Closed, // prazo encerrado, aguardando resultado
        Finished, // resultado registrado e prêmio distribuído
        Refunded // organizador não informou o resultado a tempo; participantes sacam a entrada
    }

    struct Bet {
        address player;
        uint8 goalsA;
        uint8 goalsB;
    }

    /// @notice Tempo que o organizador tem, após o prazo, para informar o resultado.
    ///         Passado esse tempo, qualquer participante pode pedir reembolso.
    uint256 public constant RESULT_TIMEOUT = 7 days;

    address public immutable factory;
    address public immutable organizer;
    string public description; // ex.: "Final da Copa 2026"
    string public teamA;
    string public teamB;
    uint256 public immutable entryFee; // em wei
    uint256 public immutable deadline; // timestamp limite para palpites

    Status public status;
    Bet[] private bets;
    mapping(address => bool) public hasBet;

    uint8 public resultA;
    uint8 public resultB;
    address[] private winners;
    uint256 public prizePerWinner;

    /// @notice Valores que não puderam ser enviados automaticamente (ex.: carteira-contrato que rejeita ETH).
    mapping(address => uint256) public pendingWithdrawals;
    mapping(address => bool) public refunded;

    // ------------------------------------------------------------------
    // Eventos
    // ------------------------------------------------------------------

    event BetPlaced(address indexed player, uint8 goalsA, uint8 goalsB, uint256 totalPrize, uint256 participants);
    event BettingClosed(uint256 closedAt, uint256 participants, uint256 totalPrize);
    event ResultSet(uint8 goalsA, uint8 goalsB, uint256 winnersCount, uint256 prizePerWinner);
    event PrizePaid(address indexed winner, uint256 amount);
    event Refunded(address indexed player, uint256 amount);

    // ------------------------------------------------------------------
    // Modifiers (verificações iniciais das funções)
    // ------------------------------------------------------------------

    modifier onlyFactory() {
        require(msg.sender == factory, "Pool: apenas a factory");
        _;
    }

    modifier beforeDeadline() {
        require(block.timestamp < deadline, "Pool: prazo de palpites encerrado");
        _;
    }

    modifier afterDeadline() {
        require(block.timestamp >= deadline, "Pool: prazo ainda aberto");
        _;
    }

    modifier inStatus(Status expected) {
        require(status == expected, "Pool: status invalido para esta acao");
        _;
    }

    modifier exactFee() {
        require(msg.value == entryFee, "Pool: valor de entrada incorreto");
        _;
    }

    modifier oneBetPerAddress() {
        require(!hasBet[msg.sender], "Pool: voce ja palpitou neste bolao");
        _;
    }

    // ------------------------------------------------------------------
    // Construtor
    // ------------------------------------------------------------------

    constructor(
        address _organizer,
        string memory _description,
        string memory _teamA,
        string memory _teamB,
        uint256 _entryFee,
        uint256 _deadline
    ) {
        require(_organizer != address(0), "Pool: organizador invalido");
        require(_entryFee > 0, "Pool: entrada deve ser > 0");
        require(_deadline > block.timestamp, "Pool: prazo deve ser no futuro");
        require(bytes(_teamA).length > 0 && bytes(_teamB).length > 0, "Pool: times obrigatorios");

        factory = msg.sender; // quem fez o deploy é a PoolFactory
        organizer = _organizer;
        description = _description;
        teamA = _teamA;
        teamB = _teamB;
        entryFee = _entryFee;
        deadline = _deadline;
        status = Status.Open;
    }

    // ------------------------------------------------------------------
    // Participantes
    // ------------------------------------------------------------------

    /// @notice Paga a entrada e registra o palpite on-chain.
    function placeBet(uint8 goalsA, uint8 goalsB)
        external
        payable
        inStatus(Status.Open)
        beforeDeadline
        exactFee
        oneBetPerAddress
    {
        hasBet[msg.sender] = true;
        bets.push(Bet({player: msg.sender, goalsA: goalsA, goalsB: goalsB}));
        emit BetPlaced(msg.sender, goalsA, goalsB, address(this).balance, bets.length);
    }

    /// @notice Encerra formalmente o período de palpites (qualquer um pode chamar após o prazo).
    /// @dev Necessário porque a blockchain não executa nada sozinha: o evento BettingClosed
    ///      só é emitido quando alguém envia uma transação depois do prazo.
    function closeBetting() external inStatus(Status.Open) afterDeadline {
        _close();
    }

    // ------------------------------------------------------------------
    // Resultado (somente via factory)
    // ------------------------------------------------------------------

    /// @notice Registra o placar oficial, apura os vencedores e paga o prêmio.
    /// @dev Só a factory pode chamar; a factory, por sua vez, só repassa chamadas do organizador.
    function setResult(uint8 goalsA, uint8 goalsB) external onlyFactory afterDeadline {
        if (status == Status.Open) {
            _close();
        }
        require(status == Status.Closed, "Pool: resultado ja definido");

        resultA = goalsA;
        resultB = goalsB;
        status = Status.Finished; // efeitos antes das interações (checks-effects-interactions)

        // 1) placar exato
        for (uint256 i = 0; i < bets.length; i++) {
            if (bets[i].goalsA == goalsA && bets[i].goalsB == goalsB) {
                winners.push(bets[i].player);
            }
        }

        // 2) se ninguém acertou o placar, vale quem acertou o resultado (V/E/D)
        if (winners.length == 0) {
            int8 outcome = _outcome(goalsA, goalsB);
            for (uint256 i = 0; i < bets.length; i++) {
                if (_outcome(bets[i].goalsA, bets[i].goalsB) == outcome) {
                    winners.push(bets[i].player);
                }
            }
        }

        // 3) se ninguém acertou nada, devolve a entrada para todos
        if (winners.length == 0) {
            for (uint256 i = 0; i < bets.length; i++) {
                winners.push(bets[i].player);
            }
        }

        uint256 total = address(this).balance;
        uint256 count = winners.length;
        prizePerWinner = count > 0 ? total / count : 0;

        emit ResultSet(goalsA, goalsB, count, prizePerWinner);

        for (uint256 i = 0; i < count; i++) {
            // o último recebe a "sobra" da divisão inteira, para não ficar wei preso no contrato
            uint256 amount = (i == count - 1) ? total - prizePerWinner * (count - 1) : prizePerWinner;
            _pay(winners[i], amount);
        }
    }

    // ------------------------------------------------------------------
    // Saídas de segurança
    // ------------------------------------------------------------------

    /// @notice Se o organizador não informar o resultado em até RESULT_TIMEOUT após o prazo,
    ///         cada participante pode recuperar sua entrada.
    function claimRefund() external {
        require(hasBet[msg.sender], "Pool: voce nao participou");
        require(!refunded[msg.sender], "Pool: reembolso ja feito");
        require(status == Status.Open || status == Status.Closed || status == Status.Refunded, "Pool: bolao ja apurado");
        require(block.timestamp >= deadline + RESULT_TIMEOUT, "Pool: aguarde o prazo do resultado");

        status = Status.Refunded;
        refunded[msg.sender] = true;
        (bool ok, ) = payable(msg.sender).call{value: entryFee}("");
        require(ok, "Pool: falha no reembolso");
        emit Refunded(msg.sender, entryFee);
    }

    /// @notice Saque de prêmio que não pôde ser enviado automaticamente.
    function withdraw() external {
        uint256 amount = pendingWithdrawals[msg.sender];
        require(amount > 0, "Pool: nada a sacar");
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = payable(msg.sender).call{value: amount}("");
        require(ok, "Pool: falha no saque");
        emit PrizePaid(msg.sender, amount);
    }

    // ------------------------------------------------------------------
    // Consultas (usadas pela factory e pela interface)
    // ------------------------------------------------------------------

    function participantsCount() external view returns (uint256) {
        return bets.length;
    }

    function totalPrize() public view returns (uint256) {
        if (status == Status.Finished || status == Status.Refunded) {
            return entryFee * bets.length;
        }
        return address(this).balance;
    }

    function getBets() external view returns (Bet[] memory) {
        return bets;
    }

    function getWinners() external view returns (address[] memory) {
        return winners;
    }

    /// @notice Indica se os palpites ainda podem ser feitos (considera o relógio, não só o status).
    function isBettingOpen() public view returns (bool) {
        return status == Status.Open && block.timestamp < deadline;
    }

    // ------------------------------------------------------------------
    // Internas
    // ------------------------------------------------------------------

    function _close() private {
        status = Status.Closed;
        emit BettingClosed(block.timestamp, bets.length, address(this).balance);
    }

    /// @dev 1 = vitória do time A, 0 = empate, -1 = vitória do time B
    function _outcome(uint8 a, uint8 b) private pure returns (int8) {
        if (a > b) return 1;
        if (a < b) return -1;
        return 0;
    }

    /// @dev Tenta enviar o ETH; se o destinatário rejeitar, guarda para saque posterior
    ///      (assim um único vencedor problemático não trava o pagamento dos outros).
    function _pay(address to, uint256 amount) private {
        if (amount == 0) return;
        (bool ok, ) = payable(to).call{value: amount, gas: 30000}("");
        if (ok) {
            emit PrizePaid(to, amount);
        } else {
            pendingWithdrawals[to] += amount;
        }
    }
}
