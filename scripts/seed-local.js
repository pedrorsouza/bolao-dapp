// Popula a rede LOCAL com bolões de exemplo (usa as contas de teste do Hardhat).
// Uso: npx hardhat run scripts/seed-local.js --network localhost
const hre = require("hardhat");
const { CONFIG } = require("./read-config");

async function main() {
  if (hre.network.name !== "localhost") throw new Error("Use apenas com --network localhost");
  const { ethers } = hre;
  const [organizer, a, b, c, d] = await ethers.getSigners();
  const factory = await ethers.getContractAt("PoolFactory", CONFIG.factoryAddress);
  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const fee = ethers.parseEther("0.01");

  const create = async (desc, ta, tb, deadline) => {
    const tx = await factory.connect(organizer).createPool(desc, ta, tb, fee, deadline);
    const rc = await tx.wait();
    const log = rc.logs.map((l) => factory.interface.parseLog(l)).find((e) => e && e.name === "PoolCreated");
    return ethers.getContractAt("Pool", log.args.pool);
  };

  const final = await create("Final da Copa do Mundo", "Brasil", "Argentina", now + 3 * 24 * 3600);
  await final.connect(a).placeBet(2, 1, { value: fee });
  await final.connect(b).placeBet(1, 1, { value: fee });
  await final.connect(c).placeBet(0, 1, { value: fee });

  const classico = await create("Brasileirão - Rodada 38", "Flamengo", "Vasco", now + 10 * 60);
  await classico.connect(a).placeBet(1, 0, { value: fee });
  await classico.connect(d).placeBet(2, 2, { value: fee });

  await create("Bolão da turma - Semifinal", "Real Madrid", "Barcelona", now + 24 * 3600);

  console.log("Bolões de exemplo criados. Organizador (conta #0):", organizer.address);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
