// Equivalente di preload.js + main.js per Android: espone window.cassa e usa
// CapacitorHttp (HTTP nativo, quindi niente CORS).
import { CapacitorHttp } from "@capacitor/core";
import fp from "../src/fpmate-xml.js";
import cfgClient from "../src/config-client.js";

const KEY = "cassa-config";
const DEFAULTS = { ip: "192.168.1.251", https: false, timeoutMs: 10000, operator: "1", devid: "local_printer" };

function loadConfig() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) };
  } catch {
    return { ...DEFAULTS };
  }
}

async function send(xml) {
  const cfg = loadConfig();
  const timeout = fp.httpTimeout(cfg, xml);
  try {
    const res = await CapacitorHttp.post({
      url: `http://${cfg.ip}${fp.fpmatePath(cfg)}`,
      headers: { "Content-Type": "text/xml; charset=utf-8" },
      data: fp.wrapSoap(xml),
      responseType: "text",
      connectTimeout: timeout,
      readTimeout: timeout,
    });
    return fp.toResult(res.status, String(res.data ?? ""));
  } catch (err) {
    return fp.networkError(err);
  }
}

window.cassa = {
  platform: "android",
  getConfig: async () => loadConfig(),
  setConfig: async (cfg) => {
    localStorage.setItem(KEY, JSON.stringify(cfg));
    return loadConfig();
  },
  printReceipt: async (input) => send(fp.buildReceiptXml({ operator: loadConfig().operator, ...input })),
  dailyClose: async () => send(fp.buildDailyCloseXml(loadConfig().operator)),
  getFlags: async () => cfgClient.FLAGS,
  buildConfig: async (kind, payload) => cfgClient.buildConfig(kind, payload),
  sendConfig: async (xml) => cfgClient.withDecoded(await send(xml), xml),
};
