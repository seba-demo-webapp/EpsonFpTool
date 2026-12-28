/**
 * Stampanti comande Epson TM: ESC/POS su TCP, porta 9100.
 * Nessuna dipendenza da Node: il trasporto è la funzione `exchange` passata da
 * chi chiama (net in Electron, plugin nativo RawTcp su Android).
 *
 * I comandi sono scritti in un formato leggibile e modificabile dalla UI:
 *   1B 40          ; byte esadecimali, dopo il punto e virgola un commento
 *   "2 x PIZZA" 0A ; testo tra virgolette (\" e \\ per virgolette e barra)
 */

// Caratteri non ASCII utili in PC858 (ESC t 19).
const PC858 = {
  "à": 0x85, "è": 0x8a, "é": 0x82, "ì": 0x8d, "ò": 0x95, "ù": 0x97, "ç": 0x87,
  "À": 0xb7, "È": 0xd4, "É": 0x90, "Ì": 0xde, "Ò": 0xe3, "Ù": 0xeb, "Ç": 0x80,
  "€": 0xd5, "°": 0xf8, "£": 0x9c, "ä": 0x84, "ö": 0x94, "ü": 0x81, "ñ": 0xa4,
};

function encodeText(s) {
  return [...s].flatMap((ch) => {
    const c = ch.codePointAt(0);
    if (c >= 0x20 && c < 0x7f) return [c];
    if (PC858[ch]) return [PC858[ch]];
    const base = ch.normalize("NFD").codePointAt(0);
    return [base >= 0x20 && base < 0x7f ? base : 0x3f];
  });
}

/** Converte il formato leggibile in byte. */
function parse(source) {
  const bytes = [];
  String(source).split(/\r?\n/).forEach((line, n) => {
    let rest = line.trim();
    while (rest && rest[0] !== ";") {
      const m = rest.match(/^"((?:[^"\\]|\\.)*)"/) || rest.match(/^([0-9a-f]{2})(?=\s|;|"|$)/i);
      if (!m) throw new Error(`Riga ${n + 1}: non capisco «${rest.slice(0, 20)}»`);
      if (m[0][0] === '"') bytes.push(...encodeText(m[1].replace(/\\(.)/g, "$1")));
      else bytes.push(parseInt(m[1], 16));
      rest = rest.slice(m[0].length).trim();
    }
  });
  return bytes;
}

// ---------- comandi ----------

const hex = (...b) => b.map((x) => x.toString(16).toUpperCase().padStart(2, "0")).join(" ");
const cmd = (bytes, comment) => `${hex(...bytes).padEnd(16)} ; ${comment}`;
const str = (s) => `"${String(s).replace(/[\\"]/g, "\\$&")}" 0A`;

const INIT = [cmd([0x1b, 0x40], "ESC @  inizializza"), cmd([0x1b, 0x74, 19], "ESC t 19  caratteri PC858 (accenti, euro)")];
const CUT = cmd([0x1d, 0x56, 66, 0], "GS V 66 0  avanza e taglia");
const align = (n) => cmd([0x1b, 0x61, n], `ESC a ${n}  ${["a sinistra", "al centro", "a destra"][n]}`);
const bold = (on) => cmd([0x1b, 0x45, on ? 1 : 0], `ESC E ${on ? 1 : 0}  grassetto ${on ? "sì" : "no"}`);
const size = (w, h) => cmd([0x1d, 0x21, ((w - 1) << 4) | (h - 1)], `GS !  larghezza x${w}, altezza x${h}`);

function wrap(s, width) {
  const out = [];
  let line = "";
  for (let word of String(s).split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) { out.push(line); line = ""; }
    while (word.length > width) { out.push(word.slice(0, width)); word = word.slice(width); }
    line = line ? line + " " + word : word;
  }
  if (line) out.push(line);
  return out;
}

/** Comanda: quantità e piatti in grande, senza prezzi. */
function buildOrder(printer, { ref, note, items, time }) {
  const cols = Number(printer.columns) || 48;
  const sep = str("-".repeat(cols));
  const out = [
    ...INIT,
    align(1), size(2, 2), ...wrap((printer.name || "COMANDA").toUpperCase(), cols >> 1).map(str),
    ...(ref ? [bold(true), ...wrap(ref, cols >> 1).map(str), bold(false)] : []),
    size(1, 1), str(time), align(0), sep, size(2, 2),
  ];
  for (const it of items) {
    const qty = `${it.quantity} x `;
    wrap(it.description, (cols >> 1) - qty.length).forEach((l, i) =>
      out.push(str((i ? " ".repeat(qty.length) : qty) + l)));
  }
  out.push(size(1, 1), sep);
  if (note) out.push(bold(true), ...wrap("NOTE: " + note, cols).map(str), bold(false));
  out.push(CUT);
  return out.join("\n");
}

const pad2 = (n) => String(n).padStart(2, "0");
const now = (d = new Date()) =>
  `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;

function qrCode(text) {
  const data = encodeText(text);
  const n = data.length + 3;
  return [
    cmd([0x1d, 0x28, 0x6b, 4, 0, 49, 65, 50, 0], "GS ( k  QR: modello 2"),
    cmd([0x1d, 0x28, 0x6b, 3, 0, 49, 67, 6], "GS ( k  QR: modulo 6"),
    cmd([0x1d, 0x28, 0x6b, 3, 0, 49, 69, 49], "GS ( k  QR: correzione errori M"),
    `${hex(0x1d, 0x28, 0x6b, n & 255, n >> 8, 49, 80, 48)} ${str(text).replace(/ 0A$/, "")} ; GS ( k  QR: dati`,
    cmd([0x1d, 0x28, 0x6b, 3, 0, 49, 81, 48], "GS ( k  QR: stampa"),
  ];
}

/**
 * Prove di taglio. La serie TM-T20 taglia sempre lasciando un punto a sinistra,
 * anche quando si chiede il taglio totale. Con GS V 0/1 la carta si taglia dov'è: la lama sta sopra la
 * testina (10,5 mm sulla TM-T20IV), quindi serve prima un avanzamento. Le altre funzioni avanzano da sole.
 */
const FEED = cmd([0x1b, 0x64, 4], "ESC d 4  avanza 4 righe (circa 15 mm)");
const CUTS = {
  cut0: ["GS V 0  totale", [0x1d, 0x56, 0], true],
  cut1: ["GS V 1  parziale", [0x1d, 0x56, 1], true],
  cut1raw: ["GS V 1  senza avanzamento", [0x1d, 0x56, 1], false],
  cut65: ["GS V 65 0  avanza e taglio totale", [0x1d, 0x56, 65, 0], false],
  cut66: ["GS V 66 0  avanza e taglio parziale", [0x1d, 0x56, 66, 0], false],
  cut66n: ["GS V 66 100  avanza di piu' e taglia", [0x1d, 0x56, 66, 100], false],
  cut98: ["GS V 98 0  prenota taglio parziale", [0x1d, 0x56, 98, 0], false],
  cut104: ["GS V 104 0  taglia e riavvolge", [0x1d, 0x56, 104, 0], false],
  cutm: ["ESC m  parziale, obsoleto", [0x1b, 0x6d], true],
  cuti: ["ESC i  parziale, obsoleto", [0x1b, 0x69], true],
};
function cutTest(key) {
  const [name, bytes, feed] = CUTS[key];
  return [
    bold(true), str("PROVA TAGLIO"), bold(false), ...wrap(name, 32).map(str), str("Ultima riga prima del taglio"),
    ...(feed ? [FEED] : []), cmd(bytes, name),
    // Il taglio prenotato scatta solo quando la carta arriva alla lama.
    ...(key === "cut98" ? [str("Riga dopo la prenotazione"), cmd([0x1b, 0x64, 10], "ESC d 10  porta la carta alla lama")] : []),
  ];
}

const EXAMPLES = {
  test: { name: "Prova stampa", build: (p) => [
    ...INIT, align(1), size(2, 2), str("PROVA"), size(1, 1), str(p.name || ""), str(`${p.ip}:${p.port || 9100}`), str(now()), CUT] },
  styles: { name: "Stili di testo", build: () => [
    ...INIT, str("Normale"), bold(true), str("Grassetto"), bold(false),
    cmd([0x1b, 0x2d, 1], "ESC - 1  sottolineato sì"), str("Sottolineato"), cmd([0x1b, 0x2d, 0], "ESC - 0  sottolineato no"),
    cmd([0x1d, 0x42, 1], "GS B 1  negativo sì"), str(" Negativo "), cmd([0x1d, 0x42, 0], "GS B 0  negativo no"),
    size(1, 2), str("Alto x2"), size(2, 1), str("Largo x2"), size(2, 2), str("Doppio"), size(1, 1),
    align(1), str("Centro"), align(2), str("Destra"), align(0), CUT] },
  chars: { name: "Accenti ed euro", build: () => [...INIT, str("à è é ì ò ù ç"), str("À È É Ì Ò Ù Ç"), str("€ 1,50  20°"), CUT] },
  codes: { name: "Codice a barre e QR", build: () => [
    ...INIT, align(1), cmd([0x1d, 0x48, 2], "GS H 2  numeri sotto il codice"), cmd([0x1d, 0x68, 80], "GS h 80  altezza"),
    `${hex(0x1d, 0x6b, 67, 12)} "800123456789" ; GS k 67  EAN13`, "0A",
    `${hex(0x1d, 0x6b, 73, 10)} "{BPROVA-12" ; GS k 73  CODE128 (set B)`, "0A", ...qrCode("https://example.com"), CUT] },
  columns: { name: "Righello colonne", build: () => [...INIT, str("1234567890".repeat(5)), CUT] },
  drawer: { name: "Apri cassetto", build: () => [cmd([0x1b, 0x70, 0, 25, 250], "ESC p 0 25 250  impulso cassetto")] },
  // Solo i tagli di base: gli altri si provano uno alla volta.
  cuts: { name: "Tagli: confronto (4 scontrini)", build: () => [...INIT, ...["cut0", "cut1", "cut65", "cut66"].flatMap(cutTest)] },
  ...Object.fromEntries(Object.entries(CUTS).map(([k, [name]]) =>
    [k, { name: "Taglio: " + name, build: () => [...INIT, ...cutTest(k)] }])),
};

function buildExample(name, printer) {
  if (!EXAMPLES[name]) throw new Error("Esempio sconosciuto: " + name);
  return EXAMPLES[name].build(printer).join("\n");
}

// ---------- anteprima ----------

const PC858_CHARS = Object.fromEntries(Object.entries(PC858).map(([ch, b]) => [b, ch]));
const toChar = (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : PC858_CHARS[b] || "\u25a1");

const cutNote = (m) => {
  const kind = [0, 48, 65, 97, 103].includes(m) ? "totale" : [1, 49, 66, 98, 104].includes(m) ? "parziale" : "non valido";
  return `✂ taglio ${kind}` + (m === 97 || m === 98 ? " prenotato" : m === 103 || m === 104 ? " e riavvolgimento" : "");
};

/**
 * Interpreta i byte come farebbe la stampante, in modo approssimato.
 * Restituisce righe { align, spans: [{ text, bold, underline, invert, w, h }] } e note { note }.
 */
function preview(source) {
  const b = parse(source);
  const out = [];
  const reset = () => ({ bold: false, underline: false, invert: false, w: 1, h: 1 });
  let style = reset(), align = 0, spans = [], qr = "";
  const flush = () => { out.push({ align, spans }); spans = []; };
  const note = (t) => { if (spans.length) flush(); out.push({ align, note: t }); };
  const str = (from, to) => b.slice(from, to).map(toChar).join("");
  let i = 0;
  while (i < b.length) {
    const c = b[i], d = b[i + 1], n = b[i + 2];
    if (c === 0x0a) { flush(); i++; continue; }
    if (c === 0x10) { note(`Stato in tempo reale (DLE ${hex(d ?? 0)})`); i += 3; continue; }
    if (c >= 0x20) {
      const last = spans[spans.length - 1];
      if (last && last.style === style) last.text += toChar(c);
      else spans.push({ ...style, style, text: toChar(c) });
      i++;
      continue;
    }
    if (c !== 0x1b && c !== 0x1d) { i++; continue; }
    if (n === undefined && !(c === 0x1b && [0x40, 0x69, 0x6d].includes(d))) { note("Comando incompleto alla fine"); break; }
    let len = 3;
    if (c === 0x1b && d === 0x40) { style = reset(); align = 0; len = 2; }
    else if (c === 0x1b && (d === 0x69 || d === 0x6d)) { note("✂ taglio parziale"); len = 2; }
    else if (c === 0x1b && d === 0x61) align = n % 48;
    else if (c === 0x1b && d === 0x45) style = { ...style, bold: !!(n & 1) };
    else if (c === 0x1b && d === 0x2d) style = { ...style, underline: n % 48 > 0 };
    else if (c === 0x1b && d === 0x64) { flush(); for (let k = 1; k < n; k++) flush(); }
    else if (c === 0x1b && d === 0x70) { note("Impulso cassetto"); len = 5; }
    else if (c === 0x1b && (d === 0x74 || d === 0x4d)) { /* tabella caratteri, font */ }
    else if (c === 0x1d && d === 0x21) style = { ...style, w: (n >> 4) + 1, h: (n & 7) + 1 };
    else if (c === 0x1d && d === 0x42) style = { ...style, invert: !!(n & 1) };
    else if (c === 0x1d && [0x48, 0x68, 0x77, 0x66, 0x72].includes(d)) { /* opzioni codice a barre, stato */ }
    else if (c === 0x1d && d === 0x56) { note(cutNote(n)); if (n >= 65) len = 4; }
    else if (c === 0x1d && d === 0x6b) {
      const end = n >= 65 ? i + 4 + b[i + 3] : b.indexOf(0, i + 3);
      const stop = end < 0 || Number.isNaN(end) ? b.length : end;
      note(`Codice a barre: ${str(n >= 65 ? i + 4 : i + 3, stop)}`);
      len = stop - i + (n >= 65 ? 0 : 1);
    } else if (c === 0x1d && d === 0x28) {
      const size = (b[i + 3] || 0) + (b[i + 4] || 0) * 256;
      if (n === 0x6b && b[i + 6] === 80) qr = str(i + 8, i + 5 + size);
      if (n === 0x6b && b[i + 6] === 81) note(`QR: ${qr}`);
      len = 5 + size;
    } else note(`Comando non interpretato: ${hex(c, d, n)}`);
    i += len;
  }
  if (spans.length) flush();
  return out.map((r) => (r.spans ? { align: r.align, spans: r.spans.map(({ style: _s, ...s }) => s) } : r));
}

// ---------- stato e invio ----------

/** Interpreta le risposte a DLE EOT 1, 2, 3 e 4 (null = nessuna risposta). */
function decodeStatus([printer, offline, error, paper]) {
  const on = (b, mask) => b !== null && (b & mask) !== 0;
  const problems = [];
  if (on(offline, 0x04)) problems.push("coperchio aperto");
  if (on(paper, 0x60) || on(offline, 0x20)) problems.push("carta finita");
  if (on(error, 0x08)) problems.push("errore taglierina");
  if (on(error, 0x20)) problems.push("errore grave: spegni e riaccendi");
  if (on(error, 0x40)) problems.push("testina surriscaldata, si riprende da sola");
  if (!problems.length && (on(printer, 0x08) || on(offline, 0x40))) problems.push("stampante offline");
  return {
    known: [printer, offline, error, paper].some((b) => b !== null),
    problems,
    warnings: !problems.length && on(paper, 0x0c) ? ["carta in esaurimento"] : [],
    raw: [printer, offline, error, paper],
  };
}

function target(printer) {
  if (!printer || !String(printer.ip || "").trim()) throw new Error("Imposta l'IP della stampante comande");
  return { host: String(printer.ip).trim(), port: Number(printer.port) || 9100 };
}

/** exchange({host, port, steps:[{data, expect, timeoutMs}]}) -> [[byte, …], …] */
async function readStatus(exchange, printer) {
  // Un comando in tempo reale alla volta: il successivo parte dopo la risposta.
  const steps = [1, 2, 3, 4].map((n) => ({ data: [0x10, 0x04, n], expect: 1, timeoutMs: 1500 }));
  const replies = await exchange({ ...target(printer), steps });
  return decodeStatus([0, 1, 2, 3].map((i) => (replies[i] && replies[i].length ? replies[i][0] : null)));
}

/**
 * Controlla lo stato, invia e attende conferma.
 * GS r 1 in coda: la stampante risponde solo dopo aver elaborato quanto precede.
 */
async function send(exchange, printer, source) {
  const data = parse(source);
  if (!data.length) throw new Error("Nessun comando da inviare");
  let status;
  try {
    status = await readStatus(exchange, printer);
  } catch (err) {
    return { success: false, message: `Stampante non raggiungibile: ${(err && err.message) || err}. Nulla è stato inviato.` };
  }
  if (status.problems.length)
    return { success: false, status, message: `Non inviato: ${status.problems.join(", ")}.` };
  let replies;
  try {
    replies = await exchange({ ...target(printer), steps: [{ data: [...data, 0x1d, 0x72, 1], expect: 1, timeoutMs: 10000 }] });
  } catch (err) {
    return { success: false, status, message: "Connessione persa durante l'invio: controlla se è uscita la stampa PRIMA di riprovare." };
  }
  const confirmed = !!(replies[0] && replies[0].length);
  return {
    success: true,
    confirmed,
    status,
    bytes: data.length,
    message: (confirmed ? "Stampa confermata" : "Inviata, ma la stampante non ha dato conferma: controlla la carta uscita") +
      (status.warnings.length ? ` (${status.warnings.join(", ")})` : "") + ".",
  };
}

module.exports = { wrap, now, parse, buildOrder, buildExample, preview, decodeStatus, readStatus, send, EXAMPLES };
