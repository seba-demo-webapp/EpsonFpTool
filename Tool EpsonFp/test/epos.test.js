const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const epos = require("../src/epos");
const escpos = require("../src/escpos");
const post = require("../src/http-post");

/** Stampante finta: risponde al servizio ePOS-Print. */
async function fake({ status = 251658262, reply, http: code = 200 } = {}) {
  const got = [];
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const empty = /<epos-print [^>]*\/>/.test(body);
      if (!empty) got.push({ url: req.url, soap: req.headers.soapaction, body });
      res.writeHead(code, code === 302 ? { Location: "https://127.0.0.1/" } : {});
      res.end(`<s:Envelope xmlns:s="x"><s:Body><response xmlns="y" ${(!empty && reply) || `success="true" code="" status="${status}"`} battery="0" /></s:Body></s:Envelope>`);
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  return { got, printer: { name: "Cucina", ip: "127.0.0.1", httpPort: srv.address().port }, close: () => srv.close() };
}

test("ePOS: invio confermato con SOAP corretto", async () => {
  const p = await fake();
  const r = await epos.send(post, p.printer, epos.buildExample("test", p.printer));
  p.close();
  assert.deepStrictEqual([r.success, r.confirmed], [true, true]);
  assert.strictEqual(p.got.length, 1);
  assert.strictEqual(p.got[0].url, "/cgi-bin/epos/service.cgi?devid=local_printer&timeout=10000");
  assert.strictEqual(p.got[0].soap, '""');
  assert.match(p.got[0].body, /<s:Body>\s*<epos-print xmlns="http:\/\/www\.epson-pos\.com\/schemas\/2011\/03\/epos-print">/);
});

test("ePOS: carta finita non invia, errori spiegati", async () => {
  let p = await fake({ status: 252641308 }); // valore d'esempio del manuale
  let r = await epos.send(post, p.printer, epos.buildExample("test", p.printer));
  p.close();
  assert.match(r.message, /Non inviato: .*carta finita/);
  assert.strictEqual(p.got.length, 0);

  p = await fake({ reply: 'success="false" code="SchemaError" status="0"' });
  r = await epos.send(post, p.printer, epos.buildExample("error", p.printer));
  p.close();
  assert.match(r.message, /non ammesso \(SchemaError\)/);

  p = await fake({ http: 302 });
  r = await epos.send(post, p.printer, epos.buildExample("test", p.printer));
  p.close();
  assert.match(r.message, /https redirect.*Nulla è stato inviato/);

  await new Promise((s) => setTimeout(s, 50));
  r = await epos.send(post, p.printer, epos.buildExample("test", p.printer));
  assert.match(r.message, /non raggiungibile/);
});

test("ePOS: stessa anteprima della versione ESC/POS", () => {
  const prn = { name: "Cucina", ip: "1.2.3.4", columns: 48 };
  const order = { ref: "TAVOLO <1>", note: 'senza "cipolla" & aglio', time: "ora", items: [{ quantity: 2, description: "PIZZA MOLTO MOLTO MOLTO LUNGA" }] };
  const text = (rows) => rows.filter((r) => r.spans).map((r) => [r.align, r.spans]);
  assert.deepStrictEqual(text(epos.preview(epos.buildOrder(prn, order))), text(escpos.preview(escpos.buildOrder(prn, order))));
  for (const k of ["styles", "chars", "columns"])
    assert.deepStrictEqual(text(epos.preview(epos.buildExample(k, prn))), text(escpos.preview(escpos.buildExample(k, prn))), k);
});

test("ePOS: XML malformato rifiutato, voci in elenco", () => {
  for (const bad of ["<epos-print>", "<epos-print><text>a</cut></epos-print>", "<text/>", "<epos-print><text>a & b</text></epos-print>", "<epos-print><cut type=feed/></epos-print>", "<epos-print/><epos-print/>"])
    assert.throws(() => epos.parse(bad), /XML/, bad);
  const ui = require("fs").readFileSync(require("path").join(__dirname, "../renderer/renderer.js"), "utf8").split("EPOS_KINDS = {")[1].split("};")[0];
  for (const k of Object.keys(epos.EXAMPLES)) {
    assert.match(ui, new RegExp(`\\b${k}: "`), k);
    assert.ok(epos.preview(epos.buildExample(k, { ip: "1" })).length, k);
  }
});
