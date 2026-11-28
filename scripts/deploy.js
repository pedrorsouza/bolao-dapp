// Autores: Pedro Antônio Rosa de Souza e Eduardo Marchese Perim
// Faz o deploy da PoolFactory e gera frontend/config.js com endereço + ABIs.
// Uso:
//   npx hardhat run scripts/deploy.js --network sepolia
//   npx hardhat run scripts/deploy.js --network localhost
const fs = require("fs");
const path = require("path");
const hre = require("hardhat");

const NETWORKS = {
  sepolia: {
    chainId: 11155111,
    chainName: "Sepolia",
    rpcUrl: process.env.FRONTEND_RPC_URL || "https://ethereum-sepolia-rpc.publicnode.com",
    explorer: "https://sepolia.etherscan.io",
  },
  localhost: {
    chainId: 31337,
    chainName: "Hardhat Local",
    rpcUrl: "http://127.0.0.1:8545",
    explorer: "",
  },
};

async function main() {
  const network = hre.network.name;
  const net = NETWORKS[network];
  if (!net) throw new Error(`Rede "${network}" não configurada em scripts/deploy.js`);

  const [deployer] = await hre.ethers.getSigners();
  const balance = await hre.ethers.provider.getBalance(deployer.address);
  console.log(`Rede:      ${network}`);
  console.log(`Deployer:  ${deployer.address}`);
  console.log(`Saldo:     ${hre.ethers.formatEther(balance)} ETH`);

  const Factory = await hre.ethers.getContractFactory("PoolFactory");
  const factory = await Factory.deploy();
  await factory.waitForDeployment();
  const address = await factory.getAddress();
  const deployTx = factory.deploymentTransaction();
  const receipt = await deployTx.wait();

  console.log(`\nPoolFactory implantada em: ${address}`);
  if (net.explorer) console.log(`Etherscan: ${net.explorer}/address/${address}`);

  // ABIs para a interface
  const factoryAbi = (await hre.artifacts.readArtifact("PoolFactory")).abi;
  const poolAbi = (await hre.artifacts.readArtifact("Pool")).abi;

  const config = {
    network,
    chainId: net.chainId,
    chainIdHex: "0x" + net.chainId.toString(16),
    chainName: net.chainName,
    rpcUrl: net.rpcUrl,
    explorer: net.explorer,
    factoryAddress: address,
    deployBlock: receipt.blockNumber,
  };

  const js =
    `// Gerado automaticamente por scripts/deploy.js em ${new Date().toISOString()} — não edite à mão.\n` +
    `export const CONFIG = ${JSON.stringify(config, null, 2)};\n\n` +
    `export const FACTORY_ABI = ${JSON.stringify(factoryAbi)};\n\n` +
    `export const POOL_ABI = ${JSON.stringify(poolAbi)};\n`;

  const frontendConfig = path.join(__dirname, "..", "frontend", "config.js");
  fs.writeFileSync(frontendConfig, js);
  console.log(`\nConfig da interface gravada em frontend/config.js`);

  const deployments = path.join(__dirname, "..", "deployments");
  fs.mkdirSync(deployments, { recursive: true });
  fs.writeFileSync(
    path.join(deployments, `${network}.json`),
    JSON.stringify({ ...config, deployer: deployer.address, txHash: deployTx.hash }, null, 2)
  );

  if (network === "sepolia") {
    console.log(`\nPara verificar o código no Etherscan:`);
    console.log(`  npx hardhat verify --network sepolia ${address}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
