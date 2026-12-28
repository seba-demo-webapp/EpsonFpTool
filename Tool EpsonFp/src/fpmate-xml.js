/**
 * XML FPMate / ePOS Fiscal per stampanti Epson RT: costruzione e lettura.
 * Nessuna dipendenza da Node: usato sia da Electron sia dall'app Android.
 */

// Tipo e indice di pagamento (Communication Protocol Rev. 8.10, comando 1-084).
// Contanti: indice 0 = "CONTANTI" standard (1-5 sono le descrizioni di 4-053).
// Carta: indice 0 significherebbe "Credito / non riscosso", quindi serve 1-10.
// Ticket: indice 1-10 = numero del ticket.
const PAYMENTS = {
  cash: { type: 0, index: 0, label: "CONTANTI" },
  card: { type: 2, index: 1, label: "CARTA" },
  ticket: { type: 3, index: 1, label: "TICKET" },
};

// Scontrino Smart (E-Receipt), comando 1-133: tipo di emissione del documento.
const EMISSION = { paper: "00", digital: "01", both: "02" };

// La Z attende l'invio all'Agenzia delle Entrate: i 10 s di default non bastano sempre.
const Z_TIMEOUT_MS = 60000;

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function money(n) {
  return Number(n).toFixed(2);
}

/** Totale in euro, sommato in centesimi per evitare errori di virgola mobile. */
function totalOf(items) {
  return items.reduce((c, it) => c + Math.round(it.quantity * Math.round(it.unitPrice * 100)), 0) / 100;
}

/**
 * Scontrino Smart: modalità ed e-mail del cliente, solo per il prossimo documento
 * (ePOS Development Guide Rev. U §11.7; protocollo 1-133 e 1-132).
 * Vuoto se il documento è solo cartaceo.
 */
function buildEReceiptXml(operator, receipt) {
  const mode = (receipt && receipt.mode) || "paper";
  if (mode === "paper") return "";
  const type = EMISSION[mode];
  if (!type) throw new Error("Modalità di emissione sconosciuta: " + mode);
  const email = String(receipt.email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 256)
    throw new Error("E-mail del cliente non valida");
  const op = String(operator).padStart(2, "0");
  return (
    `    <directIO command="1133" data="${op}${type}02" />\n` +
    `    <directIO command="1132" data="${op}01${esc(email)}${" ".repeat(256 - email.length)}" />\n`
  );
}

/** Documento commerciale: apertura -> righe -> totale/pagamento -> chiusura. */
function buildReceiptXml(input) {
  const op = esc(input.operator ?? "1");

  const itemLines = input.items
    .map(
      (it) =>
        `    <printRecItem operator="${op}" description="${esc(it.description)}" ` +
        `quantity="${it.quantity}" unitPrice="${money(it.unitPrice)}" ` +
        `department="${it.department}" justification="1" />`
    )
    .join("\n");

  const pay = PAYMENTS[input.payment];
  if (!pay) throw new Error("Tipo di pagamento sconosciuto: " + input.payment);

  return `<?xml version="1.0" encoding="utf-8"?>
<printerFiscalReceipt>
${buildEReceiptXml(input.operator ?? "1", input.receipt)}    <beginFiscalReceipt operator="${op}" />
${itemLines}
    <printRecTotal operator="${op}" description="${pay.label}" payment="${money(
    totalOf(input.items)
  )}" paymentType="${pay.type}" index="${pay.index}" justification="1" />
    <endFiscalReceipt operator="${op}" />
</printerFiscalReceipt>`;
}

/** Chiusura giornaliera Z (innesca la trasmissione telematica). */
function buildDailyCloseXml(operator = "1") {
  const op = esc(operator);
  return `<?xml version="1.0" encoding="utf-8"?>
<printerFiscalReport>
    <printZReport operator="${op}" timeout="${Z_TIMEOUT_MS}" />
</printerFiscalReport>`;
}

function unesc(s) {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

// Errori nativi più comuni (Communication Protocol Rev. 8.10, §8.3.1).
const PRINTER_ERRORS = {
  3: "stampante offline: carta finita o coperchio aperto",
  11: "sequenza di comandi errata",
  12: "dati inesistenti",
  13: "valore errato",
  14: "matricola fiscale non programmata",
  16: "comando o indice non previsto",
  17: "operazione impossibile ora (serve forse la chiusura Z)",
  18: "operazione non possibile su questo modello o in questo stato",
  20: "importo superiore al massimo",
  21: "valore fuori dai limiti",
  22: "programmazione mancante",
  25: "operatore non selezionato",
  26: "importo superiore al contenuto del cassetto",
  27: "prezzo oltre il limite del reparto",
  28: "server non raggiungibile",
  34: "funzione non attivata",
  38: "errore del POS (EFT-POS)",
};

// Senza una risposta certa il documento potrebbe essere già stato emesso.
const UNKNOWN_OUTCOME = /^(NETWORK_ERROR|FP_NO_ANSWER|LAN[_ ]TIME[_ ]?OUT)/;

function describeError(code, status) {
  if (UNKNOWN_OUTCOME.test(code || ""))
    return "Nessuna risposta certa dalla stampante: esito sconosciuto. Controlla se il documento è uscito PRIMA di riprovare.";
  const known = PRINTER_ERRORS[Number(status)];
  return `Errore ${code || "sconosciuto"}${status && status !== "0" ? " " + status : ""}${known ? ": " + known : ""}`;
}

/** Legge <response success code status> e gli elementi di <addInfo> (guida §3.11). */
function parseResponse(xml) {
  const attr = (n) => (xml.match(new RegExp(`<response\\b[^>]*\\b${n}="([^"]*)"`, "i")) || [])[1];
  const tag = (n) => {
    const m = xml.match(new RegExp(`<${n}>([^<]*)</${n}>`, "i"));
    return m ? unesc(m[1]) : undefined;
  };
  const success = /^(true|1)$/i.test(attr("success") || "");
  const code = (attr("code") || "").trim() || null;
  const status = attr("status") || null;
  const command = tag("responseCommand");
  return {
    success,
    code,
    status,
    raw: xml,
    message: success ? undefined : describeError(code, status),
    receiptNumber: tag("fiscalReceiptNumber"),
    zRepNumber: tag("zRepNumber"),
    dailyAmount: tag("dailyAmount"),
    responseCommand: command && command.trim(),
    responseData: tag("responseData"),
  };
}

/** Avvolge il payload (senza la propria dichiarazione <?xml?>) in un envelope SOAP,
 *  formato richiesto dal server FPMate della stampante (verificato via sniffing
 *  delle richieste generate dalla pagina web di configurazione della stampante). */
function wrapSoap(xml) {
  const inner = xml.replace(/^\s*<\?xml[^>]*\?>\s*/i, "");
  return `<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
<s:Body>
${inner}
</s:Body>
</s:Envelope>`;
}

/** Percorso FPMate con device id e timeout. */
function fpmatePath(cfg) {
  const devid = encodeURIComponent(cfg.devid || "local_printer");
  return `/cgi-bin/fpmate.cgi?devid=${devid}&timeout=${cfg.timeoutMs ?? 10000}`;
}

/** Attesa HTTP: sempre più lunga del timeout più alto indicato nell'XML. */
function httpTimeout(cfg, xml) {
  const inner = [...xml.matchAll(/timeout="(\d+)"/g)].map((m) => Number(m[1]));
  return Math.max(cfg.timeoutMs ?? 10000, ...inner) + 5000;
}

function failure(code, raw) {
  return { success: false, code, status: null, raw, message: describeError(code) };
}

/** Esito uniforme a partire da status HTTP e corpo della risposta. */
function toResult(status, body) {
  return status >= 200 && status < 300 ? parseResponse(body) : failure(`HTTP_${status}`, body);
}

function networkError(err) {
  return failure("NETWORK_ERROR", String((err && err.message) || err));
}

module.exports = {
  PAYMENTS,
  totalOf,
  buildReceiptXml,
  buildDailyCloseXml,
  parseResponse,
  wrapSoap,
  fpmatePath,
  httpTimeout,
  toResult,
  networkError,
};
