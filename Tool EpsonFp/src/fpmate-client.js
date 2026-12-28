/**
 * Trasporto FPMate per il MAIN process di Electron: la richiesta HTTP parte da
 * Node, quindi NON è soggetta a CORS. L'XML è in fpmate-xml.js.
 */

const http = require("http");
const https = require("https");
const fp = require("./fpmate-xml");

/** POST XML alla stampante. */
function sendToPrinter(cfg, xml) {
  return new Promise((resolve) => {
    const lib = cfg.https ? https : http;
    const body = Buffer.from(fp.wrapSoap(xml), "utf-8");

    const req = lib.request(
      {
        host: cfg.ip,
        port: cfg.port ?? (cfg.https ? 443 : 80),
        path: fp.fpmatePath(cfg),
        method: "POST",
        headers: {
          "Content-Type": "text/xml; charset=utf-8",
          "Content-Length": body.length,
        },
        timeout: (cfg.timeoutMs ?? 10000) + 2000,
        rejectUnauthorized: false,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf-8");
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve(fp.toResult(res.statusCode, data)));
        res.on("error", (err) => resolve(fp.networkError(err)));
      }
    );

    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", (err) => resolve(fp.networkError(err)));
    req.end(body);
  });
}

module.exports = {
  sendToPrinter,
  printReceipt: (cfg, input) => sendToPrinter(cfg, fp.buildReceiptXml(input)),
  dailyClose: (cfg, operator = "1") => sendToPrinter(cfg, fp.buildDailyCloseXml(operator)),
};
