// UI di cassa. La comunicazione con la stampante passa SEMPRE per window.cassa
// (IPC -> main process), così evitiamo il blocco CORS della fpmate.cgi.

const $ = (id) => document.getElementById(id);
let cart = [];
let payments = []; // pagamenti parziali già aggiunti
let config = {};

const eur = (n) =>
  "€ " + Number(n).toFixed(2).replace(".", ",");

function render() {
  const rows = $("rows");
  rows.innerHTML = "";
  cart.forEach((it, i) => {
    const tr = document.createElement("tr");
    tr.innerHTML =
      `<td>${it.quantity}</td>` +
      `<td class="d"></td>` +
      `<td class="num">${eur(it.unitPrice)}</td>` +
      `<td class="num">${eur(it.quantity * it.unitPrice)}</td>` +
      `<td><span class="x" data-i="${i}">✕</span></td>`;
    tr.querySelector(".d").textContent = it.description;
    rows.appendChild(tr);
  });
  $("empty").style.display = cart.length ? "none" : "block";
  const total = cart.reduce((s, it) => s + it.quantity * it.unitPrice, 0);
  $("total").textContent = eur(total);
  renderPayments();
}

const errText = (res) => "❌ " + (res.message || "Errore sconosciuto");
const errMsg = (err) => String((err && err.message) || err).replace(/^.*Error: /, "");

function showMsg(text, ok) {
  const m = $("msg");
  m.textContent = text;
  m.className = "msg " + (ok ? "ok" : "err");
}

// ---- Articoli ----
$("add").addEventListener("click", () => {
  const description = $("desc").value.trim().toUpperCase();
  const unitPrice = parseFloat($("price").value);
  const quantity = parseInt($("qty").value, 10);
  const department = parseInt($("dept").value, 10);
  if (!description) return showMsg("Inserisci una descrizione.", false);
  if (!(unitPrice > 0)) return showMsg("Prezzo non valido.", false);
  if (!(quantity > 0)) return showMsg("Quantità non valida.", false);
  cart.push({ description, unitPrice, quantity, department: department || 1 });
  $("desc").value = "";
  $("price").value = "";
  $("qty").value = "1";
  $("msg").className = "msg";
  $("desc").focus();
  render();
});

$("desc").addEventListener("keydown", (e) => { if (e.key === "Enter") $("price").focus(); });
$("price").addEventListener("keydown", (e) => { if (e.key === "Enter") $("add").click(); });

$("rows").addEventListener("click", (e) => {
  const i = e.target.getAttribute("data-i");
  if (i !== null) { cart.splice(+i, 1); render(); }
});

$("clear").addEventListener("click", () => { cart = []; resetPayments(); resetReceipt(); $("msg").className = "msg"; render(); });

// ---- Pagamento ----
// Nomi mostrati in cassa; tipi, indici e regole stanno in src/fpmate-xml.js.
const PAY_KINDS = {
  cash: { name: "Contanti", choice: "Voce contanti", from: 0, to: 5 },
  card: { name: "Carta / elettronico", choice: "Carta", from: 1, to: 10 },
  ticket: { name: "Ticket singolo", choice: "Ticket", from: 1, to: 10 },
  tickets: { name: "Ticket multipli", qty: true },
  cheque: { name: "Assegni" },
  unpaid: { name: "Non riscosso (beni e servizi)" },
  unpaidGoods: { name: "Non riscosso (solo beni)" },
  unpaidServices: { name: "Non riscosso (solo servizi)" },
  invoice: { name: "Segue fattura", exclusive: true },
  ssn: { name: "Non riscosso SSN (farmacie)", exclusive: true },
  discount: { name: "Sconto a pagare" },
  multiuse: { name: "Buono multiuso" },
};
const DEFAULT_NAMES = { cash: "CONTANTI", card: "CARTA", ticket: "TICKET" };

const customName = (kind, index) => ((config.payNames || {})[kind] || {})[index];

function indexName(kind, index) {
  if (kind === "cash" && index === 0) return DEFAULT_NAMES.cash;
  return customName(kind, index) || `${DEFAULT_NAMES[kind]} ${index}`;
}

Object.entries(PAY_KINDS).forEach(([k, d]) => $("payKind").add(new Option(d.name, k)));

function selectKind(kind) {
  const d = PAY_KINDS[kind];
  $("payKind").value = kind;
  document.querySelectorAll(".pay button").forEach((x) =>
    x.classList.toggle("on", x.getAttribute("data-pay") === kind));
  $("payIdx").innerHTML = "";
  if (d.choice) for (let i = d.from; i <= d.to; i++) $("payIdx").add(new Option(indexName(kind, i), i));
  $("payIdxBox").classList.toggle("hidden", !d.choice && !d.qty);
  $("payIdx").classList.toggle("hidden", !d.choice);
  $("payQty").classList.toggle("hidden", !d.qty);
  $("payIdxLbl").textContent = d.qty ? "Numero di ticket" : d.choice || "";
  $("payAmtBox").classList.toggle("hidden", !!d.exclusive);
  $("payAdd").classList.toggle("hidden", !!d.exclusive);
  $("payAmtLbl").textContent = kind === "cash" ? "Ricevuti €" : d.qty ? "Valore di un ticket €" : "Importo €";
  $("payQty").value = "1";
  $("payAmt").value = "";
  renderPayments();
}

function currentPayment() {
  const kind = $("payKind").value;
  const d = PAY_KINDS[kind];
  const p = { kind };
  if (d.choice) {
    p.index = +$("payIdx").value;
    p.description = customName(kind, p.index);
  }
  if (d.qty) p.index = +$("payQty").value;
  if (!d.exclusive && $("payAmt").value !== "") p.amount = +$("payAmt").value;
  return p;
}

const cents = (n) => Math.round(n * 100);
const cartCents = () => cart.reduce((c, it) => c + it.quantity * cents(it.unitPrice), 0);
const payCents = (p) => cents(p.amount || 0) * (p.kind === "tickets" ? p.index : 1);
const leftCents = () => cartCents() - payments.reduce((c, p) => c + payCents(p), 0);

function renderPayments() {
  const rows = $("payRows");
  rows.innerHTML = "";
  payments.forEach((p, i) => {
    const d = PAY_KINDS[p.kind];
    const tr = document.createElement("tr");
    tr.innerHTML = `<td class="d"></td><td class="num">${eur(payCents(p) / 100)}</td><td><span class="x" data-i="${i}">✕</span></td>`;
    tr.querySelector(".d").textContent =
      d.choice ? indexName(p.kind, p.index) : d.qty ? `${p.index} × ticket da ${eur(p.amount)}` : d.name;
    rows.appendChild(tr);
  });
  const left = leftCents();
  const cur = currentPayment();
  const after = left - (cur.amount === undefined ? left : payCents(cur));
  let label = "Da pagare", value = left;
  if (left < 0) label = "Pagamenti oltre il totale", value = -left;
  else if (after > 0) label = "Mancano", value = after;
  else if (after < 0) label = cur.kind === "cash" ? "Resto" : "Oltre il totale", value = -after;
  $("payInfoLbl").textContent = label;
  $("payInfo").textContent = eur(value / 100);
}

function resetPayments() {
  payments = [];
  selectKind("cash");
}

document.querySelectorAll(".pay button").forEach((b) =>
  b.addEventListener("click", () => selectKind(b.getAttribute("data-pay"))));
$("payKind").addEventListener("change", () => selectKind($("payKind").value));
["payAmt", "payQty", "payIdx"].forEach((id) => $(id).addEventListener("input", renderPayments));

$("payAdd").addEventListener("click", () => {
  const p = currentPayment();
  if (!(p.amount > 0)) return showMsg("Inserisci l'importo del pagamento parziale.", false);
  if (p.kind === "tickets" && !(Number.isInteger(p.index) && p.index >= 1 && p.index <= 99))
    return showMsg("Il numero di ticket va da 1 a 99.", false);
  if (payCents(p) >= leftCents())
    return showMsg("Questo importo copre già tutto: premi direttamente «Stampa».", false);
  payments.push(p);
  $("msg").className = "msg";
  selectKind(p.kind);
});

$("payRows").addEventListener("click", (e) => {
  const i = e.target.getAttribute("data-i");
  if (i !== null) { payments.splice(+i, 1); renderPayments(); }
});

// ---- Scontrino Smart ----
function syncReceipt() {
  $("rcptEmailBox").classList.toggle("hidden", $("rcptMode").value === "paper");
}
// L'e-mail è del singolo cliente: non deve restare per lo scontrino successivo.
function resetReceipt() {
  $("rcptMode").value = "paper";
  $("rcptEmail").value = "";
  syncReceipt();
}
$("rcptMode").addEventListener("change", syncReceipt);

// ---- Stampa ----
$("print").addEventListener("click", async () => {
  if (!cart.length) return showMsg("Lo scontrino è vuoto.", false);
  const receipt = { mode: $("rcptMode").value, email: $("rcptEmail").value.trim() };
  if (receipt.mode !== "paper" && !$("rcptEmail").checkValidity())
    return showMsg("Inserisci l'e-mail del cliente.", false);
  const cur = currentPayment();
  const change = cur.kind === "cash" && cur.amount ? payCents(cur) - leftCents() : 0;
  $("print").disabled = true;
  showMsg("Invio alla stampante…", true);
  try {
    const res = await window.cassa.printReceipt({ items: cart, payments: [...payments, currentPayment()], receipt });
    if (res.success) {
      showMsg(`✅ Documento emesso${res.receiptNumber ? " (n. " + res.receiptNumber + ")" : ""}.${change > 0 ? " Resto: " + eur(change / 100) : ""}`, true);
      cart = [];
      resetPayments();
      resetReceipt();
      render();
    } else {
      showMsg(errText(res), false);
      console.error("Risposta stampante:", res.raw);
    }
  } catch (err) {
    showMsg("❌ " + errMsg(err), false);
  } finally {
    $("print").disabled = false;
  }
});

$("zreport").addEventListener("click", async () => {
  if (!confirm("Eseguire la chiusura giornaliera Z?")) return;
  $("zreport").disabled = true;
  showMsg("Chiusura Z in corso…", true);
  try {
    const res = await window.cassa.dailyClose();
    showMsg(res.success ? `✅ Chiusura Z eseguita${res.zRepNumber ? " (n. " + res.zRepNumber + ")" : ""}.` : errText(res), res.success);
  } catch (err) {
    showMsg("❌ " + errMsg(err), false);
  } finally {
    $("zreport").disabled = false;
  }
});

// ---- Configurazione ----
async function loadCfg() {
  const cfg = await window.cassa.getConfig();
  config = cfg;
  selectKind($("payKind").value);
  $("ip").value = cfg.ip || "";
  $("operator").value = cfg.operator || "1";
  $("timeout").value = cfg.timeoutMs || 10000;
  $("https").value = String(!!cfg.https && window.cassa.platform !== "android");
  $("devid").value = cfg.devid || "local_printer";
  $("connTxt").textContent = cfg.ip || "non configurata";
  $("dot").style.background = cfg.ip ? "var(--ok)" : "var(--muted)";
}

$("saveCfg").addEventListener("click", async () => {
  const cfg = {
    ...config,
    ip: $("ip").value.trim(),
    operator: $("operator").value.trim() || "1",
    timeoutMs: parseInt($("timeout").value, 10) || 10000,
    https: $("https").value === "true",
    devid: $("devid").value.trim() || "local_printer",
  };
  await window.cassa.setConfig(cfg);
  await loadCfg();
  showMsg("✅ Configurazione salvata.", true);
});

resetPayments();
loadCfg();
render();

// Su Android i certificati autofirmati della stampante vengono rifiutati: solo HTTP.
if (window.cassa.platform === "android") {
  $("https").value = "false";
  $("https").disabled = true;
}

// ===================== SCHEDE =====================
document.querySelectorAll(".tab").forEach((t) => {
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach((x) => x.classList.remove("on"));
    t.classList.add("on");
    const v = t.getAttribute("data-view");
    $("view-cassa").classList.toggle("hidden", v !== "cassa");
    $("view-config").classList.toggle("hidden", v !== "config");
  });
});

// ===================== CONFIGURAZIONE =====================
function cfgShow(text, ok) {
  const m = $("cfgMsg");
  m.textContent = text;
  m.className = "msg " + (ok ? "ok" : "err");
}

// Raccoglie il payload per ciascun tipo di comando dai campi del form.
function cfgPayload(kind, btn) {
  switch (kind) {
    case "header":
      return { lines: [...document.querySelectorAll(".hdr")].map((i) => i.value), commit: true };
    case "header:read":
      return { number: +$("hdrReadLine").value };
    case "department":
      return {
        number: +$("depN").value,
        description: $("depDesc").value.trim().toUpperCase(),
        vatGroup: +$("depVat").value,
        salesType: $("depType").value,
      };
    case "department:read":
      return { number: +$("depN").value };
    case "vat":
      return { group: +$("vatG").value, rate: parseFloat($("vatR").value) };
    case "vat:read":
      return { group: +$("vatG").value };
    case "card":
      return { index: +$("cardIdx").value, description: $("cardDesc").value.trim().toUpperCase() };
    case "ticket":
      return {
        index: +$("tickIdx").value,
        description: $("tickDesc").value.trim().toUpperCase(),
        value: parseFloat($("tickVal").value) || 0,
      };
    case "cash":
      return { index: +$("cashIdx").value, description: $("cashDesc").value.trim().toUpperCase() };
    case "payments:read": {
      const sub = btn.getAttribute("data-sub");
      const idx = sub === "card" ? +$("cardIdx").value
        : sub === "ticket" ? +$("tickIdx").value : +$("cashIdx").value;
      return { subkind: sub, index: idx };
    }
    case "operator":
      return {
        number: +$("opN").value,
        description: $("opDesc").value.trim().toUpperCase(),
        password: +$("opPsw").value,
        commission: parseFloat($("opComm").value) || 0,
      };
    case "operator:read":
      return { number: +$("opN").value };
    case "datetime": {
      // <input type=date> -> "YYYY-MM-DD" ; <input type=time> -> "HH:MM"
      const [Y, M, D] = ($("dtDate").value || "").split("-");
      const [h, m] = ($("dtTime").value || "").split(":");
      if (!Y || !h) throw new Error("Imposta data e ora");
      return { day: +D, month: +M, year: +Y % 100, hour: +h, minute: +m };
    }
    case "datetime:read":
      return {};
    case "flag":
      return { number: +$("flagN").value, value: +$("flagVal").value };
    case "flag:read":
      return { number: +$("flagN").value };
    default:
      return {};
  }
}

// Popola la tendina dei flag comuni e sincronizza con il numero.
(async () => {
  const flags = await window.cassa.getFlags();
  const sel = $("flagSel");
  Object.entries(flags).forEach(([n, label]) => {
    const o = document.createElement("option");
    o.value = n;
    o.textContent = `${String(n).padStart(2, "0")} — ${label}`;
    sel.appendChild(o);
  });
  sel.value = "4";
  sel.addEventListener("change", () => { $("flagN").value = sel.value; });
})();

document.querySelectorAll("[data-build]").forEach((btn) => {
  btn.addEventListener("click", async () => {
    const kind = btn.getAttribute("data-build");
    try {
      const xml = await window.cassa.buildConfig(kind, cfgPayload(kind, btn));
      $("cfgXml").value = xml;
      const isRead = kind.includes("read");
      cfgShow(isRead
        ? "🔎 XML di lettura pronto. Premi «Invia» per interrogare la stampante."
        : "✏️ XML generato. Controlla/modifica a destra, poi premi «Invia».", true);
    } catch (err) {
      cfgShow("❌ " + errMsg(err), false);
    }
  });
});

$("cfgSend").addEventListener("click", async () => {
  const xml = $("cfgXml").value.trim();
  if (!xml) return cfgShow("Genera prima un XML.", false);
  $("cfgSend").disabled = true;
  cfgShow("Invio alla stampante…", true);
  try {
    const res = await window.cassa.sendConfig(xml);
    const decoded = res.decoded ? "📖 " + res.decoded + "\n\n" : "";
    $("cfgResp").textContent = decoded + (res.raw || "(nessuna risposta)");
    if (res.success) cfgShow(res.decoded ? "✅ " + res.decoded : "✅ Comando eseguito dalla stampante.", true);
    else cfgShow(errText(res), false);
  } catch (err) {
    cfgShow("❌ " + errMsg(err), false);
  } finally {
    $("cfgSend").disabled = false;
  }
});

// ---- Nomi dei pagamenti: letti dalla stampante e usati in cassa e sullo scontrino ----
$("payNames").addEventListener("click", async () => {
  const btn = $("payNames");
  btn.disabled = true;
  const names = { cash: {}, card: {}, ticket: {} };
  try {
    for (const [subkind, to] of [["cash", 5], ["card", 10], ["ticket", 10]]) {
      for (let index = 1; index <= to; index++) {
        cfgShow(`Lettura nomi: ${PAY_KINDS[subkind].name} ${index}/${to}…`, true);
        const res = await window.cassa.sendConfig(
          await window.cassa.buildConfig("payments:read", { subkind, index }));
        if (!res.success) return cfgShow(errText(res), false);
        const name = (res.responseData || "").slice(2, 22).trim(); // N[2] DESC[20]
        if (name) names[subkind][index] = name;
      }
    }
    await window.cassa.setConfig({ ...config, payNames: names });
    await loadCfg();
    cfgShow("✅ Nomi importati: ora li trovi in cassa.", true);
  } catch (err) {
    cfgShow("❌ " + errMsg(err), false);
  } finally {
    btn.disabled = false;
  }
});
