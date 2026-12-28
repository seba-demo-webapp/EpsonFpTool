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

const SIZES = { normal: [1, 1], tall: [1, 2], big: [2, 2] };

/**
 * order: { text | items, ref, covers, waiter, number, note, time, layout: { size, split } }
 * Restituisce righe { text, align, bold, invert, w, h } oppure { cut: true }.
 */
function layoutOrder(printer, order) {
  const cols = Number(printer.columns) || 48;
  const { size = "tall", split = false } = order.layout || {};
  const [w, h] = SIZES[size] || SIZES.tall;
  const width = Math.floor(cols / w);
  const courses = order.text !== undefined ? parseOrder(order.text)
    : [{ title: "", items: order.items.map((it) => ({ ...it, notes: [] })) }];
  const rows = [];
  const add = (text, style = {}) => rows.push({ text, align: 0, bold: false, invert: false, w: 1, h: 1, ...style });
  const sep = (ch = "-") => add(ch.repeat(cols));
  const band = (text, style) => wrap(text, cols - 2).forEach((l) => {
    const left = Math.floor((cols - l.length) / 2);
    add(" ".repeat(left) + l + " ".repeat(cols - l.length - left), { invert: true, bold: true, ...style });
  });
  const pieces = (list) => list.flatMap((c) => c.items).reduce((n, it) => n + it.quantity, 0);

  const header = (turn) => {
    wrap((printer.name || "COMANDA").toUpperCase(), cols >> 1).forEach((l) => add(l, { align: 1, w: 2, h: 2 }));
    if (order.ref) wrap(order.ref, cols >> 1).forEach((l) => add(l, { align: 1, w: 2, h: 2, bold: true }));
    const info = [order.number && `Comanda ${order.number}`, order.covers && `Coperti ${order.covers}`, order.waiter && `Cam. ${order.waiter}`];
    const joined = info.filter(Boolean).join("  ");
    // Una riga sola se ci sta, altrimenti un dato per riga.
    (joined.length <= cols ? [joined] : info.filter(Boolean).flatMap((x) => wrap(x, cols))).filter(Boolean).forEach((l) => add(l, { align: 1 }));
    add(order.time, { align: 1 });
    if (turn) add(turn, { align: 1, bold: true });
    sep("=");
  };
  const dishes = (course) => course.items.forEach((it) => {
    const qty = `${it.quantity} x `;
    const pad = " ".repeat(qty.length);
    wrap(it.description, width - qty.length).forEach((l, i) => add((i ? pad : qty) + l, { w, h, bold: true }));
    it.notes.forEach((n) => wrap(n.text, cols - 5).forEach((l, i) =>
      n.alert ? add(` ${i ? "  " : ""}${l} `, { invert: true, bold: true }) : add(`    ${i ? "  " : ""}${l}`, { h: Math.min(h, 2) })));
  });
  const footer = (list, last) => {
    sep("=");
    if (order.note) wrap("NOTE: " + order.note, cols).forEach((l) => add(l, { bold: true }));
    add(`Pezzi: ${pieces(list)}`);
    if (last) add(last, { align: 1, bold: true });
    rows.push({ cut: true });
  };

  if (split && courses.length > 1) {
    courses.forEach((c, i) => {
      header(`USCITA ${i + 1} DI ${courses.length}`);
      if (c.title) band(c.title, { h: 2 });
      dishes(c);
      const next = courses[i + 1];
      footer([c], next ? `SEGUE${next.title ? ": " + next.title : ""}` : "FINE COMANDA");
    });
  } else {
    header();
    courses.forEach((c, i) => {
      if (i) { // staccata, così non si confonde con un avviso in negativo
        add("");
        band(`>>> SEGUE${c.title ? " " + c.title : ""} <<<`, { h: 2 });
        add("");
      }
      if (!i && c.title) add(c.title, { align: 1, bold: true, h: 2 });
      dishes(c);
    });
    footer(courses);
  }
  return rows;
}

module.exports = { wrap, parseOrder, layoutOrder };
