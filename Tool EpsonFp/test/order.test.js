const test = require("node:test");
const assert = require("node:assert");
const { parseOrder, layoutOrder, PRESETS } = require("../src/order");
const escpos = require("../src/escpos");
const epos = require("../src/epos");

const text = `ANTIPASTI:
1 TAGLIERE
2x BRUSCHETTE AL POMODORO FRESCO E BASILICO DELL'ORTO
- SENZA AGLIO
segue primi

2 RISOTTO
! CELIACO
PANE`;
const prn = { name: "Cucina", columns: 42 };
const order = (layout) => ({ text, ref: "TAVOLO 12", covers: "4", waiter: "MARIO", number: "15", time: "ora", note: "FRETTA", ...layout });
const texts = (rows) => rows.filter((r) => !r.cut).map((r) => r.text.trim());

test("comanda: portate, varianti e avvisi", () => {
  const [a, b] = parseOrder(text);
  assert.deepStrictEqual([a.title, b.title], ["ANTIPASTI", "primi"]);
  assert.strictEqual(a.items[1].quantity, 2);
  assert.deepStrictEqual(a.items[1].notes, [{ alert: false, text: "- SENZA AGLIO" }]);
  assert.deepStrictEqual(b.items.map((i) => [i.quantity, i.description, i.notes.length]), [[2, "RISOTTO", 1], [1, "PANE", 0]]);
  for (const [bad, re] of [["", /vuota/], ["- X", /Riga 1: la variante/], ["SEGUE", /Riga 1/], ["1 A\nSEGUE", /ultimo SEGUE/], ["1 A\nPRIMI:", /«SEGUE PRIMI»/], ["3", /quantità e piatto/]])
    assert.throws(() => parseOrder(bad), re, bad);
});

test("comanda: foglio unico o uno per portata", () => {
  const one = layoutOrder(prn, order());
  assert.strictEqual(one.filter((r) => r.cut).length, 1);
  assert.ok(texts(one).includes(">>> SEGUE primi <<<"));
  const at = texts(one).indexOf(">>> SEGUE primi <<<");
  assert.deepStrictEqual([texts(one)[at - 1], texts(one)[at + 1]], ["", ""]);
  assert.ok(texts(one).includes("Comanda 15  Coperti 4  Cam. MARIO"));
  assert.ok(texts(one).includes("Pezzi: 6"));
  const many = layoutOrder(prn, order({ split: true }));
  assert.strictEqual(many.filter((r) => r.cut).length, 2);
  for (const t of ["USCITA 1 DI 2", "SEGUE: primi", "USCITA 2 DI 2", "FINE COMANDA"]) assert.ok(texts(many).includes(t), t);
});

test("comanda: sempre entro la larghezza, uguale nei due protocolli", () => {
  for (const columns of [35, 42, 48]) for (const size of Object.keys(PRESETS)) for (const split of [false, true]) {
    const p = { ...prn, columns }, o = order({ blocks: PRESETS[size].blocks, split });
    for (const r of layoutOrder(p, o)) if (!r.cut) assert.ok(r.text.length * r.w <= columns, `${columns} ${size}: ${r.text}`);
    const rows = (x) => x.filter((r) => r.spans);
    assert.deepStrictEqual(rows(epos.preview(epos.buildOrder(p, o))), rows(escpos.preview(escpos.buildOrder(p, o))));
  }
});

test("disposizione: campi, parti facoltative, due colonne e sfondi", () => {
  const dishes = PRESETS.standard.blocks.find((b) => b.kind === "dishes");
  const lines = (blocks, more = {}) => layoutOrder({ name: "Bar", columns: 20 }, { items: [{ quantity: 1, description: "X" }], time: "oggi 10:30", ref: "T1", ...more, blocks: [...blocks, dishes] })
    .filter((r) => !r.cut).slice(0, -1);
  const text = (x) => ({ kind: "text", text: x });
  assert.deepStrictEqual(lines([text("Zona: {Zona}"), text("{tavolo}|{ora}"), text("[Cop. {coperti}]  [Zona {zona}]")], { custom: { zona: "{ora}" } }).map((r) => r.text),
    ["Zona: {ora}", "T1             10:30", "Zona {ora}"]);
  assert.deepStrictEqual(lines([text("Coperti {coperti}"), text("[Zona {zona}]"), text("   ")]), []);
  const [band] = lines([{ ...text("{tavolo}"), size: "3x3", fill: "band", align: "center", underline: true }]);
  assert.deepStrictEqual(band, { text: "  T1  ", align: 0, bold: false, underline: true, invert: true, w: 3, h: 3 });
  assert.deepStrictEqual(lines([{ kind: "qr", text: "tav={tavolo}", align: "center" }]), [{ qr: "tav=T1", align: 1 }]);
});

test("disposizione: piatti e cambio portata non si perdono", () => {
  const dishes = PRESETS.standard.blocks.find((b) => b.kind === "dishes");
  assert.throws(() => layoutOrder(prn, order({ blocks: [] })), /manca il blocco Piatti/);
  assert.throws(() => layoutOrder(prn, order({ blocks: [{ ...dishes, dish: { text: "{piatto}" } }] })), /\{qta\}/);
  assert.throws(() => layoutOrder(prn, order({ blocks: [{ ...dishes, alert: { text: "!" } }] })), /\{avviso\}/);
  assert.ok(texts(layoutOrder(prn, order({ blocks: [{ ...dishes, segue: { text: "" } }] }))).includes("SEGUE"));
  // Anche con stili estremi si resta nella larghezza e il testo c'è tutto.
  for (const size of ["1x1", "3x3", "4x4", "8x8"]) {
    const big = (text) => ({ text, size, fill: "band" });
    const rows = layoutOrder({ name: "Cucina", columns: 35 }, order({ blocks: [{ kind: "dishes", title: big("{portata}"), dish: big("        {qta} x {piatto}"), note: big("      {variante}"), alert: big("{avviso}"), segue: big("SEGUE") }] }));
    for (const r of rows) if (!r.cut) assert.ok(r.text.length * r.w <= 35, size + r.text);
    const all = rows.filter((r) => !r.cut).map((r) => r.text).join("").replace(/\s/g, "");
    for (const word of ["2xBRUSCHETTEALPOMODOROFRESCOEBASILICODELL'ORTO", "SENZAAGLIO", "CELIACO"]) assert.ok(all.includes(word), `${size} ${word}: ${all}`);
  }
});
