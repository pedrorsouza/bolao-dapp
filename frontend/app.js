// =====================================================================
// Bolão On-Chain — interface (ethers.js v6, sem frameworks)
// Autores: Pedro Antônio Rosa de Souza e Eduardo Marchese Perim
// INF17402 - Blockchains e Smart Contracts (UFES)
//
// Duas conexões com a blockchain:
//   - readProvider  (JsonRpcProvider): leitura e ESCUTA DE EVENTOS. Funciona mesmo sem carteira.
//   - signer        (MetaMask via BrowserProvider): assina as transações do usuário.
// =====================================================================
import { ethers } from "./vendor/ethers.min.js";
import { CONFIG, FACTORY_ABI, POOL_ABI } from "./config.js";

const STATUS = { Open: 0, Closed: 1, Finished: 2, Refunded: 3 };
const RESULT_TIMEOUT = 7 * 24 * 60 * 60; // igual a Pool.RESULT_TIMEOUT

const state = {
  account: null, // endereço conectado (checksum)
  signer: null,
  pools: new Map(), // endereço do Pool -> resumo (vindo da factory)
  myBets: new Map(), // endereço do Pool -> { a, b } palpite do usuário conectado
  selected: null, // Pool aberto no modal de detalhes
  filter: "all",
  seenLogs: new Set(), // evita processar o mesmo evento duas vezes
  subscribed: new Set(), // Pools cujos eventos já estamos escutando
  openPools: new Set(), // Pools cujo prazo ainda não passou (para detectar o fechamento)
  clockOffset: 0, // diferença entre relógio da blockchain e do navegador
  refreshTimers: new Map(),
};

// ---------------------------------------------------------------------
// Conexão de leitura + contratos
// ---------------------------------------------------------------------
// polling: true -> o ethers consulta os logs (eth_getLogs) a cada bloco novo.
// É mais robusto que filtros (eth_newFilter), que RPCs públicos costumam descartar.
const readProvider = new ethers.JsonRpcProvider(CONFIG.rpcUrl, CONFIG.chainId, {
  staticNetwork: true,
  polling: true,
  pollingInterval: 4000,
});

// RPCs públicos com vários servidores às vezes respondem "block range extends beyond current head"
// quando um servidor está 1 bloco atrás. Devolver [] faz o ethers tentar o mesmo intervalo no próximo bloco.
const rawGetLogs = readProvider.getLogs.bind(readProvider);
readProvider.getLogs = async (filter) => {
  try {
    return await rawGetLogs(filter);
  } catch (e) {
    const msg = e?.error?.message || e?.info?.error?.message || e?.message || "";
    if (/beyond current head|block range|header not found/i.test(msg)) return [];
    throw e;
  }
};

const factoryRead = CONFIG.factoryAddress
  ? new ethers.Contract(CONFIG.factoryAddress, FACTORY_ABI, readProvider)
  : null;
const poolRead = (addr) => new ethers.Contract(addr, POOL_ABI, readProvider);

// ---------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------
const $ = (sel, root = document) => root.querySelector(sel);
const esc = (s) =>
  String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "");
const sameAddr = (a, b) => !!a && !!b && a.toLowerCase() === b.toLowerCase();
const isMe = (a) => sameAddr(a, state.account);
const who = (a) => (isMe(a) ? "<b>Você</b>" : `<span class="mono">${short(a)}</span>`);
const nowChain = () => Math.floor(Date.now() / 1000) + state.clockOffset;
const txLink = (hash) => (CONFIG.explorer ? `${CONFIG.explorer}/tx/${hash}` : null);
const addrLink = (a) => (CONFIG.explorer ? `${CONFIG.explorer}/address/${a}` : null);

function fmtEth(wei) {
  const s = ethers.formatEther(wei);
  const [i, d = ""] = s.split(".");
  const dec = d.slice(0, 6).replace(/0+$/, "");
  return dec ? `${i}.${dec}` : i;
}

function fmtDate(ts) {
  return new Date(Number(ts) * 1000).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
}

function fmtCountdown(deadline) {
  let s = Number(deadline) - nowChain();
  if (s <= 0) return "encerrado";
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60); s %= 60;
  if (d > 0) return `${d}d ${h}h ${m}m`;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function outcome(a, b) {
  return Math.sign(Number(a) - Number(b));
}

/** Fase "visual" do bolão, combinando o status on-chain com o relógio. */
function phase(p) {
  if (p.status === STATUS.Open) return nowChain() < p.deadline ? "open" : "awaitingClose";
  if (p.status === STATUS.Closed) return "closed";
  if (p.status === STATUS.Finished) return "finished";
  return "refunded";
}

const PHASE_BADGE = {
  open: ["badge-open", "Aberto"],
  awaitingClose: ["badge-closed", "Prazo encerrado"],
  closed: ["badge-closed", "Aguardando resultado"],
  finished: ["badge-done", "Encerrado"],
  refunded: ["badge-refund", "Reembolso"],
};
const badge = (p) => {
  const [cls, txt] = PHASE_BADGE[phase(p)];
  return `<span class="badge ${cls}">${txt}</span>`;
};

function errMsg(e) {
  if (e?.code === "ACTION_REJECTED" || e?.info?.error?.code === 4001) return "transação cancelada na carteira";
  return (
    e?.revert?.args?.[0] ||
    e?.reason ||
    e?.info?.error?.data?.message ||
    e?.info?.error?.message ||
    e?.shortMessage ||
    e?.message ||
    "erro desconhecido"
  );
}

// ---------------------------------------------------------------------
// Toasts, feed e celebração
// ---------------------------------------------------------------------
function toast(html, type = "", ms = 5000) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.innerHTML = html;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), ms);
}

function celebrate() {
  const colors = ["#f2b705", "#0e5a3a", "#2f5f9e", "#c2412d", "#ffffff"];
  for (let i = 0; i < 90; i++) {
    const c = document.createElement("div");
    c.className = "confetti";
    c.style.left = Math.random() * 100 + "vw";
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 2 + Math.random() * 2.5 + "s";
    c.style.animationDelay = Math.random() * 0.6 + "s";
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 5500);
  }
}

/** Retorna false se este log já foi tratado (dedup por txHash + índice do log). */
function fresh(ev) {
  const key = `${ev.log.transactionHash}:${ev.log.index}`;
  if (state.seenLogs.has(key)) return false;
  state.seenLogs.add(key);
  return true;
}

function addFeed(eventName, html, log) {
  const feed = $("#feed");
  const placeholder = feed.querySelector(".muted");
  if (placeholder) placeholder.remove();

  const link = log && txLink(log.transactionHash);
  const li = document.createElement("li");
  li.className = `feed-item ev-${eventName}`;
  li.innerHTML = `
    <div class="ev">${eventName}</div>
    <div>${html}</div>
    <div class="meta">
      <span>${new Date().toLocaleTimeString("pt-BR")}${log ? ` · bloco ${log.blockNumber}` : ""}</span>
      ${link ? `<a href="${link}" target="_blank" rel="noopener">tx ↗</a>` : ""}
    </div>`;
  feed.prepend(li);
  while (feed.children.length > 60) feed.lastChild.remove();
}

// ---------------------------------------------------------------------
// Leitura de estado
// ---------------------------------------------------------------------
function normalize(s) {
  return {
    pool: s.pool,
    organizer: s.organizer,
    description: s.description,
    teamA: s.teamA,
    teamB: s.teamB,
    entryFee: s.entryFee,
    deadline: Number(s.deadline),
    status: Number(s.status),
    participants: Number(s.participants),
    totalPrize: s.totalPrize,
    resultA: Number(s.resultA),
    resultB: Number(s.resultB),
  };
}

function upsertPool(p) {
  state.pools.set(p.pool, p);
  if (phase(p) === "open") state.openPools.add(p.pool);
}

async function loadPools() {
  if (!factoryRead) {
    $("#pools").innerHTML = `<div class="empty">Contrato ainda não implantado.<br>Rode <code>npx hardhat run scripts/deploy.js --network sepolia</code>.</div>`;
    return;
  }
  try {
    const list = await factoryRead.getAllPoolSummaries();
    list.map(normalize).forEach(upsertPool);
    await loadMyBets();
    renderPools();
    for (const p of state.pools.values()) {
      if (p.status === STATUS.Open || p.status === STATUS.Closed) subscribePool(p.pool);
    }
  } catch (e) {
    console.error(e);
    $("#pools").innerHTML = `<div class="empty">Não foi possível ler a blockchain (${esc(errMsg(e))}).</div>`;
  }
}

/** Descobre em quais bolões o usuário conectado já palpitou. */
async function loadMyBets() {
  state.myBets.clear();
  if (!state.account) return;
  await Promise.all(
    [...state.pools.keys()].map(async (addr) => {
      const c = poolRead(addr);
      if (await c.hasBet(state.account)) {
        const bets = await c.getBets();
        const mine = bets.find((b) => isMe(b.player));
        if (mine) state.myBets.set(addr, { a: Number(mine.goalsA), b: Number(mine.goalsB) });
      }
    })
  );
}

async function refreshPool(addr, { flash = false } = {}) {
  const s = normalize(await factoryRead.getPoolSummary(addr));
  upsertPool(s);
  renderPools();
  if (flash) flashCard(addr);
  if (state.selected === addr) renderDetail();
}

/** Vários eventos chegam juntos (ex.: ResultSet + PrizePaid...): agrupa as releituras. */
function scheduleRefresh(addr) {
  clearTimeout(state.refreshTimers.get(addr));
  state.refreshTimers.set(addr, setTimeout(() => refreshPool(addr).catch(console.error), 400));
}

async function refreshBalance() {
  if (!state.account) return;
  const bal = await readProvider.getBalance(state.account);
  $("#account-balance").textContent = `${fmtEth(bal)} ETH`;
}

// ---------------------------------------------------------------------
// ESCUTA DE EVENTOS (requisito 3)
// ---------------------------------------------------------------------
function listenFactory() {
  if (!factoryRead) return;

  // PoolCreated: um novo bolão aparece na lista sem recarregar a página
  factoryRead.on("PoolCreated", async (pool, organizer, description, teamA, teamB, entryFee, deadline, ev) => {
    if (!fresh(ev)) return;
    addFeed(
      "PoolCreated",
      `Novo bolão <b>${esc(teamA)} x ${esc(teamB)}</b> — ${esc(description)} · entrada ${fmtEth(entryFee)} ETH · por ${who(organizer)}`,
      ev.log
    );
    await refreshPool(pool, { flash: true });
    subscribePool(pool);
  });
}

function subscribePool(addr) {
  if (state.subscribed.has(addr)) return;
  state.subscribed.add(addr);
  const c = poolRead(addr);
  const label = () => {
    const p = state.pools.get(addr);
    return p ? `<b>${esc(p.teamA)} x ${esc(p.teamB)}</b>` : short(addr);
  };

  // BetPlaced: atualiza participantes e prêmio acumulado em tempo real
  c.on("BetPlaced", (player, goalsA, goalsB, totalPrize, participants, ev) => {
    if (!fresh(ev)) return;
    const p = state.pools.get(addr);
    if (p) {
      p.participants = Number(participants);
      p.totalPrize = totalPrize;
    }
    if (isMe(player)) state.myBets.set(addr, { a: Number(goalsA), b: Number(goalsB) });
    addFeed(
      "BetPlaced",
      `${who(player)} palpitou <b>${goalsA} x ${goalsB}</b> em ${label()} · prêmio agora: <b>${fmtEth(totalPrize)} ETH</b> (${participants} palpites)`,
      ev.log
    );
    renderPools();
    flashCard(addr);
    if (state.selected === addr) renderDetail();
  });

  // BettingClosed: bloqueia o formulário de palpite
  c.on("BettingClosed", (closedAt, participants, totalPrize, ev) => {
    if (!fresh(ev)) return;
    const p = state.pools.get(addr);
    if (p && p.status === STATUS.Open) p.status = STATUS.Closed;
    const alreadyWarned = !state.openPools.has(addr); // o relógio local já avisou?
    state.openPools.delete(addr);
    addFeed("BettingClosed", `Palpites encerrados em ${label()} · ${participants} participantes · ${fmtEth(totalPrize)} ETH em jogo`, ev.log);
    if (state.selected === addr && !alreadyWarned) toast("⏱ Prazo encerrado — palpites bloqueados neste bolão.");
    renderPools();
    if (state.selected === addr) renderDetail();
  });

  // ResultSet: mostra o placar oficial assim que é registrado
  c.on("ResultSet", async (goalsA, goalsB, winnersCount, prizePerWinner, ev) => {
    if (!fresh(ev)) return;
    const p = state.pools.get(addr);
    if (p) {
      p.status = STATUS.Finished;
      p.resultA = Number(goalsA);
      p.resultB = Number(goalsB);
    }
    addFeed(
      "ResultSet",
      `Placar oficial: ${p ? esc(p.teamA) : ""} <b>${goalsA} x ${goalsB}</b> ${p ? esc(p.teamB) : ""} · ${winnersCount} premiado(s) · ${fmtEth(prizePerWinner)} ETH cada`,
      ev.log
    );
    toast(`🏁 Placar oficial: ${label()} terminou <b>${goalsA} x ${goalsB}</b>`);
    renderPools();
    flashCard(addr);
    scheduleRefresh(addr);

    // Participou e não está entre os premiados?
    if (state.myBets.has(addr)) {
      const winners = await c.getWinners();
      if (!winners.some(isMe)) toast(`Não foi dessa vez em ${label()}. 😕`, "", 7000);
    }
  });

  // PrizePaid: notifica o usuário conectado se ele ganhou
  c.on("PrizePaid", async (winner, amount, ev) => {
    if (!fresh(ev)) return;
    addFeed("PrizePaid", `${who(winner)} recebeu <b>${fmtEth(amount)} ETH</b> de ${label()}`, ev.log);
    scheduleRefresh(addr);
    if (!isMe(winner)) return;

    const mine = state.myBets.get(addr);
    const [ra, rb] = (await Promise.all([c.resultA(), c.resultB()])).map(Number);
    let msg = `🏆 Você acertou! Prêmio enviado: ${fmtEth(amount)} ETH`;
    if (mine && mine.a === ra && mine.b === rb) msg = `🏆 Você acertou o placar! Prêmio enviado: ${fmtEth(amount)} ETH`;
    else if (mine && outcome(mine.a, mine.b) === outcome(ra, rb)) msg = `🏆 Você acertou o resultado! Prêmio enviado: ${fmtEth(amount)} ETH`;
    else if (mine) msg = `Ninguém acertou — sua entrada foi devolvida (${fmtEth(amount)} ETH).`;

    if (msg.startsWith("🏆")) celebrate();
    toast(msg, msg.startsWith("🏆") ? "win" : "success", 12000);
    refreshBalance();
  });

  c.on("Refunded", (player, amount, ev) => {
    if (!fresh(ev)) return;
    addFeed("Refunded", `${who(player)} recuperou ${fmtEth(amount)} ETH de ${label()} (organizador não informou o resultado)`, ev.log);
    scheduleRefresh(addr);
    if (isMe(player)) refreshBalance();
  });
}

/** Indicador "ao vivo": cada bloco novo também sincroniza o relógio com a blockchain. */
function listenBlocks() {
  readProvider.on("block", async (n) => {
    $("#live").classList.add("on");
    $("#live-text").textContent = `ao vivo · bloco #${n}`;
    try {
      const block = await readProvider.getBlock(n);
      const diff = block.timestamp - Math.floor(Date.now() / 1000);
      // Só corrige diferenças grandes (ex.: rede local com tempo avançado artificialmente)
      state.clockOffset = Math.abs(diff) > 60 ? diff : 0;
    } catch {}
    if (state.account) refreshBalance().catch(() => {});
  });
}

// ---------------------------------------------------------------------
// Relógio: atualiza contagens e bloqueia o formulário quando o prazo vence
// ---------------------------------------------------------------------
function tick() {
  document.querySelectorAll("[data-deadline]").forEach((el) => {
    const dl = Number(el.dataset.deadline);
    el.textContent = fmtCountdown(dl);
    el.classList.toggle("over", dl <= nowChain());
  });

  for (const addr of [...state.openPools]) {
    const p = state.pools.get(addr);
    if (p && nowChain() >= p.deadline) {
      state.openPools.delete(addr);
      renderPools();
      if (state.selected === addr) toast("⏱ O prazo acabou — formulário de palpite bloqueado.");
    }
  }

  // Garante que o modal aberto reflita a fase atual (ex.: prazo acabou enquanto o usuário olhava)
  const sel = state.selected && state.pools.get(state.selected);
  if (sel && state.renderedPhase !== phase(sel) && !state.rendering) renderDetail();
}

// ---------------------------------------------------------------------
// Renderização: lista de bolões
// ---------------------------------------------------------------------
const PHASE_ORDER = { open: 0, awaitingClose: 1, closed: 1, finished: 2, refunded: 2 };

function renderPools() {
  const container = $("#pools");
  let list = [...state.pools.values()];

  list = list.filter((p) => {
    const ph = phase(p);
    switch (state.filter) {
      case "open": return ph === "open";
      case "waiting": return ph === "awaitingClose" || ph === "closed";
      case "done": return ph === "finished" || ph === "refunded";
      case "mine": return isMe(p.organizer) || state.myBets.has(p.pool);
      default: return true;
    }
  });

  list.sort((x, y) => {
    const d = PHASE_ORDER[phase(x)] - PHASE_ORDER[phase(y)];
    if (d !== 0) return d;
    return phase(x) === "open" ? x.deadline - y.deadline : y.deadline - x.deadline;
  });

  if (list.length === 0) {
    container.innerHTML = `<div class="empty">Nenhum bolão aqui ainda.${state.filter === "all" ? " Crie o primeiro!" : ""}</div>`;
    return;
  }

  container.innerHTML = list.map(cardHtml).join("");
}

function cardHtml(p) {
  const finished = p.status === STATUS.Finished;
  const score = finished ? `${p.resultA} x ${p.resultB}` : "– x –";
  const tags = [
    isMe(p.organizer) ? `<span class="badge badge-me">organizador</span>` : "",
    state.myBets.has(p.pool) ? `<span class="badge badge-me">palpitei</span>` : "",
  ].join(" ");
  return `
    <article class="card" data-addr="${p.pool}">
      <div class="card-head">
        <span class="card-desc" title="${esc(p.description)}">${esc(p.description) || "&nbsp;"}</span>
        ${badge(p)}
      </div>
      <div class="card-body">
        <div class="board">
          <span class="team">${esc(p.teamA)}</span>
          <span class="score">${score}</span>
          <span class="team b">${esc(p.teamB)}</span>
        </div>
        <div class="card-stats">
          <div class="stat"><b>${fmtEth(p.totalPrize)}</b><span>prêmio ETH</span></div>
          <div class="stat"><b>${p.participants}</b><span>palpites</span></div>
          <div class="stat"><b class="countdown" data-deadline="${p.deadline}">${fmtCountdown(p.deadline)}</b><span>prazo</span></div>
        </div>
        ${tags.trim() ? `<div style="margin-top:8px">${tags}</div>` : ""}
      </div>
    </article>`;
}

function flashCard(addr) {
  const el = document.querySelector(`.card[data-addr="${addr}"]`);
  if (!el) return;
  el.classList.remove("flash");
  void el.offsetWidth; // reinicia a animação
  el.classList.add("flash");
}

// ---------------------------------------------------------------------
// Renderização: detalhes do bolão
// ---------------------------------------------------------------------
async function openPool(addr) {
  state.selected = addr;
  $("#pool-detail").innerHTML = `<p class="muted">Carregando…</p>`;
  $("#modal-pool").classList.remove("hidden");
  await renderDetail();
}

async function renderDetail() {
  state.rendering = true;
  try {
    await renderDetailInner();
  } catch (e) {
    console.warn("Falha ao atualizar detalhes; tentando de novo", e);
    state.renderedPhase = null; // o relógio tenta de novo no próximo segundo
  } finally {
    state.rendering = false;
  }
}

async function renderDetailInner() {
  const addr = state.selected;
  const p = state.pools.get(addr);
  if (!addr || !p) return;

  const c = poolRead(addr);
  const [bets, winners] = await Promise.all([c.getBets(), c.getWinners()]);
  let pending = 0n, refunded = false, hasBet = false;
  if (state.account) {
    [pending, refunded, hasBet] = await Promise.all([
      c.pendingWithdrawals(state.account),
      c.refunded(state.account),
      c.hasBet(state.account),
    ]);
  }
  if (state.selected !== addr) return; // usuário trocou de bolão enquanto carregava

  // preserva o que o usuário estava digitando
  const typing = {
    betA: $("#bet-a")?.value, betB: $("#bet-b")?.value,
    resA: $("#res-a")?.value, resB: $("#res-b")?.value,
  };

  const ph = phase(p);
  state.renderedPhase = ph;
  const iAmOrganizer = isMe(p.organizer);
  const winnerSet = new Set(winners.map((w) => w.toLowerCase()));
  const myBet = state.myBets.get(addr);
  const refundAt = p.deadline + RESULT_TIMEOUT;
  const canRefund = hasBet && !refunded && [STATUS.Open, STATUS.Closed, STATUS.Refunded].includes(p.status) && nowChain() >= refundAt;
  const contractLink = addrLink(addr);

  let actions = "";

  if (ph === "open") {
    if (!state.account) {
      actions += `<div class="notice info">Conecte sua carteira para palpitar.</div>`;
    } else if (hasBet) {
      actions += `<div class="notice info">✅ Seu palpite está registrado on-chain: <b>${esc(p.teamA)} ${myBet?.a ?? "?"} x ${myBet?.b ?? "?"} ${esc(p.teamB)}</b></div>`;
    } else {
      actions += `
        <div class="panel">
          <h3>Seu palpite</h3>
          <form id="form-bet" class="bet-form">
            <span class="tname">${esc(p.teamA)}</span>
            <input id="bet-a" class="goal" type="number" min="0" max="255" value="0" required />
            <span class="vs">x</span>
            <input id="bet-b" class="goal" type="number" min="0" max="255" value="0" required />
            <span class="tname">${esc(p.teamB)}</span>
            <button class="btn btn-primary" type="submit">Palpitar e pagar ${fmtEth(p.entryFee)} ETH</button>
          </form>
        </div>`;
    }
  }

  if (ph === "awaitingClose") {
    actions += `
      <div class="notice">⏱ Prazo encerrado — novos palpites estão bloqueados.
        <button id="btn-close" class="btn btn-ghost" style="margin-left:8px">Registrar encerramento on-chain</button>
      </div>`;
  }
  if (ph === "closed") {
    actions += `<div class="notice">Palpites encerrados. Aguardando o organizador informar o placar oficial.</div>`;
  }

  if (iAmOrganizer && (ph === "awaitingClose" || ph === "closed")) {
    actions += `
      <div class="panel panel-org">
        <h3>Painel do organizador — informar placar oficial</h3>
        <form id="form-result" class="bet-form">
          <span class="tname">${esc(p.teamA)}</span>
          <input id="res-a" class="goal" type="number" min="0" max="255" value="0" required />
          <span class="vs">x</span>
          <input id="res-b" class="goal" type="number" min="0" max="255" value="0" required />
          <span class="tname">${esc(p.teamB)}</span>
          <button class="btn btn-accent" type="submit">Registrar resultado e pagar</button>
        </form>
        <p class="muted" style="font-size:12px;margin:8px 0 0">A chamada passa pela PoolFactory, que repassa ao contrato do bolão (setResult). O contrato apura e paga automaticamente.</p>
      </div>`;
  } else if (iAmOrganizer && ph === "open") {
    actions += `<div class="notice info">Você é o organizador. Depois do prazo, o formulário para informar o placar aparece aqui.</div>`;
  }

  if (ph === "finished") {
    const iWon = state.account && winnerSet.has(state.account.toLowerCase());
    actions += `
      <div class="panel panel-win">
        <h3>Resultado apurado</h3>
        <div>${winners.length} premiado(s). ${iWon ? "<b>🏆 Você está entre os premiados!</b>" : ""}</div>
      </div>`;
  }

  if (pending > 0n) {
    actions += `<div class="notice">Você tem <b>${fmtEth(pending)} ETH</b> que não puderam ser enviados automaticamente.
      <button id="btn-withdraw" class="btn btn-primary" style="margin-left:8px">Sacar</button></div>`;
  }

  if (canRefund) {
    actions += `<div class="notice">O organizador não informou o resultado a tempo.
      <button id="btn-refund" class="btn btn-danger" style="margin-left:8px">Recuperar minha entrada</button></div>`;
  } else if (hasBet && (ph === "awaitingClose" || ph === "closed")) {
    actions += `<p class="muted" style="font-size:12px">Se o resultado não for informado até ${fmtDate(refundAt)}, você poderá recuperar sua entrada.</p>`;
  }

  const rows = bets
    .map((b, i) => {
      const win = winnerSet.has(b.player.toLowerCase());
      const cls = [win ? "winner" : "", isMe(b.player) ? "me" : ""].join(" ");
      return `<tr class="${cls}">
        <td class="mono">${short(b.player)}</td>
        <td class="mono">${b.goalsA} x ${b.goalsB}</td>
        <td>${ph === "finished" ? (win ? "💰 premiado" : "—") : ""}</td>
      </tr>`;
    })
    .join("");

  $("#pool-detail").innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:10px;align-items:center;padding-right:28px">
      <h2 style="margin:0">${esc(p.description) || "Bolão"}</h2>
      ${badge(p)}
    </div>
    <p class="muted" style="font-size:12px;margin:4px 0 14px">
      Contrato: ${contractLink ? `<a class="mono" href="${contractLink}" target="_blank" rel="noopener">${addr}</a>` : `<span class="mono">${addr}</span>`}
    </p>

    <div class="board board-lg">
      <span class="team">${esc(p.teamA)}</span>
      <span class="score">${p.status === STATUS.Finished ? `${p.resultA} x ${p.resultB}` : "– x –"}</span>
      <span class="team b">${esc(p.teamB)}</span>
    </div>

    <div class="detail-meta">
      <div class="stat"><b>${fmtEth(p.totalPrize)} ETH</b><span>prêmio acumulado</span></div>
      <div class="stat"><b>${p.participants}</b><span>participantes</span></div>
      <div class="stat"><b>${fmtEth(p.entryFee)} ETH</b><span>entrada</span></div>
      <div class="stat"><b class="countdown" data-deadline="${p.deadline}">${fmtCountdown(p.deadline)}</b><span>prazo · ${fmtDate(p.deadline)}</span></div>
      <div class="stat"><b class="mono" style="font-size:13px">${isMe(p.organizer) ? "Você" : short(p.organizer)}</b><span>organizador</span></div>
    </div>

    ${actions}

    <h3 style="margin-top:20px">Palpites registrados on-chain</h3>
    ${bets.length ? `<table><thead><tr><th>Participante</th><th>Palpite</th><th></th></tr></thead><tbody>${rows}</tbody></table>` : `<p class="muted">Nenhum palpite ainda.</p>`}
  `;

  // restaura valores digitados
  if (typing.betA != null && $("#bet-a")) { $("#bet-a").value = typing.betA; $("#bet-b").value = typing.betB; }
  if (typing.resA != null && $("#res-a")) { $("#res-a").value = typing.resA; $("#res-b").value = typing.resB; }

  bindDetailActions(addr, p);
}

function bindDetailActions(addr, p) {
  $("#form-bet")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const a = readGoal("#bet-a"), b = readGoal("#bet-b");
    if (a == null || b == null) return;
    const btn = e.submitter;
    sendTx("Palpite", () => poolWrite(addr).placeBet(a, b, { value: p.entryFee }), btn);
  });

  $("#btn-close")?.addEventListener("click", (e) =>
    sendTx("Encerrar palpites", () => poolWrite(addr).closeBetting(), e.currentTarget)
  );

  $("#form-result")?.addEventListener("submit", (e) => {
    e.preventDefault();
    const a = readGoal("#res-a"), b = readGoal("#res-b");
    if (a == null || b == null) return;
    if (!confirm(`Confirmar placar oficial ${p.teamA} ${a} x ${b} ${p.teamB}? Isso não pode ser desfeito.`)) return;
    const factory = new ethers.Contract(CONFIG.factoryAddress, FACTORY_ABI, state.signer);
    sendTx("Resultado", () => factory.setResult(addr, a, b), e.submitter);
  });

  $("#btn-withdraw")?.addEventListener("click", (e) => sendTx("Saque", () => poolWrite(addr).withdraw(), e.currentTarget));
  $("#btn-refund")?.addEventListener("click", (e) => sendTx("Reembolso", () => poolWrite(addr).claimRefund(), e.currentTarget));
}

function readGoal(sel) {
  const v = Number($(sel).value);
  if (!Number.isInteger(v) || v < 0 || v > 255) {
    toast("Placar inválido (use números inteiros de 0 a 255).", "error");
    return null;
  }
  return v;
}

// ---------------------------------------------------------------------
// Carteira e transações
// ---------------------------------------------------------------------
const poolWrite = (addr) => new ethers.Contract(addr, POOL_ABI, state.signer);

async function ensureNetwork() {
  const current = parseInt(await window.ethereum.request({ method: "eth_chainId" }), 16);
  if (current === CONFIG.chainId) return;
  try {
    await window.ethereum.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CONFIG.chainIdHex }] });
  } catch (e) {
    if (e.code === 4902 && CONFIG.network === "localhost") {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: CONFIG.chainIdHex,
          chainName: CONFIG.chainName,
          rpcUrls: [CONFIG.rpcUrl],
          nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
        }],
      });
    } else {
      throw new Error(`Troque a rede da carteira para ${CONFIG.chainName}.`);
    }
  }
}

async function connect() {
  if (!window.ethereum) {
    toast(`Nenhuma carteira encontrada. Instale a <a href="https://metamask.io" target="_blank" rel="noopener">MetaMask</a>.`, "error", 8000);
    return;
  }
  try {
    await window.ethereum.request({ method: "eth_requestAccounts" });
    await ensureNetwork();
    await setAccountFromWallet();
  } catch (e) {
    toast(`Não foi possível conectar: ${esc(errMsg(e))}`, "error");
  }
}

async function setAccountFromWallet() {
  const browserProvider = new ethers.BrowserProvider(window.ethereum, "any");
  const accounts = await browserProvider.send("eth_accounts", []);
  if (!accounts.length) return disconnect();

  state.signer = await browserProvider.getSigner();
  state.account = await state.signer.getAddress();
  $("#account-addr").textContent = short(state.account);
  $("#account-box").classList.remove("hidden");
  $("#btn-connect").classList.add("hidden");
  await refreshBalance();
  await loadMyBets();
  renderPools();
  if (state.selected) renderDetail();
}

function disconnect() {
  state.account = null;
  state.signer = null;
  state.myBets.clear();
  $("#account-box").classList.add("hidden");
  $("#btn-connect").classList.remove("hidden");
  renderPools();
  if (state.selected) renderDetail();
}

/** Envia uma transação mostrando o andamento ao usuário. */
async function sendTx(label, fn, button) {
  if (!state.signer) {
    toast("Conecte a carteira primeiro.", "error");
    return null;
  }
  const original = button?.textContent;
  if (button) { button.disabled = true; button.textContent = "Confirme na carteira…"; }
  try {
    await ensureNetwork();
    const tx = await fn();
    if (button) button.textContent = "Aguardando bloco…";
    const link = txLink(tx.hash);
    toast(`${label}: transação enviada${link ? ` · <a href="${link}" target="_blank" rel="noopener">ver ↗</a>` : ""}`, "", 6000);
    const receipt = await tx.wait();
    toast(`${label}: confirmado ✔`, "success");
    refreshBalance();
    return receipt;
  } catch (e) {
    console.error(e);
    toast(`${label}: ${esc(errMsg(e))}`, "error", 9000);
    return null;
  } finally {
    if (button && button.isConnected) { button.disabled = false; button.textContent = original; }
  }
}

// ---------------------------------------------------------------------
// Criar bolão
// ---------------------------------------------------------------------
function toLocalInput(tsSeconds) {
  const d = new Date(tsSeconds * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function openNewModal() {
  if (!state.account) {
    toast("Conecte a carteira para criar um bolão.", "error");
    return;
  }
  const form = $("#form-new");
  form.deadline.value = toLocalInput(nowChain() + 3600);
  $("#modal-new").classList.remove("hidden");
  form.description.focus();
}

async function submitNewPool(e) {
  e.preventDefault();
  const form = e.target;
  const deadline = Math.floor(new Date(form.deadline.value).getTime() / 1000);
  if (!deadline || deadline <= nowChain() + 30) {
    toast("O prazo precisa estar no futuro.", "error");
    return;
  }
  let fee;
  try {
    fee = ethers.parseEther(String(form.entryFee.value));
    if (fee <= 0n) throw new Error();
  } catch {
    toast("Valor de entrada inválido.", "error");
    return;
  }

  const factory = new ethers.Contract(CONFIG.factoryAddress, FACTORY_ABI, state.signer);
  const receipt = await sendTx(
    "Criar bolão",
    () => factory.createPool(form.description.value.trim(), form.teamA.value.trim(), form.teamB.value.trim(), fee, deadline),
    e.submitter
  );
  if (!receipt) return;

  // Lê o endereço do novo Pool no evento PoolCreated do recibo
  const created = receipt.logs
    .map((log) => { try { return factory.interface.parseLog(log); } catch { return null; } })
    .find((ev) => ev && ev.name === "PoolCreated");
  form.reset();
  form.entryFee.value = "0.001";
  $("#modal-new").classList.add("hidden");
  if (created) {
    const addr = created.args.pool;
    await refreshPool(addr, { flash: true });
    subscribePool(addr);
    openPool(addr);
  }
}

// ---------------------------------------------------------------------
// Inicialização
// ---------------------------------------------------------------------
function bindUi() {
  $("#btn-connect").addEventListener("click", connect);
  $("#btn-new").addEventListener("click", openNewModal);
  $("#form-new").addEventListener("submit", submitNewPool);

  document.querySelectorAll("[data-preset]").forEach((b) =>
    b.addEventListener("click", () => {
      $("#form-new").deadline.value = toLocalInput(nowChain() + Number(b.dataset.preset) * 60);
    })
  );

  $("#tabs").addEventListener("click", (e) => {
    const t = e.target.closest(".tab");
    if (!t) return;
    document.querySelectorAll(".tab").forEach((x) => x.classList.toggle("active", x === t));
    state.filter = t.dataset.filter;
    renderPools();
  });

  $("#pools").addEventListener("click", (e) => {
    const card = e.target.closest(".card");
    if (card) openPool(card.dataset.addr);
  });

  document.querySelectorAll(".modal").forEach((m) =>
    m.addEventListener("click", (e) => {
      if (e.target === m || e.target.hasAttribute("data-close")) {
        m.classList.add("hidden");
        if (m.id === "modal-pool") state.selected = null;
      }
    })
  );
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
    state.selected = null;
  });

  if (window.ethereum) {
    window.ethereum.on?.("accountsChanged", () => setAccountFromWallet().catch(console.error));
    window.ethereum.on?.("chainChanged", () => window.location.reload());
  }
}

async function init() {
  $("#network-badge").textContent = CONFIG.chainName || "—";
  if (CONFIG.factoryAddress) {
    const link = $("#factory-link");
    link.textContent = short(CONFIG.factoryAddress);
    link.title = CONFIG.factoryAddress;
    if (addrLink(CONFIG.factoryAddress)) link.href = addrLink(CONFIG.factoryAddress);
  }
  bindUi();
  await loadPools();
  listenFactory();
  listenBlocks();
  setInterval(tick, 1000);

  // Reconecta automaticamente se a carteira já autorizou este site antes
  if (window.ethereum) {
    const accounts = await window.ethereum.request({ method: "eth_accounts" }).catch(() => []);
    if (accounts.length) {
      const chain = parseInt(await window.ethereum.request({ method: "eth_chainId" }), 16);
      if (chain === CONFIG.chainId) setAccountFromWallet().catch(console.error);
    }
  }
}

init();
