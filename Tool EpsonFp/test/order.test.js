const test = require("node:test");
const assert = require("node:assert");
const { parseOrder, layoutOrder } = require("../src/order");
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
const order = (layout) => ({ text, ref: "TAVOLO 12", covers: "4", waiter: "MARIO", number: "15", time: "ora", note: "FRETTA", layout });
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
  for (const columns of [35, 42, 48]) for (const size of ["normal", "tall", "big"]) for (const split of [false, true]) {
    const p = { ...prn, columns }, o = order({ size, split });
    for (const r of layoutOrder(p, o)) if (!r.cut) assert.ok(r.text.length * r.w <= columns, `${columns} ${size}: ${r.text}`);
    const rows = (x) => x.filter((r) => r.spans);
    assert.deepStrictEqual(rows(epos.preview(epos.buildOrder(p, o))), rows(escpos.preview(escpos.buildOrder(p, o))));
  }
});
