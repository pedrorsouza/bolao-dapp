// Lê frontend/config.js (módulo ES) a partir de scripts CommonJS.
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(__dirname, "..", "frontend", "config.js"), "utf8");
const match = src.match(/export const CONFIG = (\{[\s\S]*?\});/);
if (!match) throw new Error("frontend/config.js não encontrado — rode o deploy primeiro.");

module.exports = { CONFIG: JSON.parse(match[1]) };
