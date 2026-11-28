// Testes unitários do Bolão On-Chain (Hardhat + Mocha + Chai)
// Autores: Pedro Antônio Rosa de Souza e Eduardo Marchese Perim

const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time, loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");
const { anyValue } = require("@nomicfoundation/hardhat-chai-matchers/withArgs");

const ENTRY = ethers.parseEther("0.01");
const HOUR = 60 * 60;
const STATUS = { Open: 0, Closed: 1, Finished: 2, Refunded: 3 };

describe("Bolão DApp", function () {
  // Cenário base: factory implantada e um bolão "Brasil x Argentina" criado pelo organizador
  async function deployFixture() {
    const [organizer, alice, bob, carol, dave, outsider] = await ethers.getSigners();

    const Factory = await ethers.getContractFactory("PoolFactory");
    const factory = await Factory.deploy();

    const deadline = (await time.latest()) + 2 * HOUR;
    const tx = await factory
      .connect(organizer)
      .createPool("Final da Copa", "Brasil", "Argentina", ENTRY, deadline);
    await tx.wait();

    const [poolAddr] = await factory.getPools();
    const pool = await ethers.getContractAt("Pool", poolAddr);

    return { factory, pool, poolAddr, deadline, organizer, alice, bob, carol, dave, outsider };
  }

  async function bet(pool, signer, a, b) {
    return pool.connect(signer).placeBet(a, b, { value: ENTRY });
  }

  // ------------------------------------------------------------------
  describe("PoolFactory - criação de bolões", function () {
    it("cria um Pool, registra e emite PoolCreated", async function () {
      const { factory, organizer } = await loadFixture(deployFixture);
      const deadline = (await time.latest()) + HOUR;

      await expect(factory.connect(organizer).createPool("Clássico", "Flamengo", "Vasco", ENTRY, deadline))
        .to.emit(factory, "PoolCreated")
        .withArgs(anyValue, organizer.address, "Clássico", "Flamengo", "Vasco", ENTRY, deadline);

      expect(await factory.poolsCount()).to.equal(2);
      const pools = await factory.getPools();
      expect(await factory.isPool(pools[1])).to.equal(true);
      expect(await factory.getPoolsByOrganizer(organizer.address)).to.deep.equal(pools);
    });

    it("o Pool criado guarda organizador, factory e regras", async function () {
      const { factory, pool, organizer, deadline } = await loadFixture(deployFixture);
      expect(await pool.organizer()).to.equal(organizer.address);
      expect(await pool.factory()).to.equal(await factory.getAddress());
      expect(await pool.entryFee()).to.equal(ENTRY);
      expect(await pool.deadline()).to.equal(deadline);
      expect(await pool.teamA()).to.equal("Brasil");
      expect(await pool.status()).to.equal(STATUS.Open);
    });

    it("rejeita entrada zero ou prazo no passado (modifier validPoolParams)", async function () {
      const { factory } = await loadFixture(deployFixture);
      const now = await time.latest();
      await expect(factory.createPool("x", "A", "B", 0, now + HOUR)).to.be.revertedWith(
        "Factory: entrada deve ser > 0"
      );
      await expect(factory.createPool("x", "A", "B", ENTRY, now - 1)).to.be.revertedWith(
        "Factory: prazo deve ser no futuro"
      );
    });

    it("cada bolão tem saldo isolado", async function () {
      const { factory, pool, alice, bob } = await loadFixture(deployFixture);
      await factory.createPool("Outro", "C", "D", ENTRY, (await time.latest()) + HOUR);
      const pool2 = await ethers.getContractAt("Pool", (await factory.getPools())[1]);

      await bet(pool, alice, 1, 0);
      await bet(pool, bob, 2, 2);
      await bet(pool2, alice, 0, 0);

      expect(await ethers.provider.getBalance(await pool.getAddress())).to.equal(ENTRY * 2n);
      expect(await ethers.provider.getBalance(await pool2.getAddress())).to.equal(ENTRY);
    });
  });

  // ------------------------------------------------------------------
  describe("Pool - palpites", function () {
    it("registra o palpite on-chain e emite BetPlaced", async function () {
      const { pool, alice } = await loadFixture(deployFixture);
      await expect(bet(pool, alice, 2, 1))
        .to.emit(pool, "BetPlaced")
        .withArgs(alice.address, 2, 1, ENTRY, 1);

      const bets = await pool.getBets();
      expect(bets.length).to.equal(1);
      expect(bets[0].player).to.equal(alice.address);
      expect(bets[0].goalsA).to.equal(2);
      expect(bets[0].goalsB).to.equal(1);
      expect(await pool.hasBet(alice.address)).to.equal(true);
    });

    it("exige o valor exato da entrada (modifier exactFee)", async function () {
      const { pool, alice } = await loadFixture(deployFixture);
      await expect(pool.connect(alice).placeBet(1, 0, { value: ENTRY - 1n })).to.be.revertedWith(
        "Pool: valor de entrada incorreto"
      );
      await expect(pool.connect(alice).placeBet(1, 0, { value: ENTRY + 1n })).to.be.revertedWith(
        "Pool: valor de entrada incorreto"
      );
    });

    it("permite só um palpite por endereço (modifier oneBetPerAddress)", async function () {
      const { pool, alice } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await expect(bet(pool, alice, 3, 0)).to.be.revertedWith("Pool: voce ja palpitou neste bolao");
    });

    it("bloqueia palpites depois do prazo (modifier beforeDeadline)", async function () {
      const { pool, alice, deadline } = await loadFixture(deployFixture);
      await time.increaseTo(deadline);
      await expect(bet(pool, alice, 1, 0)).to.be.revertedWith("Pool: prazo de palpites encerrado");
      expect(await pool.isBettingOpen()).to.equal(false);
    });

    it("acumula prêmio e participantes", async function () {
      const { factory, pool, poolAddr, alice, bob, carol } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await bet(pool, bob, 0, 0);
      await bet(pool, carol, 0, 2);

      const s = await factory.getPoolSummary(poolAddr);
      expect(s.participants).to.equal(3);
      expect(s.totalPrize).to.equal(ENTRY * 3n);
    });
  });

  // ------------------------------------------------------------------
  describe("Pool - fechamento do prazo", function () {
    it("não fecha antes do prazo (modifier afterDeadline)", async function () {
      const { pool } = await loadFixture(deployFixture);
      await expect(pool.closeBetting()).to.be.revertedWith("Pool: prazo ainda aberto");
    });

    it("qualquer um fecha após o prazo e emite BettingClosed", async function () {
      const { pool, alice, outsider, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await time.increaseTo(deadline);

      await expect(pool.connect(outsider).closeBetting())
        .to.emit(pool, "BettingClosed")
        .withArgs(anyValue, 1, ENTRY);
      expect(await pool.status()).to.equal(STATUS.Closed);
      await expect(pool.closeBetting()).to.be.revertedWith("Pool: status invalido para esta acao");
    });
  });

  // ------------------------------------------------------------------
  describe("Resultado via factory (factory -> pool.setResult)", function () {
    it("só o organizador do bolão pode informar o resultado (modifier onlyPoolOrganizer)", async function () {
      const { factory, poolAddr, outsider, deadline } = await loadFixture(deployFixture);
      await time.increaseTo(deadline);
      await expect(factory.connect(outsider).setResult(poolAddr, 1, 0)).to.be.revertedWith(
        "Factory: apenas o organizador do bolao"
      );
    });

    it("ninguém chama setResult direto no Pool, nem o organizador (modifier onlyFactory)", async function () {
      const { pool, organizer, deadline } = await loadFixture(deployFixture);
      await time.increaseTo(deadline);
      await expect(pool.connect(organizer).setResult(1, 0)).to.be.revertedWith("Pool: apenas a factory");
    });

    it("rejeita endereço que não é um bolão da factory (modifier onlyRegisteredPool)", async function () {
      const { factory, outsider } = await loadFixture(deployFixture);
      await expect(factory.setResult(outsider.address, 1, 0)).to.be.revertedWith(
        "Factory: bolao nao registrado"
      );
    });

    it("não aceita resultado antes do prazo", async function () {
      const { factory, poolAddr, organizer } = await loadFixture(deployFixture);
      await expect(factory.connect(organizer).setResult(poolAddr, 1, 0)).to.be.revertedWith(
        "Pool: prazo ainda aberto"
      );
    });

    it("placar exato: divide entre quem acertou e emite ResultSet + PrizePaid", async function () {
      const { factory, pool, poolAddr, organizer, alice, bob, carol, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 2, 1); // acerta
      await bet(pool, bob, 2, 1); // acerta
      await bet(pool, carol, 0, 0); // erra
      await time.increaseTo(deadline);

      const prize = (ENTRY * 3n) / 2n;
      const tx = factory.connect(organizer).setResult(poolAddr, 2, 1);

      await expect(tx).to.emit(pool, "BettingClosed"); // fecha automaticamente se ninguém fechou
      await expect(tx).to.emit(pool, "ResultSet").withArgs(2, 1, 2, prize);
      await expect(tx).to.emit(pool, "PrizePaid").withArgs(alice.address, prize);
      await expect(tx).to.emit(pool, "PrizePaid").withArgs(bob.address, prize);
      await expect(tx).to.changeEtherBalances([alice, bob, carol, pool], [prize, prize, 0, -(ENTRY * 3n)]);

      expect(await pool.status()).to.equal(STATUS.Finished);
      expect(await pool.getWinners()).to.deep.equal([alice.address, bob.address]);
      const s = await factory.getPoolSummary(poolAddr);
      expect(s.resultA).to.equal(2);
      expect(s.resultB).to.equal(1);
    });

    it("sem placar exato: premia quem acertou o vencedor/empate", async function () {
      const { factory, pool, poolAddr, organizer, alice, bob, carol, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0); // vitória A (acerta o resultado)
      await bet(pool, bob, 0, 0); // empate
      await bet(pool, carol, 0, 1); // vitória B
      await time.increaseTo(deadline);

      await expect(factory.connect(organizer).setResult(poolAddr, 3, 1)).to.changeEtherBalances(
        [alice, bob, carol],
        [ENTRY * 3n, 0, 0]
      );
    });

    it("ninguém acertou nada: devolve a entrada para todos", async function () {
      const { factory, pool, poolAddr, organizer, alice, bob, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await bet(pool, bob, 2, 0);
      await time.increaseTo(deadline);

      await expect(factory.connect(organizer).setResult(poolAddr, 0, 0)).to.changeEtherBalances(
        [alice, bob],
        [ENTRY, ENTRY]
      );
    });

    it("divisão não exata: nenhum wei fica preso no contrato", async function () {
      const { factory, pool, poolAddr, organizer, alice, bob, carol, deadline } = await loadFixture(deployFixture);
      // cria um bolão com entrada que não divide por 3 sem sobra
      const now = await time.latest();
      await factory.connect(organizer).createPool("Odd", "A", "B", 10n, now + HOUR);
      const odd = await ethers.getContractAt("Pool", (await factory.getPools())[1]);
      await odd.connect(alice).placeBet(1, 1, { value: 10n });
      await odd.connect(bob).placeBet(1, 1, { value: 10n });
      await odd.connect(carol).placeBet(1, 1, { value: 10n });
      await odd.connect(organizer).placeBet(0, 3, { value: 10n }); // 40 wei / 3 vencedores
      await time.increase(HOUR);

      await factory.connect(organizer).setResult(await odd.getAddress(), 1, 1);
      expect(await ethers.provider.getBalance(await odd.getAddress())).to.equal(0);
    });

    it("resultado não pode ser informado duas vezes", async function () {
      const { factory, pool, poolAddr, organizer, alice, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await time.increaseTo(deadline);
      await factory.connect(organizer).setResult(poolAddr, 1, 0);
      await expect(factory.connect(organizer).setResult(poolAddr, 2, 0)).to.be.revertedWith(
        "Pool: resultado ja definido"
      );
    });
  });

  // ------------------------------------------------------------------
  describe("Segurança", function () {
    it("vencedor que rejeita ETH não trava os demais; saca depois com withdraw()", async function () {
      const { factory, pool, poolAddr, organizer, alice, deadline } = await loadFixture(deployFixture);
      const Rejecting = await ethers.getContractFactory("RejectingReceiver");
      const rejecting = await Rejecting.deploy();

      await rejecting.bet(poolAddr, 1, 0, { value: ENTRY });
      await bet(pool, alice, 1, 0);
      await time.increaseTo(deadline);

      // alice recebe normalmente; o contrato que rejeita fica com saldo pendente
      await expect(factory.connect(organizer).setResult(poolAddr, 1, 0)).to.changeEtherBalance(alice, ENTRY);
      expect(await pool.pendingWithdrawals(await rejecting.getAddress())).to.equal(ENTRY);

      await rejecting.setAccept(true);
      await expect(rejecting.withdrawFrom(poolAddr))
        .to.emit(pool, "PrizePaid")
        .withArgs(await rejecting.getAddress(), ENTRY);
      expect(await pool.pendingWithdrawals(await rejecting.getAddress())).to.equal(0);
    });

    it("se o organizador sumir, participantes recuperam a entrada após RESULT_TIMEOUT", async function () {
      const { factory, pool, poolAddr, organizer, alice, bob, outsider, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await bet(pool, bob, 0, 1);
      await time.increaseTo(deadline);

      await expect(pool.connect(alice).claimRefund()).to.be.revertedWith("Pool: aguarde o prazo do resultado");

      await time.increase(7 * 24 * HOUR);
      await expect(pool.connect(alice).claimRefund()).to.changeEtherBalance(alice, ENTRY);
      await expect(pool.connect(alice).claimRefund()).to.be.revertedWith("Pool: reembolso ja feito");
      await expect(pool.connect(outsider).claimRefund()).to.be.revertedWith("Pool: voce nao participou");
      await expect(pool.connect(bob).claimRefund()).to.changeEtherBalance(bob, ENTRY);

      // depois do reembolso, o organizador não pode mais apurar
      await expect(factory.connect(organizer).setResult(poolAddr, 1, 0)).to.be.revertedWith(
        "Pool: resultado ja definido"
      );
      expect(await pool.status()).to.equal(STATUS.Refunded);
    });

    it("não permite reembolso de bolão já apurado", async function () {
      const { factory, pool, poolAddr, organizer, alice, deadline } = await loadFixture(deployFixture);
      await bet(pool, alice, 1, 0);
      await time.increaseTo(deadline);
      await factory.connect(organizer).setResult(poolAddr, 1, 0);
      await time.increase(7 * 24 * HOUR);
      await expect(pool.connect(alice).claimRefund()).to.be.revertedWith("Pool: bolao ja apurado");
    });
  });

  // ------------------------------------------------------------------
  describe("Consultas da factory", function () {
    it("getAllPoolSummaries monta a lista para a interface", async function () {
      const { factory, pool, alice, bob } = await loadFixture(deployFixture);
      await factory.createPool("Rodada 2", "Palmeiras", "Santos", ENTRY, (await time.latest()) + HOUR);
      await bet(pool, alice, 1, 0);
      await bet(pool, bob, 1, 1);

      const list = await factory.getAllPoolSummaries();
      expect(list.length).to.equal(2);
      expect(list[0].description).to.equal("Final da Copa");
      expect(list[0].participants).to.equal(2);
      expect(list[0].totalPrize).to.equal(ENTRY * 2n);
      expect(list[1].teamA).to.equal("Palmeiras");
      expect(list[1].participants).to.equal(0);
    });
  });
});
