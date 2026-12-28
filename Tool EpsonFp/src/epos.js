/**
 * Stampanti comande Epson TM: ePOS-Print XML su HTTP (solo modelli Ethernet/Wi-Fi).
 * Riferimento: ePOS-Print XML User's Manual, Rev. AC.
 * Non è ePOS Fiscal/FPMate: stesso principio (XML in SOAP), comandi diversi.
 * Nessuna dipendenza da Node: il trasporto è la funzione `post` passata da chi chiama.
 */
const { wrapSoap } = require("./fpmate-xml");
const { now } = require("./escpos");
const { layoutOrder } = require("./order");

const NS = "http://www.epson-pos.com/schemas/2011/03/epos-print";
const EMPTY = `<epos-print xmlns="${NS}" />`; // non stampa nulla: serve a leggere lo stato
const TIMEOUT_MS = 10000;

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);/gi, (_m, e) =>
  e[0] !== "#" ? { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[e.toLowerCase()]
    : String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1))));

const doc = (lines) => [`<epos-print xmlns="${NS}">`, ...lines.map((l) => "  " + l), "</epos-print>"].join("\n");
const line = (s, attrs = "") => `<text${attrs && " " + attrs}>${esc(s)}&#10;</text>`;
const set = (attrs) => `<text ${attrs} />`;
const size = (w, h) => set(`width="${w}" height="${h}"`);
const CUT = '<cut type="feed" />';
const INIT = [set('lang="it"')];

/** Stessa comanda di escpos.buildOrder: anche qui solo gli attributi che cambiano. */
function buildOrder(printer, order) {
  const names = ["left", "center", "right"];
  let last = { align: 0, bold: false, underline: false, invert: false, w: 1, h: 1 };
  return doc([...INIT, ...layoutOrder(printer, order).flatMap((r) => {
    if (r.cut) return CUT;
    if (r.qr) {
      const move = r.align !== last.align ? [set(`align="${names[r.align]}"`)] : [];
      last = { ...last, align: r.align };
      // Nei simboli \\ è il carattere di escape.
      return [...move, `<symbol type="qrcode_model_2" level="level_m" width="6">${esc(r.qr.replace(/\\/g, "\\\\"))}</symbol>`, '<feed line="1" />'];
    }
    const attrs = [
      r.align !== last.align && `align="${names[r.align]}"`,
      (r.w !== last.w || r.h !== last.h) && `width="${r.w}" height="${r.h}"`,
      r.bold !== last.bold && `em="${r.bold}"`,
      r.underline !== last.underline && `ul="${r.underline}"`,
      r.invert !== last.invert && `reverse="${r.invert}"`,
    ].filter(Boolean).join(" ");
    last = r;
    return line(r.text, attrs);
  })]);
}

const cutTest = (type, feed) => [
  line("PROVA TAGLIO", 'em="true"'), line(`cut type=${type}`, 'em="false"'), line("Ultima riga prima del taglio"),
  ...(feed ? ['<feed line="4" />'] : []), `<cut type="${type}" />`,
];

const EXAMPLES = {
  test: { name: "Prova stampa", build: (p) => [
    ...INIT, set('align="center"'), line("PROVA", 'width="2" height="2"'), size(1, 1),
    line(p.name || ""), line(`${p.ip} ePOS-Print`), line(now()), CUT] },
  styles: { name: "Stili di testo", build: () => [
    ...INIT, line("Normale"), line("Grassetto", 'em="true"'), line("Sottolineato", 'em="false" ul="true"'),
    line(" Negativo ", 'ul="false" reverse="true"'), line("Alto x2", 'reverse="false" width="1" height="2"'),
    line("Largo x2", 'width="2" height="1"'), line("Doppio", 'width="2" height="2"'),
    line("Centro", 'width="1" height="1" align="center"'), line("Destra", 'align="right"'), set('align="left"'), CUT] },
  chars: { name: "Accenti ed euro", build: () => [...INIT, line("à è é ì ò ù ç"), line("À È É Ì Ò Ù Ç"), line("€ 1,50  20°"), CUT] },
  codes: { name: "Codice a barre e QR", build: () => [
    ...INIT, set('align="center"'),
    '<barcode type="ean13" hri="below" width="2" height="80">800123456789</barcode>', '<feed line="1" />',
    '<barcode type="code128" hri="below" width="2" height="80">{BPROVA-12</barcode>', '<feed line="1" />',
    '<symbol type="qrcode_model_2" level="level_m" width="6">https://example.com</symbol>', '<feed line="1" />', CUT] },
  columns: { name: "Righello colonne", build: () => [...INIT, line("1234567890".repeat(5)), CUT] },
  drawer: { name: "Apri cassetto", build: () => ['<pulse drawer="drawer_1" time="pulse_100" />'] },
  cuts: { name: "Tagli: confronto (2 scontrini)", build: () => [...INIT, ...cutTest("feed"), ...cutTest("no_feed", true)] },
  cutfeed: { name: "Taglio: feed", build: () => [...INIT, ...cutTest("feed")] },
  cutnofeed: { name: "Taglio: no_feed senza avanzamento", build: () => [...INIT, ...cutTest("no_feed")] },
  // Non previsto dal manuale per TM-T20III.
  cutreserve: { name: "Taglio: reserve (prenotato)", build: () => [
    ...INIT, ...cutTest("reserve"), line("Riga dopo la prenotazione"), '<feed line="10" />'] },
  command: { name: "ESC/POS dentro l'XML", build: () => [
    ...INIT, line("Sotto: ESC E 1, CIAO, ESC E 0"), "<command>1b45014349414f0a1b4500</command>", CUT] },
  error: { name: "Errore voluto (SchemaError)", build: () => ['<cut type="sbagliato" />'] },
};

function buildExample(name, printer) {
  if (!EXAMPLES[name]) throw new Error("Esempio sconosciuto: " + name);
  return doc(EXAMPLES[name].build(printer));
}

// ---------- lettura e anteprima ----------

/** Lettura minima dell'XML: elementi dentro <epos-print>, con attributi e testo. */
function parse(source) {
  const src = String(source).replace(/<\?xml[^>]*\?>/i, "").replace(/<!--[\s\S]*?-->/g, "").trim();
  const items = [];
  const stack = [];
  let closed = false, at = 0;
  const re = /<(\/?)([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/g;
  for (let m; (m = re.exec(src)); at = re.lastIndex) {
    if (m.index !== at) break;
    const [all, slash, name, attrs, self] = m;
    if (name === undefined) {
      if (/&(?!(?:#x[0-9a-f]+|#\d+|lt|gt|quot|apos|amp);)/i.test(all)) throw new Error("XML: scrivi &amp; al posto di &");
      if (stack.length === 2) items[items.length - 1].text += unesc(all);
      else if (all.trim()) throw new Error(`XML: testo fuori posto «${all.trim().slice(0, 20)}»`);
    } else if (slash) {
      if (stack.pop() !== name) throw new Error(`XML: </${name}> non corrisponde a un tag aperto`);
      closed = !stack.length;
    } else {
      if (closed || (!stack.length && name !== "epos-print")) throw new Error("XML: serve un solo elemento <epos-print>");
      if (stack.length === 1)
        items.push({ name, text: "", attrs: Object.fromEntries([...attrs.matchAll(/([\w:.-]+)\s*=\s*(["'])(.*?)\2/g)].map((a) => [a[1], unesc(a[3])])) });
      if (!self) stack.push(name);
      else if (!stack.length) closed = true;
    }
  }
  if (at !== src.length) throw new Error(`XML non valido vicino a «${src.slice(at, at + 20)}»`);
  if (!closed) throw new Error(stack.length ? `XML: manca </${stack.pop()}>` : "XML vuoto");
  return items;
}

const ALIGN = { left: 0, center: 1, right: 2 };
const CUT_NOTE = { feed: "avanza e taglia", no_feed: "senza avanzamento", reserve: "prenotato" };

/** Righe nello stesso formato di escpos.preview. */
function preview(source) {
  const out = [];
  let spans = [], align = 0;
  let style = { bold: false, underline: false, invert: false, w: 1, h: 1 };
  const flush = () => { out.push({ align, spans }); spans = []; };
  const note = (t) => { if (spans.length) flush(); out.push({ align, note: t }); };
  for (const { name, attrs: a, text } of parse(source)) {
    if (a.align in ALIGN) align = ALIGN[a.align];
    if (name === "text") {
      const flag = (k, old) => (a[k] === undefined ? old : /^(true|1)$/.test(a[k]));
      const scale = (n, double, old) => (a[n] ? Number(a[n]) || 1 : a[double] === undefined ? old : flag(double) ? 2 : 1);
      // Gli attributi restano validi anche per i <text> successivi.
      style = { bold: flag("em", style.bold), underline: flag("ul", style.underline), invert: flag("reverse", style.invert),
        w: scale("width", "dw", style.w), h: scale("height", "dh", style.h) };
      text.split("\n").forEach((t, i) => { if (i) flush(); if (t) spans.push({ ...style, text: t }); });
    } else if (name === "feed") {
      if (spans.length) flush();
      const n = a.line !== undefined ? Number(a.line) : a.unit !== undefined ? Math.round(Number(a.unit) / 30) : 1;
      for (let i = 0; i < Math.min(n || 0, 255); i++) flush();
    } else if (name === "cut") note(`✂ taglio ${CUT_NOTE[a.type || "feed"] || "non valido"}`);
    else if (name === "barcode") note(`Codice a barre: ${text}`);
    else if (name === "symbol") note(`${/^qrcode/.test(a.type) ? "QR" : a.type}: ${text}`);
    else if (name === "pulse") note("Impulso cassetto");
    else if (name === "sound") note("Suono");
    else if (name === "command") note(`Comandi ESC/POS: ${text.trim()}`);
    else note(`<${name}> non mostrato in anteprima`);
  }
  if (spans.length) flush();
  return out;
}

// ---------- risposta ----------

const CODES = {
  EPTR_AUTOMATICAL: "errore temporaneo, si riprende da sola", EPTR_COVER_OPEN: "coperchio aperto",
  EPTR_CUTTER: "errore taglierina", EPTR_MECHANICAL: "errore meccanico", EPTR_REC_EMPTY: "carta finita",
  EPTR_UNRECOVERABLE: "errore grave: spegni e riaccendi", SchemaError: "l'XML contiene un elemento o un valore non ammesso",
  DeviceNotFound: "ID dispositivo inesistente sulla stampante", PrintSystemError: "errore del sistema di stampa",
  EX_BADPORT: "errore della porta di comunicazione", EX_TIMEOUT: "tempo di stampa scaduto", EX_SPOOLER: "coda di stampa piena",
  TooManyRequests: "troppe stampe in coda", RequestEntityTooLarge: "stampa troppo grande", ERROR_WAIT_EJECT: "togli la carta uscita",
};
// Bit validi per tutti i modelli; quelli alti dipendono dal modello e si ignorano.
const PROBLEMS = [
  [0x1, "la stampante non risponde"], [0x20, "coperchio aperto"], [0x80000, "carta finita"], [0x400, "errore meccanico"],
  [0x800, "errore taglierina"], [0x2000, "errore grave: spegni e riaccendi"], [0x4000, "errore temporaneo, si riprende da sola"],
];

function decodeStatus(value) {
  const n = value === undefined || value === "" ? NaN : Number(value);
  if (Number.isNaN(n)) return { known: false, problems: [], warnings: [], text: "status: assente" };
  const problems = PROBLEMS.filter(([bit]) => n & bit).map(([, t]) => t);
  if (!problems.length && n & 0x8) problems.push("stampante offline");
  return {
    known: true, problems,
    warnings: !problems.length && n & 0x20000 ? ["carta in esaurimento"] : [],
    text: `status: ${n} = 0x${(n >>> 0).toString(16).toUpperCase().padStart(8, "0")}`,
  };
}

function parseResponse(xml) {
  const tag = (String(xml).match(/<(?:\w+:)?response\b[^>]*>/i) || [])[0];
  if (!tag) return null;
  const attr = (n) => (tag.match(new RegExp(`\\b${n}\\s*=\\s*["']([^"']*)["']`, "i")) || [])[1];
  return { success: /^(true|1)$/i.test(attr("success") || ""), code: attr("code") || "", status: decodeStatus(attr("status")) };
}

function httpError(status) {
  if (status >= 300 && status < 400)
    return "La stampante rimanda a HTTPS: in Web Config disattiva «https redirect», poi riprova.";
  if (status === 404) return "Servizio ePOS-Print non trovato (HTTP 404): serve un modello Ethernet con ePOS-Print attivo.";
  return `Risposta inattesa dalla stampante (HTTP ${status}).`;
}

/** post({host, port, path, headers, body, timeoutMs}) -> { status, body } */
async function call(post, printer, xml) {
  const host = String((printer && printer.ip) || "").trim();
  if (!host) throw new Error("Imposta l'IP della stampante comande");
  const body = wrapSoap(xml);
  const path = `/cgi-bin/epos/service.cgi?devid=local_printer&timeout=${TIMEOUT_MS}`;
  const port = printer.httpPort || 80;
  const request = `POST http://${host}${port === 80 ? "" : ":" + port}${path}\n\n${body}`;
  try {
    const res = await post({
      host, port, path, body, timeoutMs: TIMEOUT_MS + 5000,
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
    });
    const reply = res.status >= 200 && res.status < 300 ? parseResponse(res.body) : null;
    return { request, raw: `HTTP ${res.status}\n${res.body}`, reply, error: reply ? undefined : httpError(res.status) };
  } catch (err) {
    return { request, raw: "", reply: null, network: true, error: String((err && err.message) || err) };
  }
}

/** Documento vuoto: la stampante risponde con il suo stato senza stampare. */
async function readStatus(post, printer) {
  const r = await call(post, printer, EMPTY);
  if (!r.reply) throw new Error(r.network ? "Stampante non raggiungibile: " + r.error : r.error);
  return { ...r.reply.status, request: r.request, raw: r.raw };
}

async function send(post, printer, source) {
  if (!parse(source).length) throw new Error("Nessun comando da inviare");
  const before = await call(post, printer, EMPTY);
  const fail = (r, message) => ({ success: false, request: r.request, raw: r.raw, status: r.reply ? r.reply.status : undefined, message });
  if (!before.reply)
    return fail(before, (before.network ? `Stampante non raggiungibile: ${before.error}. ` : before.error + " ") + "Nulla è stato inviato.");
  if (before.reply.status.problems.length)
    return fail(before, `Non inviato: ${before.reply.status.problems.join(", ")}.`);

  const r = await call(post, printer, source);
  if (r.network) return fail(r, "Connessione persa durante l'invio: controlla se è uscita la stampa PRIMA di riprovare.");
  if (!r.reply) return fail(r, r.error);
  const { success, code, status } = r.reply;
  if (!success) {
    const why = CODES[code] || status.problems.join(", ") || "motivo non indicato";
    return fail(r, `Stampa non riuscita: ${why}${code ? ` (${code})` : ""}.` +
      (code === "SchemaError" ? "" : " Controlla la carta uscita prima di riprovare."));
  }
  return {
    success: true, confirmed: true, status, request: r.request, raw: r.raw,
    message: "Stampa confermata" + (status.warnings.length ? ` (${status.warnings.join(", ")})` : "") + ".",
  };
}

module.exports = { parse, buildOrder, buildExample, preview, decodeStatus, parseResponse, readStatus, send, EXAMPLES };
