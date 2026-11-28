// Avança o relógio da rede LOCAL (para testar o fim do prazo sem esperar).
// Uso: MINUTES=15 npx hardhat run scripts/advance-time.js --network localhost
const hre = require("hardhat");

async function main() {
  if (hre.network.name !== "localhost") throw new Error("Use apenas com --network localhost");
  const minutes = Number(process.env.MINUTES || 15);
  await hre.network.provider.send("evm_increaseTime", [minutes * 60]);
  await hre.network.provider.send("evm_mine");
  const block = await hre.ethers.provider.getBlock("latest");
  console.log(`Relógio avançado ${minutes} min. Novo timestamp: ${new Date(block.timestamp * 1000).toLocaleString("pt-BR")}`);
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
