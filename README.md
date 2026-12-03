# ⚽ Bolão On-Chain

DApp de bolões entre amigos, colegas de trabalho ou de turma, rodando na rede de teste **Sepolia**.
Projeto Final de **INF17402 – Blockchains e Smart Contracts** (UFES) — Profa. Roberta Lima Gomes.

**Dupla:** Pedro Antônio Rosa de Souza e Eduardo Marchese Perim

## 🚀 DApp publicada

| | |
|---|---|
| **Interface** | https://pedrorsouza.github.io/bolao-dapp/ |
| **PoolFactory (Sepolia)** | [`0x533f1c29F4D4F4b9A533455498262F6DEb826946`](https://sepolia.etherscan.io/address/0x533f1c29F4D4F4b9A533455498262F6DEb826946) |
| **Rede** | Sepolia (chainId 11155111) |
| **Conta que implantou** | [`0x031C2c8F31d7ECFF213581bF70cB208a05766F6a`](https://sepolia.etherscan.io/address/0x031C2c8F31d7ECFF213581bF70cB208a05766F6a) |

### Testando a versão publicada (sem instalar nada)

1. Instale a extensão **MetaMask** no navegador e crie/use uma conta **sua** (nunca as contas de teste do Hardhat, cujas chaves são públicas).
2. Pegue **Sepolia ETH** grátis no [faucet do Google Cloud](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) (0,05 ETH por dia; precisa de login Google).
   Custos aproximados na Sepolia: criar bolão ≈ 0,016 ETH de gás · palpite ≈ entrada + 0,001 · informar resultado ≈ 0,002.
3. Abra a interface e clique em **Conectar carteira** (ela troca a MetaMask para a Sepolia).
4. Fluxo para demonstrar:
   - **Organizador**: *+ Criar bolão* com prazo curto (atalho **+5 min**) e entrada pequena (ex.: 0,001 ETH).
   - **Participantes** (de preferência outra conta/outro computador): abrem o card e registram o palpite. Todas as telas abertas atualizam participantes e prêmio em tempo real (painel **Ao vivo**).
   - Quando o prazo acaba, o formulário de palpite trava sozinho. Qualquer pessoa pode clicar em *Registrar encerramento on-chain* (evento `BettingClosed`).
   - **Organizador** informa o placar oficial no *Painel do organizador*. O contrato paga na hora, e quem ganhou vê **"🏆 Você acertou! Prêmio enviado"**.
5. Para ver tudo on-chain, clique no endereço do contrato do bolão (link para o Etherscan).

> Para rodar os **testes unitários** ou uma **rede local** sem gastar ETH de teste, veja [Rodando localmente](#rodando-localmente).

## O problema

Num bolão comum, uma pessoa recolhe o dinheiro de todos por Pix, anota os palpites numa planilha e depois paga os vencedores. Todos precisam **confiar no organizador**, que pode atrasar o pagamento, errar a apuração ou alterar palpites.

## A solução

- O organizador cria um bolão com **jogo, valor de entrada e prazo** para palpites.
- Cada participante **paga a entrada em ETH e registra o palpite on-chain** antes do prazo. Ninguém (nem o organizador) consegue alterar palpites depois.
- O dinheiro fica **no contrato do bolão**, não com o organizador.
- Depois do jogo, o organizador informa o placar e o **contrato apura e paga automaticamente**.
- Se o organizador sumir, cada participante pode **recuperar a entrada** 7 dias após o prazo.

### Regra de premiação
1. Quem acertar o **placar exato** divide o prêmio.
2. Se ninguém acertar o placar, divide quem acertou o **resultado** (vitória do time A, empate ou vitória do time B).
3. Se ninguém acertar nem o resultado, **todos recebem a entrada de volta**.

## Arquitetura

```mermaid
flowchart LR
  UI["Interface web<br/>(HTML + ethers.js)"]
  MM["MetaMask"]
  F["PoolFactory"]
  P1["Pool #1<br/>Brasil x Argentina"]
  P2["Pool #2<br/>Fla x Vasco"]

  UI -- "lê estado / escuta eventos" --> F
  UI -- "escuta eventos" --> P1 & P2
  UI -- "assina tx" --> MM
  MM -- "createPool / setResult" --> F
  MM -- "placeBet / closeBetting" --> P1
  F -- "new Pool(...)" --> P1 & P2
  F -- "setResult() / consultas" --> P1 & P2
```

| Contrato | Papel |
|---|---|
| `PoolFactory` | **Contract Factory**: cria um `Pool` por bolão (`new Pool(...)`), mantém o registro de todos, consulta o estado de cada um (`getPoolSummary`, `getAllPoolSummaries`) e **repassa o resultado oficial** ao Pool (`setResult` → `Pool.setResult`). |
| `Pool` | Um bolão isolado: saldo, palpites e regras próprios. Recebe palpites, encerra o prazo, apura e paga. |

### Atendimento aos requisitos

| Requisito | Onde está |
|---|---|
| 1. DApp via http + Sepolia + GitHub | `frontend/` (GitHub Pages ou servidor http no Labgrad3), `scripts/deploy.js` |
| 2. **Modifiers** | `Pool`: `onlyFactory`, `beforeDeadline`, `afterDeadline`, `inStatus`, `exactFee`, `oneBetPerAddress` · `PoolFactory`: `onlyRegisteredPool`, `onlyPoolOrganizer`, `validPoolParams` |
| 3. **Eventos** capturados pela interface | `PoolCreated`, `BetPlaced`, `BettingClosed`, `ResultSet`, `PrizePaid` (+ `Refunded`) — ver `subscribePool()` e `listenFactory()` em `frontend/app.js` |
| 4. **Contract Factory** que interage com os criados | `PoolFactory.createPool` (cria) · `PoolFactory.setResult` e `getPoolSummary` (chamam o Pool) |
| 5. **Testes unitários** | `test/BolaoDApp.test.js` — Hardhat + Mocha + Chai (24 testes, 100% das linhas e funções cobertas) |

### Como a interface reage aos eventos

| Evento | Reação na tela |
|---|---|
| `PoolCreated` | O novo bolão aparece na lista (com destaque) para todos os usuários conectados |
| `BetPlaced` | Atualiza número de participantes e prêmio acumulado no card e na tabela de palpites |
| `BettingClosed` | Bloqueia o formulário de palpite e muda o status para "Aguardando resultado" |
| `ResultSet` | Mostra o placar oficial no "telão"; avisa "Não foi dessa vez" se o usuário palpitou e não ganhou |
| `PrizePaid` | Se o vencedor é o usuário conectado: **"🏆 Você acertou! Prêmio enviado"** + confete |

Além disso, um relógio local bloqueia o formulário no instante em que o prazo vence (a blockchain só emite `BettingClosed` quando alguém envia uma transação depois do prazo — o botão "Registrar encerramento on-chain" faz isso, e o `setResult` também fecha automaticamente).

A interface escuta eventos com `contract.on(...)` do ethers.js usando um `JsonRpcProvider` com `polling: true` (consulta `eth_getLogs` a cada bloco), que é mais estável em RPCs públicos do que filtros. A MetaMask é usada só para assinar transações — dá para ver os bolões e o feed "Ao vivo" mesmo sem carteira.

## Estrutura

```
contracts/
  PoolFactory.sol         Contract Factory
  Pool.sol                Um bolão
  test/RejectingReceiver.sol   (auxiliar só para testes)
test/BolaoDApp.test.js    Testes unitários
scripts/
  deploy.js               Deploy + gera frontend/config.js (endereço + ABIs)
  seed-local.js           Cria bolões de exemplo na rede local
  advance-time.js         Avança o relógio da rede local
frontend/
  index.html, style.css, app.js
  config.js               Gerado pelo deploy
  vendor/ethers.min.js    ethers v6 (local, não depende de CDN)
```

## Rodando localmente

Requisitos: Node.js 18+ e a extensão MetaMask.

```bash
npm install
npm test                 # roda os testes
npm run coverage         # (opcional) relatório de cobertura
```

Para testar a DApp inteira sem gastar ETH de teste, use 3 terminais:

```bash
# terminal 1 — blockchain local
npm run node

# terminal 2 — deploy + bolões de exemplo
npm run deploy:local
npm run seed:local

# terminal 3 — interface em http://localhost:8080
npm run serve
```

Na MetaMask, importe uma das contas impressas pelo `npm run node` (ex.: conta #0, que é a organizadora dos bolões de exemplo). Para simular o fim do prazo: `MINUTES=15 npm run advance`.

> Se a MetaMask reclamar de "nonce" após reiniciar o `npm run node`: Configurações → Avançado → **Limpar dados da aba de atividades**.

## Deploy na Sepolia

> **Já implantado** — veja [DApp publicada](#-dapp-publicada). Só refaça se mudar os contratos.
>
> **Opção sem chave privada (usada no deploy atual):** abra `https://<usuario>.github.io/bolao-dapp/deploy.html`, conecte a MetaMask, clique em *Implantar PoolFactory* e depois rode `node scripts/set-config.js <endereco> <bloco>` e faça commit. A chave nunca sai da carteira.

**Opção via Hardhat:**

1. **ETH de teste**: pegue Sepolia ETH num faucet (ex.: Google Cloud Web3 Faucet, Alchemy ou Infura). ~0,05 ETH é suficiente.
2. **Configurar**: `cp .env.example .env` e preencha `PRIVATE_KEY` (de uma conta só de testes) e, se tiver, `SEPOLIA_RPC_URL` da Alchemy/Infura.
3. **Deploy**:
   ```bash
   npm run deploy:sepolia
   ```
   Isso imprime o endereço da `PoolFactory`, o link no Etherscan e **gera `frontend/config.js`** já apontando para a Sepolia.
4. *(Opcional)* verificar o código no Etherscan: preencha `ETHERSCAN_API_KEY` e rode `npm run verify:sepolia`.
5. **Commit** do `frontend/config.js` e `deployments/sepolia.json` gerados.

## Publicando a interface (acesso via http)

**Opção A — GitHub Pages (nuvem pública, recomendado)**
1. Suba o repositório no GitHub (com o `frontend/config.js` da Sepolia).
2. Em *Settings → Pages → Source*, escolha **GitHub Actions**.
3. O workflow `.github/workflows/pages.yml` publica a pasta `frontend/` a cada push. A URL fica `https://<usuario>.github.io/<repo>/`.

**Opção B — Máquina do Labgrad3**
```bash
cd frontend
python3 -m http.server 8080
# acesse http://<ip-da-maquina>:8080
```

## Gravando o vídeo dos testes (2–3 min)

🎬 **Vídeo da demonstração dos testes:** [`docs/video-testes.mp4`](docs/video-testes.mp4) (2min15s — `npx hardhat test` com os 24 testes passando e `npx hardhat coverage`).

Roteiro sugerido:
1. Mostre rapidamente `test/BolaoDApp.test.js` e explique os blocos (`describe`) — criação via factory, palpites, prazo, resultado via factory, segurança.
2. Rode `npx hardhat test` e mostre os 24 testes passando, destacando os que testam cada **modifier** (o nome do modifier aparece no título do teste).
3. Mostre um teste de evento (`.to.emit(pool, "PrizePaid").withArgs(...)`) e um de saldo (`changeEtherBalances`).
4. *(Opcional)* `npm run coverage` para mostrar a cobertura.

## Decisões de projeto (úteis para a arguição)

- **Por que o resultado passa pela factory?** O requisito pede que o contrato principal chame um contrato criado por ele. O `Pool.setResult` tem o modifier `onlyFactory`, e a `PoolFactory.setResult` só aceita o organizador daquele bolão (`onlyPoolOrganizer`) e só bolões criados por ela (`onlyRegisteredPool`).
- **Por que existe `closeBetting()`?** Contratos não executam sozinhos quando o tempo passa. O prazo é garantido pelo modifier `beforeDeadline` em `placeBet`, mas o evento `BettingClosed` só pode ser emitido numa transação — qualquer pessoa pode chamá-la após o prazo, e `setResult` também a dispara se ninguém tiver chamado.
- **Pagamento push com fallback pull**: o prêmio é enviado automaticamente; se uma carteira-contrato rejeitar o ETH, o valor fica em `pendingWithdrawals` para saque via `withdraw()`, e os demais vencedores recebem normalmente. O envio usa `call` com limite de gás, e o status muda para `Finished` **antes** dos envios (padrão *checks-effects-interactions*), evitando reentrância.
- **Sem wei preso**: na divisão inteira, o último premiado recebe a sobra.
- **Saída de emergência**: `claimRefund()` após `RESULT_TIMEOUT` (7 dias) caso o organizador não informe o resultado.
- **Limitação conhecida**: o placar ainda é informado pelo organizador (problema do *oráculo*). Os palpites e o pagamento são à prova de manipulação, mas o resultado depende dele — numa versão futura poderia vir de um oráculo (ex.: Chainlink Functions consultando uma API de futebol). Como os palpites são públicos e o placar real também, um resultado falso fica registrado e auditável por todos.
- **`new` vs clones (EIP-1167)**: usamos `new Pool(...)` por ser mais simples de ler. Com clones o deploy de cada bolão seria mais barato, mas exigiria trocar o `constructor` por uma função `initialize`.
