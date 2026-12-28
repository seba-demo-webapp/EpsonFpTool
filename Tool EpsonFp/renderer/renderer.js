// UI di cassa. La comunicazione con la stampante passa SEMPRE per window.cassa
// (IPC -> main process), così evitiamo il blocco CORS della fpmate.cgi.

const $ = (id) => document.getElementById(id);
let cart = [];
let payments = []; // pagamenti parziali già aggiunti
let config = {};
let presets; // disposizioni di fabbrica della comanda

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

// ---- Articoli rapidi ----
const SAMPLE_ITEMS = [
  ["CAFFE", 1.2, 1], ["CORNETTO", 1.5, 1], ["ACQUA", 1, 1], ["BIRRA", 4.5, 1],
  ["MARGHERITA", 7, 2], ["LASAGNE", 9, 2], ["TIRAMISU", 5, 2], ["PROVA 1 CENT", 0.01, 1],
].map(([description, unitPrice, department]) => ({ description, unitPrice, department }));
const quickItems = () => config.quickItems || SAMPLE_ITEMS;

function renderQuick() {
  $("quick").innerHTML = "";
  quickItems().forEach((q) => {
    const b = document.createElement("button");
    b.className = "sec";
    b.textContent = `${q.description} ${eur(q.unitPrice)}`;
    b.title = `Reparto ${q.department}`;
    b.addEventListener("click", () => {
      const same = cart.find((it) =>
        it.description === q.description && it.unitPrice === q.unitPrice && it.department === q.department);
      if (same) same.quantity++;
      else cart.push({ ...q, quantity: 1 });
      $("msg").className = "msg";
      render();
    });
    $("quick").appendChild(b);
  });
}

$("quickEdit").addEventListener("click", () => {
  $("quickTxt").value = quickItems().map((q) => `${q.description}; ${q.unitPrice.toFixed(2)}; ${q.department}`).join("\n");
  $("quickBox").classList.toggle("hidden");
});

$("quickSave").addEventListener("click", async () => {
  const items = [];
  for (const line of $("quickTxt").value.split("\n").filter((l) => l.trim())) {
    const [d, p, r] = line.split(";").map((x) => x.trim());
    const unitPrice = Number((p || "").replace(",", "."));
    const department = Number(r || 1);
    if (!d || !(unitPrice > 0) || !Number.isInteger(department) || department < 1 || department > 99)
      return showMsg(`Articolo rapido non valido: «${line.trim()}»`, false);
    items.push({ description: d.toUpperCase(), unitPrice, department });
  }
  await window.cassa.setConfig({ ...config, quickItems: items.length ? items : undefined });
  await loadCfg();
  $("quickBox").classList.add("hidden");
  showMsg("✅ Articoli rapidi salvati.", true);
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
  presets = presets || await window.cassa.kitchenLayouts();
  config = cfg;
  selectKind($("payKind").value);
  renderQuick();
  renderPrinters();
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
    $("view-kitchen").classList.toggle("hidden", v !== "kitchen");
    $("view-creator").classList.toggle("hidden", v !== "creator");
    if (v === "creator") renderCreatorPreview();
    if (v === "kitchen") renderPreview();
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

// ===================== COMANDE (ESC/POS ed ePOS-Print XML) =====================
const DEFAULT_PRINTERS = [{ name: "Cucina", ip: "", port: 9100, departments: "", columns: 48 }];
const printers = () => config.printers || DEFAULT_PRINTERS;
const PRINTER_FIELDS = [["name", "Nome"], ["ip", "Indirizzo IP"], ["port", "Porta"], ["departments", "Reparti (vuoto = tutti)"], ["columns", "Colonne"]];
const ESC_KINDS = {
  menu: "Comanda composta qui", order: "Comanda dallo scontrino", test: "Prova stampa", styles: "Stili di testo", chars: "Accenti ed euro",
  codes: "Codice a barre e QR", columns: "Righello colonne", drawer: "Apri cassetto",
  cuts: "Tagli: confronto (4 scontrini)",
  cut0: "Taglio: GS V 0 totale", cut1: "Taglio: GS V 1 parziale", cut1raw: "Taglio: GS V 1 senza avanzamento",
  cut65: "Taglio: GS V 65 avanza + totale", cut66: "Taglio: GS V 66 avanza + parziale",
  cut66n: "Taglio: GS V 66 con avanzamento extra", cut98: "Taglio: GS V 98 prenotato",
  cut104: "Taglio: GS V 104 e riavvolge", cutm: "Taglio: ESC m obsoleto", cuti: "Taglio: ESC i obsoleto",
};
const EPOS_KINDS = {
  menu: "Comanda composta qui", order: "Comanda dallo scontrino", test: "Prova stampa", styles: "Stili di testo", chars: "Accenti ed euro",
  codes: "Codice a barre e QR", columns: "Righello colonne", drawer: "Apri cassetto",
  cuts: "Tagli: confronto (2 scontrini)", cutfeed: "Taglio: feed (avanza e taglia)",
  cutnofeed: "Taglio: no_feed senza avanzamento", cutreserve: "Taglio: reserve (prenotato)",
  command: "ESC/POS dentro l'XML", error: "Errore voluto (SchemaError)",
};
const isEpos = () => $("escProto").value === "epos";
const isXml = (source) => /^\s*</.test(source);
const templates = () => config.templates || {};

function renderKinds(selected = "menu") {
  $("escKind").innerHTML = "";
  Object.entries(isEpos() ? EPOS_KINDS : ESC_KINDS).forEach(([k, name]) => $("escKind").add(new Option(name, k)));
  Object.keys(templates()).filter((name) => typeof templates()[name] !== "string" || isXml(templates()[name]) === isEpos()).forEach((name) => $("escKind").add(new Option("★ " + name, "tpl:" + name)));
  $("escKind").value = selected;
  if ($("escKind").selectedIndex < 0) $("escKind").value = "menu";
}

// Comandi inseribili nel punto del cursore.
const PALETTE = [
  ["Testo", '"TESTO" 0A'], ["Riga vuota", "0A"], ["Reset", "1B 40 ; ESC @"],
  ["Sinistra", "1B 61 00 ; ESC a 0"], ["Centro", "1B 61 01 ; ESC a 1"], ["Destra", "1B 61 02 ; ESC a 2"],
  ["Grassetto sì", "1B 45 01 ; ESC E 1"], ["Grassetto no", "1B 45 00 ; ESC E 0"],
  ["Sottol. sì", "1B 2D 01 ; ESC - 1"], ["Sottol. no", "1B 2D 00 ; ESC - 0"],
  ["Negativo sì", "1D 42 01 ; GS B 1"], ["Negativo no", "1D 42 00 ; GS B 0"],
  ["Normale", "1D 21 00 ; GS ! 1x1"], ["Doppio", "1D 21 11 ; GS ! 2x2"],
  ["Avanza", "1B 64 04 ; ESC d 4"],
  ["Taglio parziale", "1D 56 42 00 ; GS V 66 0"], ["Taglio totale", "1D 56 41 00 ; GS V 65 0"],
];
const EPOS_PALETTE = [
  ["Testo", "<text>TESTO&#10;</text>"], ["Riga vuota", '<feed line="1" />'],
  ["Sinistra", '<text align="left" />'], ["Centro", '<text align="center" />'], ["Destra", '<text align="right" />'],
  ["Grassetto sì", '<text em="true" />'], ["Grassetto no", '<text em="false" />'],
  ["Sottol. sì", '<text ul="true" />'], ["Sottol. no", '<text ul="false" />'],
  ["Negativo sì", '<text reverse="true" />'], ["Negativo no", '<text reverse="false" />'],
  ["Normale", '<text width="1" height="1" />'], ["Doppio", '<text width="2" height="2" />'],
  ["Avanza", '<feed line="4" />'], ["Avanza e taglia", '<cut type="feed" />'], ["Taglia subito", '<cut type="no_feed" />'],
];

function insertCommand(code) {
  const t = $("escSrc");
  if (isEpos() && !t.value.trim())
    t.value = '<epos-print xmlns="http://www.epson-pos.com/schemas/2011/03/epos-print">\n</epos-print>';
  // Inserisce una riga intera dopo quella del cursore.
  const at = t.value.indexOf("\n", t.selectionEnd);
  let pos = at < 0 ? t.value.length : at;
  if (isEpos()) { // sempre dentro <epos-print>
    const end = t.value.lastIndexOf("</epos-print>");
    if (end > 0) pos = Math.min(pos, t.value.slice(0, end).trimEnd().length);
    code = "  " + code;
  }
  const add = (pos && t.value[pos - 1] !== "\n" ? "\n" : "") + code;
  t.setRangeText(add, pos, pos, "end");
  renderPreview();
}

const PLACEHOLDER = {
  escpos: "Premi «Genera», oppure scrivi: byte esadecimali, \"testo\" tra virgolette, ; commento",
  epos: "Premi «Genera», oppure scrivi un documento <epos-print>",
};
function renderProto() {
  $("escSrc").placeholder = PLACEHOLDER[$("escProto").value];
  $("escPalette").innerHTML = "";
  (isEpos() ? EPOS_PALETTE : PALETTE).forEach(([name, code]) => {
    const b = document.createElement("button");
    b.className = "sec";
    b.textContent = name;
    b.addEventListener("click", () => insertCommand(code));
    $("escPalette").appendChild(b);
  });
}
renderProto();

// Ogni protocollo conserva il proprio testo.
const drafts = { escpos: { text: "" }, epos: { text: "" } };
$("escProto").addEventListener("change", () => {
  const composed = isComposed();
  drafts[isEpos() ? "escpos" : "epos"] = { text: $("escSrc").value, composed };
  const next = drafts[$("escProto").value];
  $("escSrc").value = next.text;
  if (next.composed) { composedSrc = next.text; $("escKind").value = "menu"; }
  renderKinds($("escKind").value);
  renderProto();
  renderPreview();
  $("escMsg").className = "msg";
  $("escResp").textContent = "—";
  if (next.composed || (composed && !next.text.trim())) composerChanged();
});

async function renderPreview() {
  const source = $("escSrc").value;
  let rows;
  try {
    rows = source.trim() ? await window.cassa.kitchenPreview(source) : [];
  } catch (err) {
    rows = [{ align: 0, note: "⚠️ " + errMsg(err) }];
  }
  if (source !== $("escSrc").value) return; // nel frattempo il testo è cambiato
  drawPaper($("escPaper"), rows, printers()[+$("escPrn").value]);
}

function drawPaper(paper, rows, prn) {
  paper.innerHTML = "";
  const cols = (prn && prn.columns) || 48;
  // Il carattere si riduce finché ci stanno tutte le colonne della stampante.
  paper.style.fontSize = "13px";
  const probe = document.createElement("span");
  probe.textContent = "0".repeat(100);
  paper.appendChild(probe);
  const charWidth = probe.getBoundingClientRect().width / 100;
  probe.remove();
  const room = paper.parentElement.clientWidth - 2 * parseFloat(getComputedStyle(paper.parentElement).paddingLeft) - 26;
  if (charWidth && room > 0) paper.style.fontSize = Math.min(13, (13 * room) / (cols * charWidth)) + "px";
  paper.style.width = `calc(${cols}ch + 26px)`;
  rows.forEach((r) => {
    const line = document.createElement("div");
    line.style.textAlign = ["left", "center", "right"][r.align] || "left";
    if (r.note) {
      line.className = "note";
      line.textContent = r.note;
    } else r.spans.forEach((s) => {
      const el = document.createElement("span");
      el.textContent = s.text;
      el.style.fontWeight = s.bold ? "700" : "400";
      if (s.underline) el.style.textDecoration = "underline";
      if (s.invert) { el.style.background = "#000"; el.style.color = "#fff"; }
      el.style.fontSize = s.w + "em";
      if (s.h !== s.w) { // scala solo in altezza e riserva lo spazio in più (o in meno)
        el.style.transform = `scaleY(${s.h / s.w})`;
        el.style.marginBottom = 1.35 * (s.h / s.w - 1) + "em";
      }
      line.appendChild(el);
    });
    paper.appendChild(line);
  });
}
$("escSrc").addEventListener("input", renderPreview);
$("escPrn").addEventListener("change", () => { renderPreview(); if (isComposed()) composerChanged(); });

$("tplSave").addEventListener("click", () => escRun($("tplSave"), escShow, async () => {
  if ($("escKind").value === "menu" && !$("escSrc").value.trim()) await buildSelected();
  if (!$("escSrc").value.trim()) throw new Error("Non c'è nulla da salvare");
  const composed = isComposed();
  const name = $("tplName").value.trim();
  if (!name) throw new Error("Scrivi il nome del modello");
  if (templates()[name] !== undefined && !confirm(`Sostituire il modello «${name}»?`)) return;
  await window.cassa.setConfig({ ...config, templates: { ...templates(), [name]: isComposed() ? composerState() : $("escSrc").value } });
  clearTimeout(composeTimer);
  await loadCfg();
  // Una comanda composta resta collegata ai campi e continua ad aggiornarsi.
  renderKinds(composed ? "menu" : "tpl:" + name);
  escShow(composed ? "✅ Comanda salvata: vale per entrambi i protocolli." : "✅ Modello salvato con i comandi modificati.", true);
}));

$("tplDel").addEventListener("click", () => escRun($("tplDel"), escShow, async () => {
  const kind = $("escKind").value;
  if (!kind.startsWith("tpl:")) throw new Error("Scegli in «Contenuto» un modello con la ★");
  if (!confirm(`Eliminare il modello «${kind.slice(4)}»?`)) return;
  const rest = { ...templates() };
  delete rest[kind.slice(4)];
  await window.cassa.setConfig({ ...config, templates: rest });
  await loadCfg();
  escShow("✅ Modello eliminato.", true);
}));

function escShow(text, ok) {
  $("escMsg").textContent = text;
  $("escMsg").className = "msg " + (ok ? "ok" : "err");
}

function addPrinterRow(p) {
  const box = document.createElement("div");
  box.className = "printer";
  const row = document.createElement("div");
  row.className = "row";
  row.style.flexWrap = "wrap";
  PRINTER_FIELDS.forEach(([key, title]) => {
    const cell = document.createElement("div");
    cell.style.minWidth = "110px";
    const label = document.createElement("label");
    label.textContent = title;
    const input = document.createElement("input");
    input.dataset.key = key;
    input.value = p[key] ?? "";
    cell.append(label, input);
    row.appendChild(cell);
  });
  const del = document.createElement("button");
  del.className = "danger";
  del.textContent = "Togli";
  del.style.marginTop = "8px";
  del.addEventListener("click", () => box.remove());
  box.append(row, del);
  $("printers").appendChild(box);
}

function renderPrinters() {
  renderKinds();
  renderDishes();
  renderLayouts();
  renderBlocks();
  renderCustom();
  $("printers").innerHTML = "";
  $("escPrn").innerHTML = "";
  $("crePrn").innerHTML = "";
  printers().forEach((p, i) => {
    addPrinterRow(p);
    $("escPrn").add(new Option(`${p.name} (${p.ip || "IP mancante"})`, i));
    $("crePrn").add(new Option(`${p.name} (${p.ip || "IP mancante"})`, i));
  });
}

$("prnAdd").addEventListener("click", () => addPrinterRow({ name: "Bar", ip: "", port: 9100, departments: "", columns: 48 }));

$("prnSave").addEventListener("click", async () => {
  const list = [...document.querySelectorAll(".printer")].map((box) => {
    const p = {};
    box.querySelectorAll("input").forEach((i) => { p[i.dataset.key] = i.value.trim(); });
    return { ...p, name: p.name || "Comande", port: parseInt(p.port, 10) || 9100, columns: parseInt(p.columns, 10) || 48 };
  });
  await window.cassa.setConfig({ ...config, printers: list });
  await loadCfg();
  escShow("✅ Stampanti salvate.", true);
});

function itemsFor(p) {
  const deps = String(p.departments || "").split(/\D+/).filter(Boolean).map(Number);
  return deps.length ? cart.filter((it) => deps.includes(it.department)) : cart;
}

// ---- Compositore della comanda ----
const SAMPLE_ORDER = `ANTIPASTI:
1 TAGLIERE SALUMI E FORMAGGI
2 BRUSCHETTE AL POMODORO
- SENZA AGLIO
SEGUE PRIMI
2 SPAGHETTI ALLE VONGOLE
1 LASAGNE ALLA BOLOGNESE
1 RISOTTO AI FUNGHI
! CELIACO: SENZA GLUTINE
SEGUE SECONDI
2 TAGLIATA DI MANZO
- 1 AL SANGUE, 1 MEDIA
1 FRITTURA DI CALAMARI
+ MAIONESE A PARTE
3 PATATE AL FORNO
SEGUE DOLCI
2 TIRAMISU
1 PANNA COTTA AI FRUTTI DI BOSCO`;
const ORDER_FIELDS = { ref: "ordRef", covers: "ordCovers", waiter: "ordWaiter", number: "ordNumber", text: "ordText", note: "ordNote", split: "ordSplit" };
const composerState = () => ({
  ...Object.fromEntries(Object.entries(ORDER_FIELDS).map(([k, id]) => [k, $(id).value])),
  blocks: copy(blocks()), custom: { ...customValues },
});
function setComposer(o) {
  Object.entries(ORDER_FIELDS).forEach(([k, id]) => { if (o[k] !== undefined) $(id).value = o[k]; });
  Object.assign(customValues, o.custom);
  // Il modello porta con sé la disposizione: non sostituirne una modificata e non salvata senza chiedere.
  if (o.blocks && !same(o.blocks, blocks()) && (isSavedLayout() ||
      confirm("Il modello usa un'altra disposizione. Sostituire quella attuale, che non hai salvato?"))) setBlocks(copy(o.blocks));
  renderCustom();
}
$("ordText").value = SAMPLE_ORDER;

// Ultimo testo generato dal compositore: se è ancora quello, segue le modifiche.
let composedSrc = null;
const isComposed = () => composedSrc !== null && $("escSrc").value === composedSrc;

let composeTimer;
const followsComposer = () => $("escKind").value === "menu" && (!$("escSrc").value.trim() || isComposed());
function composerChanged() {
  renderCreatorPreview();
  clearTimeout(composeTimer);
  composeTimer = setTimeout(async () => {
    if (!followsComposer()) return; // i comandi modificati a mano non si toccano
    try {
      await buildSelected();
      escShow("✏️ Comanda aggiornata.", true);
    } catch (err) {
      escShow("❌ " + errMsg(err), false);
    }
  }, 250);
}
Object.values(ORDER_FIELDS).forEach((id) => $(id).addEventListener("input", composerChanged));

function setOrderText(text, focus) {
  $("ordText").value = text;
  if (focus) {
    $("ordText").focus();
    $("ordText").setSelectionRange(text.length, text.length);
  }
  $("ordText").scrollTop = $("ordText").scrollHeight;
  composerChanged();
}
const appendLine = (line, focus) => {
  const old = $("ordText").value.trimEnd();
  setOrderText(old + (old ? "\n" : "") + line, focus);
};
document.querySelectorAll("[data-line]").forEach((b) => b.addEventListener("click", () => appendLine(b.dataset.line, true)));

function renderDishes() {
  $("ordDishes").innerHTML = "";
  quickItems().forEach((q) => {
    const b = document.createElement("button");
    b.className = "sec";
    b.textContent = q.description;
    b.addEventListener("click", () => {
      // Se è già l'ultima riga aumenta la quantità, altrimenti aggiunge il piatto.
      const lines = $("ordText").value.trimEnd().split("\n");
      const m = lines[lines.length - 1].match(/^(\d+) (.*)$/);
      if (m && m[2] === q.description) {
        lines[lines.length - 1] = `${Number(m[1]) + 1} ${m[2]}`;
        setOrderText(lines.join("\n"));
      } else appendLine("1 " + q.description);
    });
    $("ordDishes").appendChild(b);
  });
}

$("ordSample").addEventListener("click", () => {
  if (!$("ordText").value.trim() || $("ordText").value === SAMPLE_ORDER || confirm("Sostituire la comanda con l'esempio?")) setOrderText(SAMPLE_ORDER);
});
$("ordClear").addEventListener("click", () => { if (confirm("Svuotare i piatti?")) setOrderText(""); });
$("ordCart").addEventListener("click", () => {
  if (!cart.length) return escShow("❌ Lo scontrino in Cassa è vuoto.", false);
  if (!$("ordText").value.trim() || confirm("Sostituire i piatti con quelli dello scontrino?"))
    setOrderText(cart.map((it) => `${it.quantity} ${it.description}`).join("\n"));
});

const orderFor = (items) => ({
  ref: $("ordRef").value.trim(), note: $("ordNote").value.trim(), items,
  covers: $("ordCovers").value.trim(), waiter: $("ordWaiter").value.trim(), number: $("ordNumber").value.trim(),
  split: !!$("ordSplit").value, blocks: blocks(), custom: { ...customValues },
  time: new Date().toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" }).replace(",", ""),
});

// Esegue un'azione su una stampante tenendo spento il pulsante.
async function escRun(btn, show, action) {
  btn.disabled = true;
  try {
    await action();
  } catch (err) {
    show("❌ " + errMsg(err), false);
  } finally {
    btn.disabled = false;
  }
}

const selectedPrinter = () => {
  const p = printers()[+$("escPrn").value];
  if (!p) throw new Error("Aggiungi e salva una stampante");
  return p;
};

async function buildSelected() {
  const p = selectedPrinter();
  let kind = $("escKind").value;
  clearTimeout(composeTimer);
  const saved = kind.startsWith("tpl:") && templates()[kind.slice(4)];
  if (saved && typeof saved !== "string") {
    setComposer(saved);
    $("tplName").value = kind.slice(4);
    kind = $("escKind").value = "menu";
  }
  if (kind === "menu") {
    $("escSrc").value = await window.cassa.kitchenOrder(p, { ...orderFor(), text: $("ordText").value }, $("escProto").value);
    composedSrc = $("escSrc").value;
  } else if (kind === "order") {
    const items = itemsFor(p);
    if (!items.length) throw new Error("Nessun articolo per questa stampante: aggiungine in Cassa");
    $("escSrc").value = await window.cassa.kitchenOrder(p, orderFor(items), $("escProto").value);
  } else if (kind.startsWith("tpl:")) $("escSrc").value = templates()[kind.slice(4)];
  else $("escSrc").value = await window.cassa.kitchenExample(kind, p, $("escProto").value);
  await renderPreview();
}

$("escBuild").addEventListener("click", () => escRun($("escBuild"), escShow, async () => {
  await buildSelected();
  escShow("✏️ Comandi generati. Modificali se vuoi, poi premi «Invia».", true);
}));

const eposLog = (r) => [r.status && r.status.text, "→ RICHIESTA\n" + r.request, "← RISPOSTA\n" + (r.raw || "nessuna")].filter(Boolean).join("\n\n");

function describeStatus(s) {
  if (s.request) return eposLog({ status: s, request: s.request, raw: s.raw });
  const byte = (b, i) => `DLE EOT ${i + 1}: ` + (b === null ? "nessuna risposta" : `${b.toString(16).toUpperCase().padStart(2, "0")}  (${b.toString(2).padStart(8, "0")})`);
  return s.raw.map(byte).join("\n");
}

$("escStatus").addEventListener("click", () => escRun($("escStatus"), escShow, async () => {
  escShow("Lettura stato…", true);
  const s = await window.cassa.kitchenStatus(selectedPrinter(), $("escProto").value);
  $("escResp").textContent = describeStatus(s);
  if (!s.known) escShow("Collegata, ma non risponde ai comandi di stato.", false);
  else if (s.problems.length) escShow("❌ " + s.problems.join(", "), false);
  else escShow("✅ Pronta" + (s.warnings.length ? ": " + s.warnings.join(", ") : "."), true);
}));

$("escSend").addEventListener("click", () => escRun($("escSend"), escShow, async () => {
  escShow("Invio…", true);
  if ($("escSrc").value.trim() && isXml($("escSrc").value) !== isEpos())
    throw new Error("Il testo non è del protocollo scelto: premi «Genera»");
  const r = await window.cassa.kitchenSend(selectedPrinter(), $("escSrc").value);
  $("escResp").textContent = r.request ? eposLog(r) : (r.bytes ? `${r.bytes} byte inviati\n` : "") + (r.status ? describeStatus(r.status) : "");
  escShow((r.success && r.confirmed ? "✅ " : r.success ? "⚠️ " : "❌ ") + r.message, r.success);
}));

// Dalla cassa: ogni stampante riceve i suoi articoli; lo scontrino resta aperto.
$("orderSend").addEventListener("click", () => escRun($("orderSend"), showMsg, async () => {
  if (!cart.length) throw new Error("Lo scontrino è vuoto.");
  const jobs = printers().map((p) => ({ p, items: itemsFor(p) })).filter((j) => j.items.length);
  if (!jobs.length) throw new Error("Nessuna stampante comande per questi reparti.");
  showMsg("Invio comanda…", true);
  const results = await Promise.all(jobs.map(async ({ p, items }) => {
    try {
      const r = await window.cassa.kitchenSend(p, await window.cassa.kitchenOrder(p, orderFor(items)));
      return { ok: r.success, text: `${p.name}: ${r.message}` };
    } catch (err) {
      return { ok: false, text: `${p.name}: ${errMsg(err)}` };
    }
  }));
  const orphans = cart.filter((it) => !jobs.some((j) => j.items.includes(it)));
  if (orphans.length) results.push({ ok: false, text: "Senza stampante: " + orphans.map((it) => it.description).join(", ") });
  showMsg(results.map((r) => (r.ok ? "✅ " : "❌ ") + r.text).join("  "), results.every((r) => r.ok));
}));

// ===================== CREATOR: disposizione della comanda =====================
const copy = (x) => JSON.parse(JSON.stringify(x));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const blocks = () => config.blocks || presets.standard.blocks;
const layouts = () => config.layouts || {};
const allLayouts = () => [...Object.values(presets).map((p) => p.blocks), ...Object.values(layouts())];
const isSavedLayout = () => allLayouts().some((b) => same(b, blocks()));
const customValues = {};
let openBlock = -1;

const SIZE_NAMES = {
  "1x1": "Normale", "1x2": "Alto", "2x1": "Largo", "2x2": "Grande", "2x3": "Grande alto",
  "3x3": "Molto grande", "4x4": "Enorme",
};
const ALIGN_NAMES = { left: "A sinistra", center: "Al centro", right: "A destra" };
const FILL_NAMES = { none: "Sfondo bianco", invert: "Testo su nero", band: "Fascia nera intera" };
const DISH_PARTS = {
  title: ["Titolo prima portata", "{portata}"], dish: ["Piatti", "{qta} {piatto}"], note: ["Varianti (- e +)", "{variante}"],
  alert: ["Avvisi (!)", "{avviso}"], segue: ["SEGUE", "{portata}"],
};
const ADD_BLOCKS = [
  ["Tavolo", "{tavolo}"], ["Stampante", "{stampante}"], ["N. comanda", "Comanda {numero}"], ["Coperti", "Coperti {coperti}"],
  ["Cameriere", "Cam. {cameriere}"], ["Data", "{data}"], ["Ora", "{ora}"], ["Note", "NOTE: {note}"], ["Pezzi", "Pezzi: {pezzi}"],
  ["Uscita n.", "[USCITA {uscita} DI {uscite}]"], ["Segue / fine", "{segue}"], ["Testo libero", "TESTO"], ["Campo mio", "Zona: {zona}"],
  ["Linea", { kind: "sep", text: "-" }], ["Riga vuota", { kind: "blank" }], ["QR", { kind: "qr", text: "{tavolo}", align: "center" }],
];
const BUILT_IN = ["stampante", "tavolo", "numero", "coperti", "cameriere", "note", "data", "ora", "uscita", "uscite", "segue", "pezzi", "portata", "qta", "piatto", "variante", "avviso"];

function customNames() {
  const texts = blocks().flatMap((b) => (b.kind === "dishes" ? Object.keys(DISH_PARTS).map((k) => (b[k] || {}).text) : [b.text]));
  const names = texts.flatMap((x) => [...String(x || "").matchAll(/\{([^{}]+)\}/g)].map((m) => m[1].trim().toLowerCase()));
  return [...new Set(names)].filter((n) => n && !BUILT_IN.includes(n));
}

/** Un campo di inserimento per ogni {nome} inventato, in Comande e nel Creator. */
function renderCustom() {
  const names = customNames();
  $("customCard").classList.toggle("hidden", !names.length);
  document.querySelectorAll(".custom").forEach((box) => {
    box.innerHTML = "";
    names.forEach((n) => {
      const label = document.createElement("label");
      label.textContent = n[0].toUpperCase() + n.slice(1);
      const input = document.createElement("input");
      input.value = customValues[n] || "";
      input.dataset.custom = n;
      input.placeholder = "vuoto: non si stampa";
      input.addEventListener("input", () => {
        customValues[n] = input.value;
        document.querySelectorAll("[data-custom]").forEach((o) => { if (o !== input && o.dataset.custom === n) o.value = input.value; });
        composerChanged();
      });
      box.append(label, input);
    });
  });
}

let saveTimer;
function blocksChanged() {
  composerChanged();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => window.cassa.setConfig(config).catch((err) => layShow("❌ " + errMsg(err), false)), 400);
}
function setBlocks(list) {
  config.blocks = list;
  openBlock = -1;
  renderBlocks();
  renderCustom();
  blocksChanged();
}
/** Prima modifica: si lavora su una copia, mai sulle disposizioni di fabbrica. */
function editable() {
  if (!config.blocks) config.blocks = copy(presets.standard.blocks);
  return config.blocks;
}

function option(names, value, onPick) {
  const sel = document.createElement("select");
  if (!names[value]) names = { ...names, [value]: value };
  Object.entries(names).forEach(([v, n]) => sel.add(new Option(n, v)));
  sel.value = value;
  sel.addEventListener("change", () => onPick(sel.value));
  return sel;
}
function toggleButton(name, on, onPick) {
  const b = document.createElement("button");
  b.className = "sec" + (on ? " on" : "");
  b.textContent = name;
  b.addEventListener("click", () => onPick(b.classList.toggle("on")));
  return b;
}

/** Testo e stile di un blocco (o di una parte del blocco Piatti). */
function styleEditor(get, { text = true, full = true, extra } = {}) {
  const box = document.createElement("div");
  const put = (k, v) => { get()[k] = v; blocksChanged(); };
  const now = get();
  if (text) {
    const input = document.createElement("input");
    input.value = now.text || "";
    input.spellcheck = false;
    input.dataset.role = "text";
    input.addEventListener("input", () => { put("text", input.value); renderCustom(); });
    box.appendChild(input);
  }
  const row = document.createElement("div");
  row.className = "styles";
  if (full) row.append(option(SIZE_NAMES, now.size || "1x1", (v) => put("size", v)));
  row.append(option(ALIGN_NAMES, now.align || "left", (v) => put("align", v)));
  if (full) row.append(
    option(FILL_NAMES, now.fill || "none", (v) => put("fill", v)),
    toggleButton("Grassetto", now.bold, (v) => put("bold", v)),
    toggleButton("Sottolineato", now.underline, (v) => put("underline", v)));
  if (extra) row.append(toggleButton(extra[1], now[extra[0]], (v) => put(extra[0], v)));
  box.appendChild(row);
  return box;
}

function blockName(b) {
  if (b.kind === "dishes") return "🍽️ Piatti e portate";
  if (b.kind === "sep") return `Linea ${(b.text || "-")[0].repeat(8)}`;
  if (b.kind === "blank") return "Riga vuota";
  if (b.kind === "qr") return "QR: " + (b.text || "");
  return b.text || "(vuoto)";
}

function renderBlocks() {
  $("blocks").innerHTML = "";
  blocks().forEach((b, i) => {
    const box = document.createElement("div");
    box.className = "block" + (i === openBlock ? " on" : "");
    const top = document.createElement("div");
    top.className = "top";
    const name = document.createElement("div");
    name.className = "name";
    name.textContent = blockName(b);
    name.addEventListener("click", () => { openBlock = openBlock === i ? -1 : i; renderBlocks(); });
    top.appendChild(name);
    const button = (label, title, enabled, act) => {
      const el = document.createElement("button");
      el.className = label === "✕" ? "danger" : "sec";
      el.textContent = label;
      el.title = title;
      el.setAttribute("aria-label", title);
      el.disabled = !enabled;
      el.addEventListener("click", () => { act(editable()); renderBlocks(); renderCustom(); blocksChanged(); });
      top.appendChild(el);
    };
    const move = (to) => (list) => {
      list.splice(to, 0, list.splice(i, 1)[0]);
      if (openBlock === i) openBlock = to; else if (openBlock === to) openBlock = i;
    };
    button("↑", "Sposta su", i > 0, move(i - 1));
    button("↓", "Sposta giù", i < blocks().length - 1, move(i + 1));
    button("✕", "Togli", b.kind !== "dishes", (list) => {
      list.splice(i, 1);
      if (openBlock === i) openBlock = -1; else if (openBlock > i) openBlock--;
    });
    box.appendChild(top);

    if (i === openBlock) {
      const get = () => editable()[i];
      if (b.kind === "dishes") Object.entries(DISH_PARTS).forEach(([k, [title, text]]) => {
        const part = document.createElement("div");
        part.className = "part";
        part.dataset.part = k;
        const label = document.createElement("label");
        label.textContent = title;
        part.append(label, styleEditor(() => (get()[k] = get()[k] || { text }), { extra: k === "segue" ? ["space", "Stacca con spazio"] : undefined }));
        box.appendChild(part);
      });
      else if (b.kind === "sep") {
        const row = document.createElement("div");
        row.className = "styles";
        row.append(option({ "-": "Tratteggio -----", "=": "Doppia =====", "_": "Continua _____", "*": "Asterischi *****", ".": "Puntini ....." }, b.text || "-", (v) => { get().text = v; renderBlocks(); blocksChanged(); }));
        box.appendChild(row);
      } else if (b.kind !== "blank") {
        const ed = styleEditor(get, { full: b.kind === "text" });
        ed.querySelector("[data-role=text]").addEventListener("input", () => { name.textContent = blockName(get()); });
        box.appendChild(ed);
      }
    }
    $("blocks").appendChild(box);
  });
}

ADD_BLOCKS.forEach(([name, b]) => {
  const el = document.createElement("button");
  el.className = "sec";
  el.textContent = name;
  el.addEventListener("click", () => {
    const list = editable();
    // Sotto il campo aperto, altrimenti in fondo.
    openBlock = openBlock >= 0 ? openBlock + 1 : list.length;
    list.splice(openBlock, 0, typeof b === "string" ? { kind: "text", text: b, size: "1x1" } : { ...b });
    renderBlocks();
    renderCustom();
    blocksChanged();
    $("blocks").children[openBlock].scrollIntoView({ block: "nearest" });
  });
  $("blockAdd").appendChild(el);
});

function layShow(text, ok) {
  $("layMsg").textContent = text;
  $("layMsg").className = "msg " + (ok ? "ok" : "err");
}
function creShow(text, ok) {
  $("creMsg").textContent = text;
  $("creMsg").className = "msg " + (ok ? "ok" : "err");
}

function renderLayouts() {
  const sel = $("layKind");
  sel.innerHTML = "";
  sel.add(new Option("Attuale", ""));
  Object.entries(presets).forEach(([k, p]) => { sel.add(new Option(p.name, "preset:" + k)); });
  Object.keys(layouts()).forEach((n) => sel.add(new Option("★ " + n, "mine:" + n)));
  const mine = Object.keys(layouts()).find((n) => same(layouts()[n], blocks()));
  const preset = Object.keys(presets).find((k) => same(presets[k].blocks, blocks()));
  sel.value = mine !== undefined ? "mine:" + mine : preset ? "preset:" + preset : "";
}
$("layKind").addEventListener("change", () => {
  const v = $("layKind").value;
  if (!v) return;
  if (!isSavedLayout() && !confirm("La disposizione attuale non è salvata. Sostituirla?")) return renderLayouts();
  const name = v.slice(v.indexOf(":") + 1);
  $("layName").value = v.startsWith("mine:") ? name : "";
  setBlocks(copy(v.startsWith("mine:") ? layouts()[name] : presets[name].blocks));
});

async function saveLayouts(list) {
  clearTimeout(saveTimer);
  config.layouts = list;
  await window.cassa.setConfig(config);
  renderLayouts();
}
$("laySave").addEventListener("click", () => escRun($("laySave"), layShow, async () => {
  const name = $("layName").value.trim();
  if (!name) throw new Error("Scrivi il nome della disposizione");
  if (layouts()[name] && !same(layouts()[name], blocks()) && !confirm(`Sostituire la disposizione «${name}»?`)) return;
  await saveLayouts({ ...layouts(), [name]: copy(blocks()) });
  layShow("✅ Disposizione salvata.", true);
}));
$("layDel").addEventListener("click", () => escRun($("layDel"), layShow, async () => {
  const v = $("layKind").value;
  if (!v.startsWith("mine:")) throw new Error("Scegli una disposizione con la ★");
  if (!confirm(`Eliminare la disposizione «${v.slice(5)}»?`)) return;
  const rest = { ...layouts() };
  delete rest[v.slice(5)];
  await saveLayouts(rest);
  layShow("✅ Disposizione eliminata. Quella a schermo resta.", true);
}));

const crePrinter = () => printers()[+$("crePrn").value] || DEFAULT_PRINTERS[0];
const creatorOrder = (proto) => window.cassa.kitchenOrder(crePrinter(), { ...orderFor(), text: $("ordText").value }, proto);
let creatorRun = 0;
async function renderCreatorPreview() {
  if ($("view-creator").classList.contains("hidden")) return;
  const run = ++creatorRun;
  let rows;
  try {
    rows = await window.cassa.kitchenPreview(await creatorOrder("escpos"));
  } catch (err) {
    rows = [{ align: 0, note: "⚠️ " + errMsg(err) }];
  }
  if (run !== creatorRun) return; // superata da una modifica più recente
  drawPaper($("crePaper"), rows, crePrinter());
  renderLayouts();
}
$("crePrn").addEventListener("change", renderCreatorPreview);
$("ordCreator").addEventListener("click", () => document.querySelector("[data-view=creator]").click());

$("crePrint").addEventListener("click", () => escRun($("crePrint"), creShow, async () => {
  if (!printers()[+$("crePrn").value]) throw new Error("Aggiungi una stampante in Comande");
  creShow("Invio…", true);
  const r = await window.cassa.kitchenSend(crePrinter(), await creatorOrder($("creProto").value));
  creShow((r.success && r.confirmed ? "✅ " : r.success ? "⚠️ " : "❌ ") + r.message, r.success);
}));
