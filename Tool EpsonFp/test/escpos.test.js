const test = require("node:test");
const assert = require("node:assert");
const net = require("node:net");
const esc = require("../src/escpos");
const { exchange } = require("../src/tcp");

/** Stampante finta: risponde a DLE EOT n e a GS r 1. */
function fakePrinter({ status = [0x16, 0x12, 0x12, 0x12], confirm = true } = {}) {
  const got = [];
  const srv = net.createServer((s) => s.on("error", () => {}).on("data", (d) => {
    if (d[0] === 0x10 && d[1] === 4) { if (status) s.write(Buffer.from([status[d[2] - 1]])); return; }
    got.push(...d);
    if (confirm && d.subarray(-3).equals(Buffer.from([0x1d, 0x72, 1]))) s.write(Buffer.from([0]));
  }));
  return new Promise((r) => srv.listen(0, "127.0.0.1", () =>
    r({ got, printer: { name: "Cucina", ip: "127.0.0.1", port: srv.address().port, columns: 42 }, close: () => srv.close() })));
}

test("formato leggibile -> byte", () => {
  assert.deepStrictEqual(esc.parse('1b 40 ; init "non testo"\n"A;\\"è€" 0A'), [0x1b, 0x40, 0x41, 0x3b, 0x22, 0x8a, 0xd5, 0x0a]);
  assert.throws(() => esc.parse("1B 4"), /Riga 1/);
  for (const name of Object.keys(esc.EXAMPLES)) assert.ok(esc.parse(esc.buildExample(name, { name: "X", ip: "1" })).length);
});

test("comanda: righe entro la larghezza, niente prezzi", () => {
  const src = esc.buildOrder({ name: "Cucina", columns: 42 }, {
    ref: "TAVOLO 1", note: "senza cipolla", time: "ora", blocks: require("../src/order").PRESETS.big.blocks,
    items: [{ quantity: 2, description: "PIZZA CON UN NOME MOLTO MOLTO LUNGO", unitPrice: 7.77 }],
  });
  assert.match(src, /"2 PIZZA CON UN NOME"/);
  assert.match(src, /senza cipolla/);
  assert.doesNotMatch(src, /7[.,]77/);
  for (const r of esc.preview(src).filter((x) => x.spans))
    assert.ok(r.spans.reduce((n, x) => n + x.text.length * x.w, 0) <= 42, JSON.stringify(r));
});

test("invio confermato", async () => {
  const p = await fakePrinter();
  const r = await esc.send(exchange, p.printer, '1B 40 "CIAO" 0A');
  p.close();
  assert.deepStrictEqual([r.success, r.confirmed], [true, true]);
  assert.strictEqual(Buffer.from(p.got).toString("latin1"), "\x1b@CIAO\n\x1dr\x01");
});

test("carta finita, coperchio aperto: non invia", async () => {
  const p = await fakePrinter({ status: [0x1e, 0x36, 0x12, 0x72] });
  const r = await esc.send(exchange, p.printer, '"X" 0A');
  p.close();
  assert.strictEqual(r.success, false);
  assert.match(r.message, /coperchio aperto, carta finita/);
  assert.strictEqual(p.got.length, 0);
  assert.deepStrictEqual(esc.decodeStatus([0x16, 0x12, 0x12, 0x1e]).warnings, ["carta in esaurimento"]);
});

test("stampante spenta", async () => {
  const p = await fakePrinter();
  await new Promise((r) => { p.close(); setTimeout(r, 50); });
  assert.match((await esc.send(exchange, p.printer, '"X"')).message, /non raggiungibile/);
});

test("anteprima: stili, note e comandi sconosciuti", () => {
  const rows = esc.preview('1B 40 1B 61 01 1D 21 11 1B 45 01 "CIAO €" 0A 1D 56 42 00 1F 1B 7A 01');
  assert.deepStrictEqual(rows[0], { align: 1, spans: [{ bold: true, underline: false, invert: false, w: 2, h: 2, text: "CIAO €" }] });
  assert.match(rows[1].note, /taglio/);
  assert.match(rows[2].note, /1B 7A 01/);
  const notes = esc.preview(esc.buildExample("codes", {})).filter((r) => r.note).map((r) => r.note);
  assert.deepStrictEqual(notes, ["Codice a barre: 800123456789", "Codice a barre: {BPROVA-12", "QR: https://example.com", "✂ taglio parziale"]);
});

test("prove di taglio: byte, anteprima e voci in elenco", () => {
  const notes = (k) => esc.preview(esc.buildExample(k, {})).filter((r) => r.note).map((r) => r.note);
  assert.deepStrictEqual(notes("cuts"), ["✂ taglio totale", "✂ taglio parziale", "✂ taglio totale", "✂ taglio parziale"]);
  assert.deepStrictEqual(notes("cut98"), ["✂ taglio parziale prenotato"]);
  assert.deepStrictEqual(notes("cut104"), ["✂ taglio parziale e riavvolgimento"]);
  assert.deepStrictEqual(notes("cuti"), ["✂ taglio parziale"]);
  assert.deepStrictEqual(esc.parse(esc.buildExample("cut66n", {})).slice(-4), [0x1d, 0x56, 66, 100]);
  const ui = require("fs").readFileSync(require("path").join(__dirname, "../renderer/renderer.js"), "utf8");
  for (const k of Object.keys(esc.EXAMPLES)) assert.match(ui, new RegExp(`\\b${k}: "`), k);
});
