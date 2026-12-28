const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fp = require("../src/fpmate-xml");
const cfg = require("../src/config-client");
const client = require("../src/fpmate-client");

const items = [{ description: "PANE & <VINO>", quantity: 3, unitPrice: 1.1, department: 1 }];

test("tipo e indice di pagamento", () => {
  const xml = (payment) => fp.buildReceiptXml({ items, payment });
  assert.match(xml("cash"), /payment="3\.30" paymentType="0" index="0"/);
  assert.match(xml("card"), /paymentType="2" index="1"/);
  assert.match(xml("ticket"), /paymentType="3" index="1"/);
  assert.match(xml("cash"), /PANE &amp; &lt;VINO&gt;/);
  assert.throws(() => xml("boh"));
});

test("totale in centesimi", () => {
  assert.strictEqual(fp.totalOf([{ quantity: 1, unitPrice: 0.1 }, { quantity: 1, unitPrice: 0.2 }]), 0.3);
});

test("campi di configurazione a larghezza fissa ed escape", () => {
  const xml = cfg.buildConfig("card", { index: 1, description: "A&B" });
  const data = xml.match(/data="([^"]*)"/)[1].replace("&amp;", "&");
  assert.strictEqual(data.length, 22);
  const dep = cfg.buildConfig("department", { number: 1, description: "BAR", vatGroup: 2 });
  assert.strictEqual(dep.match(/data="([^"]*)"/)[1].length, 72);
  assert.throws(() => cfg.buildConfig("boh", {}));
});

test("invio HTTP con envelope SOAP e gestione errori", async () => {
  let seen;
  const srv = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      seen = { url: req.url, body };
      res.end('<response success="true" code="" status="2"/>');
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const c = { ip: "127.0.0.1", port: srv.address().port, timeoutMs: 1000 };
  const ok = await client.printReceipt(c, { items, payment: "cash" });
  assert.strictEqual(ok.success, true);
  assert.match(seen.url, /devid=local_printer&timeout=1000/);
  assert.match(seen.body, /<s:Body>\s*<printerFiscalReceipt>/);
  await new Promise((r) => srv.close(r));
  assert.strictEqual((await client.dailyClose(c)).code, "NETWORK_ERROR");
});

test("Scontrino Smart: 1-133 e 1-132 prima dell'apertura", () => {
  const xml = fp.buildReceiptXml({ items, payment: "card", receipt: { mode: "digital", email: "a@b.it" } });
  assert.match(xml, /command="1133" data="010102"/);
  assert.strictEqual(xml.match(/command="1132" data="([^"]*)"/)[1].length, 2 + 2 + 256);
  assert.ok(xml.indexOf("1132") < xml.indexOf("beginFiscalReceipt"));
  assert.throws(() => fp.buildReceiptXml({ items, payment: "card", receipt: { mode: "both", email: "x" } }));
  assert.doesNotMatch(fp.buildReceiptXml({ items, payment: "card" }), /directIO/);
});

test("risposte degli esempi ufficiali", () => {
  const ok = fp.parseResponse(`<response success="true" code="" status="2"><addInfo>
    <fiscalReceiptNumber>2</fiscalReceiptNumber><zRepNumber>39</zRepNumber></addInfo></response>`);
  assert.deepStrictEqual([ok.success, ok.receiptNumber, ok.zRepNumber], [true, "2", "39"]);
  const ko = fp.parseResponse('<response success="false" code="PRINTER ERROR" status="17"></response>');
  assert.match(ko.message, /17: operazione impossibile ora/);
  assert.match(fp.parseResponse('<response success="false" code="FP_NO_ANSWER" status="0"/>').message, /esito sconosciuto/);
});

test("la chiusura Z attende la trasmissione", () => {
  const xml = fp.buildDailyCloseXml();
  assert.match(xml, /timeout="60000"/);
  assert.ok(fp.httpTimeout({ timeoutMs: 10000 }, xml) > 60000);
});
