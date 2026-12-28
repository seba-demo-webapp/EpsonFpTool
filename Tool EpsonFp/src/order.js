/**
 * Comanda di cucina: testo semplice -> portate -> righe da stampare.
 * Le righe non dipendono dal protocollo: escpos.js ed epos.js le traducono.
 *
 *   ANTIPASTI:          titolo della portata
 *   2 TAGLIERE MISTO    quantità e piatto
 *   - SENZA AGLIO       variante (anche con +)
 *   ! CELIACO           avviso, stampato in negativo
 *   SEGUE PRIMI         chiude la portata e apre la successiva
 */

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

function parseOrder(text) {
  const courses = [{ title: "", items: [] }];
  String(text).split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (!line) return;
    const course = courses[courses.length - 1];
    const segue = line.match(/^segue\b[\s:]*(.*?):?$/i);
    if (segue) {
      if (!course.items.length) throw new Error(`Riga ${i + 1}: prima di SEGUE manca almeno un piatto`);
      courses.push({ title: segue[1], items: [] });
    } else if (/^[-+!]/.test(line)) {
      const item = course.items[course.items.length - 1];
      if (!item) throw new Error(`Riga ${i + 1}: la variante va scritta sotto un piatto`);
      const label = line.slice(1).trim();
      if (label) item.notes.push({ alert: line[0] === "!", text: `${line[0]} ${label}` });
    } else if (line.endsWith(":")) {
      if (course.items.length) throw new Error(`Riga ${i + 1}: per una nuova portata scrivi «SEGUE ${line.slice(0, -1)}»`);
      course.title = line.slice(0, -1).trim();
    } else {
      const m = line.match(/^(\d{1,3})\s*(?:x\s+)?\s*(\D.*)$/i);
      if (/^\d+$/.test(line) || (m && !Number(m[1]))) throw new Error(`Riga ${i + 1}: scrivi quantità e piatto`);
      course.items.push({ quantity: m ? Number(m[1]) : 1, description: m ? m[2].trim() : line, notes: [] });
    }
  });
  if (!courses[courses.length - 1].items.length)
    throw new Error(courses.length > 1 ? "Dopo l'ultimo SEGUE manca almeno un piatto" : "La comanda è vuota");
  return courses;
}

// ---------- disposizione ----------
//
// Una disposizione è un elenco di blocchi:
//   { kind: "text", text: "Tavolo {tavolo} | {ora}", ...stile }   "|" = a sinistra | a destra
//   { kind: "sep", text: "=" }   { kind: "blank" }   { kind: "qr", text, align }
//   { kind: "dishes", title, dish, note, alert, segue }           ognuno { text, ...stile }
// Stile: align left|center|right, size "LxA" (1-8), bold, underline, fill none|invert|band.
// Una riga con soli campi vuoti non esce; [tra quadre] sparisce solo quella parte.

const t = (text, style = {}) => ({ kind: "text", text, ...style });
const center = { align: "center" };

const standard = () => [
  t("{stampante}", { ...center, size: "2x2" }),
  t("{tavolo}", { ...center, size: "2x2", bold: true }),
  t("[Comanda {numero}]  [Coperti {coperti}]  [Cam. {cameriere}]", center),
  t("{data} {ora}", center),
  t("[USCITA {uscita} DI {uscite}]", { ...center, bold: true }),
  { kind: "sep", text: "=" },
  { kind: "dishes",
    title: { text: "{portata}", ...center, size: "1x2", bold: true },
    dish: { text: "{qta} x {piatto}", size: "1x2", bold: true },
    note: { text: "    {variante}", size: "1x2" },
    alert: { text: " {avviso} ", bold: true, fill: "invert" },
    segue: { text: ">>> SEGUE {portata} <<<", ...center, size: "1x2", bold: true, fill: "band", space: true } },
  { kind: "sep", text: "=" },
  t("NOTE: {note}", { bold: true }),
  t("Pezzi: {pezzi}"),
  t("{segue}", { ...center, bold: true }),
];

const PRESETS = {
  standard: { name: "Standard", blocks: standard() },
  big: { name: "Grande, da leggere da lontano", blocks: [
    t("{tavolo}", { ...center, size: "3x3", bold: true, fill: "band" }),
    t("{stampante} | {ora}", { size: "1x2" }),
    t("[Uscita {uscita}/{uscite}]", { ...center, size: "2x2" }),
    { kind: "blank" },
    { kind: "dishes",
      title: { text: "{portata}", ...center, size: "2x2", underline: true },
      dish: { text: "{qta} {piatto}", size: "2x2", bold: true },
      note: { text: "   {variante}", size: "1x2", bold: true },
      alert: { text: " {avviso} ", size: "2x2", bold: true, fill: "band" },
      segue: { text: "SEGUE {portata}", ...center, size: "2x2", bold: true, fill: "band", space: true } },
    { kind: "sep", text: "-" },
    t("{note}", { size: "1x2", bold: true }),
    t("{segue}", { ...center, size: "2x2" }),
  ] },
  compact: { name: "Compatta, poca carta", blocks: [
    t("{tavolo} | {ora}", { size: "1x2", bold: true }),
    t("[N. {numero}]  [Cop. {coperti}]  [{cameriere}] | {stampante}"),
    { kind: "sep", text: "-" },
    { kind: "dishes",
      title: { text: "{portata}", underline: true },
      dish: { text: "{qta} {piatto}", bold: true },
      note: { text: "   {variante}" },
      alert: { text: " {avviso} ", bold: true, fill: "invert" },
      segue: { text: "--- SEGUE {portata} ---", ...center, bold: true } },
    { kind: "sep", text: "-" },
    t("{note}", { bold: true }),
    t("[{uscita}/{uscite}]  {segue}", center),
  ] },
};

const FIELD = /\{([^{}]+)\}/g;
const key = (name) => name.trim().toLowerCase();

/** Sostituisce i {campi}. `null` se la riga aveva solo campi vuoti. */
function fill(template, values, keep = false) {
  let fields = 0, full = 0;
  const put = (part) => part.replace(FIELD, (_m, name) => {
    const v = String(values[key(name)] ?? "").trim();
    fields++;
    if (v) full++;
    return v || "\x00";
  });
  const text = String(template)
    .replace(/\[([^[\]]*\{[^[\]]*)\]/g, (_m, part) => { const v = put(part); return v.includes("\x00") ? "\x00" : "\x01" + v + "\x01"; });
  // I valori già inseriti non vanno riletti come campi.
  const out = text.split(/(\x01[^\x01]*\x01)/).map((p) => (p[0] === "\x01" ? p.slice(1, -1) : put(p))).join("");
  return fields && !full && !keep ? null : out.replace(/^(?: *\x00)+ */, "").replace(/ *\x00/g, "");
}

function style(s = {}) {
  const [w, h] = (/^[1-8]x[1-8]$/.test(s.size) ? s.size : "1x1").split("x").map(Number);
  return { align: Math.max(0, ["left", "center", "right"].indexOf(s.align)), bold: !!s.bold, underline: !!s.underline, fill: s.fill || "none", w, h };
}

const NEEDED = { dish: ["qta", "piatto"], note: ["variante"], alert: ["avviso"] };

/**
 * order: { text | items, ref, covers, waiter, number, note, time, custom, blocks, split }
 * Restituisce righe { text, align, bold, underline, invert, w, h }, { qr, align } o { cut: true }.
 */
function layoutOrder(printer, order) {
  const cols = Number(printer.columns) || 48;
  const blocks = order.blocks || PRESETS.standard.blocks;
  const dishBlock = blocks.find((b) => b.kind === "dishes");
  if (!dishBlock) throw new Error("Nella disposizione manca il blocco Piatti");
  for (const [part, names] of Object.entries(NEEDED))
    for (const name of names)
      if (![...String((dishBlock[part] || {}).text || "").matchAll(FIELD)].some((m) => key(m[1]) === name))
        throw new Error(`Nel blocco Piatti manca il campo {${name}}`);

  const courses = order.text !== undefined ? parseOrder(order.text)
    : [{ title: "", items: order.items.map((it) => ({ ...it, notes: [] })) }];
  const rows = [];

  /** Una riga già pronta: qui si applicano allineamento e sfondo. */
  const emit = (text, st) => {
    const width = Math.floor(cols / st.w);
    const { fill: bg, ...rest } = st;
    if (bg === "band") {
      const free = width - text.length;
      const left = [0, free >> 1, free][st.align];
      rows.push({ ...rest, align: 0, invert: true, text: " ".repeat(left) + text + " ".repeat(free - left) });
    } else rows.push({ ...rest, invert: bg === "invert", text });
  };
  const paragraph = (text, st) => {
    const width = Math.floor(cols / st.w);
    const lines = text.length <= width ? [st.align || st.fill === "band" ? text.trim() : text] : wrap(text, width);
    lines.forEach((l) => emit(l, st));
  };
  /** Testo con rientro: le righe a capo si allineano sotto il campo principale. */
  const hanging = (part, name, values, more = 0) => {
    const st = style(part);
    const width = Math.floor(cols / st.w);
    const at = [...part.text.matchAll(FIELD)].find((m) => key(m[1]) === name);
    const before = fill(part.text.slice(0, at.index), values) ?? "";
    const after = fill(part.text.slice(at.index + at[0].length), values) ?? "";
    const tail = after.trim() ? after : after.slice(0, 1);
    let prefix = before;
    if (width - before.length - more - tail.length < Math.min(8, width)) {
      // Non c'è posto accanto: quantità su una riga sua, testo intero sotto.
      if (before.trim()) wrap(before, width).forEach((l) => emit(l, st));
      prefix = "";
      more = 0;
    }
    const room = Math.max(1, width - prefix.length - more - tail.length);
    const lines = wrap(values[name], room);
    lines.forEach((l, i) => emit(((i ? " ".repeat(prefix.length + more) : prefix) + l + (i === lines.length - 1 || !tail.trim() ? tail : "")).slice(0, width), st));
  };

  const [date = "", hour = ""] = String(order.time || "").split(" ");
  const base = {
    ...Object.fromEntries(Object.entries(order.custom || {}).map(([k, v]) => [key(k), v])),
    stampante: (printer.name || "COMANDA").toUpperCase(), tavolo: order.ref, numero: order.number, coperti: order.covers,
    cameriere: order.waiter, note: order.note, data: date, ora: hour,
  };

  const printCourse = (c, first) => {
    if (first ? c.title : true) {
      const part = (first ? dishBlock.title : dishBlock.segue) || {};
      const text = fill(part.text || "", { ...base, portata: c.title }, !first);
      const blank = !first && part.space;
      if (blank) emit("", style());
      // Il cambio di portata si stampa sempre, anche se il testo è stato svuotato.
      if ((text && text.trim()) || !first) paragraph((text || "").trim() || "SEGUE", style(part));
      if (blank) emit("", style());
    }
    c.items.forEach((it) => {
      hanging(dishBlock.dish, "piatto", { ...base, qta: it.quantity, piatto: it.description });
      it.notes.forEach((n) => (n.alert
        ? hanging(dishBlock.alert, "avviso", { ...base, avviso: n.text }, 2)
        : hanging(dishBlock.note, "variante", { ...base, variante: n.text }, 2)));
    });
  };

  const sheet = (list, turn) => {
    const values = { ...base, ...turn, pezzi: list.flatMap((c) => c.items).reduce((n, it) => n + it.quantity, 0) };
    for (const b of blocks) {
      if (b.kind === "sep") emit((String(b.text || "-")[0]).repeat(cols), style());
      else if (b.kind === "blank") emit("", style());
      else if (b === dishBlock) list.forEach((c, i) => printCourse(c, !i));
      else if (b.kind === "qr") {
        const text = fill(b.text || "", values);
        if (text && text.trim()) rows.push({ qr: text.trim(), align: style(b).align });
      } else if (b.kind === "text") {
        const st = style(b);
        const width = Math.floor(cols / st.w);
        const [left, ...rest] = String(b.text || "").split("|");
        if (!rest.length) {
          const text = fill(left, values);
          if (text && text.trim()) paragraph(text, st);
          continue;
        }
        const l = (fill(left, values) || "").trim(), r = (fill(rest.join(" "), values) || "").trim();
        if (!l && !r) continue;
        if (l.length + r.length + (l && r ? 1 : 0) <= width) emit(l + " ".repeat(width - l.length - r.length) + r, { ...st, align: 0 });
        else { if (l) paragraph(l, { ...st, align: 0 }); if (r) paragraph(r, { ...st, align: 2 }); }
      }
    }
    rows.push({ cut: true });
  };

  if (order.split && courses.length > 1) courses.forEach((c, i) => {
    const next = courses[i + 1];
    sheet([c], { uscita: i + 1, uscite: courses.length, segue: next ? `SEGUE${next.title ? ": " + next.title : ""}` : "FINE COMANDA" });
  });
  else sheet(courses, {});
  return rows;
}

module.exports = { wrap, parseOrder, layoutOrder, PRESETS };
