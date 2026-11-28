// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "../Pool.sol";

/// @dev Contrato auxiliar SÓ PARA TESTES: participa de um bolão mas rejeita ETH
///      até ser "destravado", simulando uma carteira que não aceita o pagamento automático.
contract RejectingReceiver {
    bool public accept;

    function bet(address pool, uint8 a, uint8 b) external payable {
        Pool(pool).placeBet{value: msg.value}(a, b);
    }

    function setAccept(bool v) external {
        accept = v;
    }

    function withdrawFrom(address pool) external {
        Pool(pool).withdraw();
    }

    receive() external payable {
        require(accept, "rejeitado");
    }
}
