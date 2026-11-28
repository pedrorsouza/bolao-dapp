// Autores: Pedro Antônio Rosa de Souza e Eduardo Marchese Perim
// Atualiza frontend/config.js com o endereço de uma PoolFactory já implantada na Sepolia
// (ex.: implantada pela página frontend/deploy.html via MetaMask).
// Uso: node scripts/set-config.js <endereco> [blocoDoDeploy]
const fs = require("fs");
const path = require("path");

const [address, block = "0"] = process.argv.slice(2);
if (!/^0x[0-9a-fA-F]{40}$/.test(address || "")) {
  console.error("Uso: node scripts/set-config.js <endereco> [bloco]");
  process.exit(1);
}

const file = path.join(__dirname, "..", "frontend", "config.js");
let src = fs.readFileSync(file, "utf8");
const match = src.match(/export const CONFIG = (\{[\s\S]*?\});/);
const config = JSON.parse(match[1]);
Object.assign(config, {
  network: "sepolia",
  chainId: 11155111,
  chainIdHex: "0xaa36a7",
  chainName: "Sepolia",
  rpcUrl: config.rpcUrl || "https://ethereum-sepolia-rpc.publicnode.com",
  explorer: "https://sepolia.etherscan.io",
  factoryAddress: address,
  deployBlock: Number(block),
});

src = src
  .replace(/^\/\/.*\n/, `// Sepolia — PoolFactory ${address} (atualizado por scripts/set-config.js)\n`)
  .replace(match[0], `export const CONFIG = ${JSON.stringify(config, null, 2)};`);
fs.writeFileSync(file, src);

fs.mkdirSync(path.join(__dirname, "..", "deployments"), { recursive: true });
fs.writeFileSync(
  path.join(__dirname, "..", "deployments", "sepolia.json"),
  JSON.stringify({ ...config, method: "frontend/deploy.html (MetaMask)" }, null, 2)
);
console.log("frontend/config.js e deployments/sepolia.json atualizados:", address);
