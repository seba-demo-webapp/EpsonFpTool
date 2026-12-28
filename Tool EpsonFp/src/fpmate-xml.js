/**
 * XML FPMate / ePOS Fiscal per stampanti Epson RT: costruzione e lettura.
 * Nessuna dipendenza da Node: usato sia da Electron sia dall'app Android.
 */

// Tipo e indice di pagamento (Communication Protocol Rev. 8.10, comando 1-084).
// Contanti: indice 0 = "CONTANTI" standard (1-5 sono le descrizioni di 4-053).
// Carta: indice 0 significherebbe "Credito / non riscosso", quindi serve 1-10.
// Ticket: indice 1-10 = numero del ticket.
const PAYMENTS = {
  cash: { type: 0, index: 0 },
  card: { type: 2, index: 1 },
  ticket: { type: 3, index: 1 },
};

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
    <beginFiscalReceipt operator="${op}" />
${itemLines}
    <printRecTotal operator="${op}" description="PAGAMENTO" payment="${money(
    totalOf(input.items)
  )}" paymentType="${pay.type}" index="${pay.index}" />
    <endFiscalReceipt operator="${op}" />
</printerFiscalReceipt>`;
}

/** Chiusura giornaliera Z (innesca la trasmissione telematica). */
function buildDailyCloseXml(operator = "1") {
  const op = esc(operator);
  return `<?xml version="1.0" encoding="utf-8"?>
<printerFiscalReport>
    <printZReport operator="${op}" />
</printerFiscalReport>`;
}

function parseResponse(xml) {
  const successMatch = xml.match(/success="?(true|false|1|0)"?/i);
  const codeMatch = xml.match(/code="([^"]*)"/i);
  const statusMatch = xml.match(/status="([^"]*)"/i);
  const recMatch =
    xml.match(/fiscalReceiptNumber="([^"]*)"/i) ||
    xml.match(/receiptNumber="([^"]*)"/i);

  // directIO: <responseCommand> e <responseData> (config/letture)
  const respCmd = xml.match(/<responseCommand>([^<]*)<\/responseCommand>/i);
  const respData = xml.match(/<responseData>([^<]*)<\/responseData>/i);

  const successVal = successMatch && successMatch[1].toLowerCase();
  return {
    success: successVal === "true" || successVal === "1",
    code: codeMatch ? codeMatch[1] : null,
    status: statusMatch ? statusMatch[1] : null,
    raw: xml,
    receiptNumber: recMatch ? recMatch[1] : undefined,
    responseCommand: respCmd ? respCmd[1].trim() : undefined,
    responseData: respData ? respData[1] : undefined,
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

/** Esito uniforme a partire da status HTTP e corpo della risposta. */
function toResult(status, body) {
  if (status >= 200 && status < 300) return parseResponse(body);
  return { success: false, code: `HTTP_${status}`, status: null, raw: body };
}

function networkError(err) {
  return { success: false, code: "NETWORK_ERROR", status: null, raw: String((err && err.message) || err) };
}

module.exports = {
  PAYMENTS,
  totalOf,
  buildReceiptXml,
  buildDailyCloseXml,
  parseResponse,
  wrapSoap,
  fpmatePath,
  toResult,
  networkError,
};
