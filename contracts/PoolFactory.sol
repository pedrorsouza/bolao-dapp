// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "./Pool.sol";

/// @title PoolFactory - cria e registra bolões (Contract Factory)
/// @notice Cada chamada a createPool faz o deploy de um novo contrato Pool.
///         A factory mantém o registro de todos os bolões e interage com eles:
///         consulta estado/participantes/prêmio e repassa o resultado oficial (setResult).
contract PoolFactory {
    Pool[] private pools;
    mapping(address => bool) public isPool;
    mapping(address => address[]) private poolsByOrganizer;

    /// @notice Resumo de um bolão, montado pela factory a partir de chamadas ao Pool.
    struct PoolSummary {
        address pool;
        address organizer;
        string description;
        string teamA;
        string teamB;
        uint256 entryFee;
        uint256 deadline;
        uint8 status;
        uint256 participants;
        uint256 totalPrize;
        uint8 resultA;
        uint8 resultB;
    }

    event PoolCreated(
        address indexed pool,
        address indexed organizer,
        string description,
        string teamA,
        string teamB,
        uint256 entryFee,
        uint256 deadline
    );

    // ------------------------------------------------------------------
    // Modifiers
    // ------------------------------------------------------------------

    modifier onlyRegisteredPool(address pool) {
        require(isPool[pool], "Factory: bolao nao registrado");
        _;
    }

    modifier onlyPoolOrganizer(address pool) {
        require(Pool(pool).organizer() == msg.sender, "Factory: apenas o organizador do bolao");
        _;
    }

    modifier validPoolParams(uint256 entryFee, uint256 deadline) {
        require(entryFee > 0, "Factory: entrada deve ser > 0");
        require(deadline > block.timestamp, "Factory: prazo deve ser no futuro");
        _;
    }

    // ------------------------------------------------------------------
    // Criação (Contract Factory)
    // ------------------------------------------------------------------

    /// @notice Cria um novo bolão. Quem chama vira o organizador.
    function createPool(
        string calldata description,
        string calldata teamA,
        string calldata teamB,
        uint256 entryFee,
        uint256 deadline
    ) external validPoolParams(entryFee, deadline) returns (address) {
        Pool pool = new Pool(msg.sender, description, teamA, teamB, entryFee, deadline);

        pools.push(pool);
        isPool[address(pool)] = true;
        poolsByOrganizer[msg.sender].push(address(pool));

        emit PoolCreated(address(pool), msg.sender, description, teamA, teamB, entryFee, deadline);
        return address(pool);
    }

    // ------------------------------------------------------------------
    // Interação com os contratos criados
    // ------------------------------------------------------------------

    /// @notice O organizador informa o placar oficial; a factory repassa ao Pool,
    ///         que apura os vencedores e paga o prêmio.
    function setResult(address pool, uint8 goalsA, uint8 goalsB)
        external
        onlyRegisteredPool(pool)
        onlyPoolOrganizer(pool)
    {
        Pool(pool).setResult(goalsA, goalsB);
    }

    /// @notice Lê o estado de um bolão chamando as funções de consulta do Pool.
    function getPoolSummary(address pool) public view onlyRegisteredPool(pool) returns (PoolSummary memory s) {
        Pool p = Pool(pool);
        s.pool = pool;
        s.organizer = p.organizer();
        s.description = p.description();
        s.teamA = p.teamA();
        s.teamB = p.teamB();
        s.entryFee = p.entryFee();
        s.deadline = p.deadline();
        s.status = uint8(p.status());
        s.participants = p.participantsCount();
        s.totalPrize = p.totalPrize();
        s.resultA = p.resultA();
        s.resultB = p.resultB();
    }

    /// @notice Lista todos os bolões com seus resumos (usado para montar a lista na interface).
    function getAllPoolSummaries() external view returns (PoolSummary[] memory list) {
        list = new PoolSummary[](pools.length);
        for (uint256 i = 0; i < pools.length; i++) {
            list[i] = getPoolSummary(address(pools[i]));
        }
    }

    function getPools() external view returns (Pool[] memory) {
        return pools;
    }

    function getPoolsByOrganizer(address organizer) external view returns (address[] memory) {
        return poolsByOrganizer[organizer];
    }

    function poolsCount() external view returns (uint256) {
        return pools.length;
    }
}
