const { app, BrowserWindow, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const fpmate = require("./src/fpmate-client");
const cfgClient = require("./src/config-client");
const escpos = require("./src/escpos");
const { exchange } = require("./src/tcp");

const CONFIG_PATH = path.join(app.getPath("userData"), "config.json");

function loadConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_PATH, "utf-8"));
  } catch {
    return { ip: "192.168.1.251", https: false, timeoutMs: 10000, operator: "1", devid: "local_printer" };
  }
}

function saveConfig(cfg) {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(cfg, null, 2), "utf-8");
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 780,
    minWidth: 820,
    minHeight: 600,
    title: "Cassa RT Epson",
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  win.loadFile(path.join(__dirname, "renderer", "index.html"));
}

app.whenReady().then(() => {
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

// ---- IPC: la comunicazione con la stampante avviene QUI (niente CORS) ----

ipcMain.handle("config:get", () => loadConfig());

ipcMain.handle("config:set", (_e, cfg) => {
  saveConfig(cfg);
  return loadConfig();
});

ipcMain.handle("printer:receipt", async (_e, input) => {
  const cfg = loadConfig();
  return fpmate.printReceipt(cfg, { operator: cfg.operator, ...input });
});

ipcMain.handle("printer:dailyClose", async () => {
  const cfg = loadConfig();
  return fpmate.dailyClose(cfg, cfg.operator);
});

// ---- Configurazione stampante ----

// Genera l'XML (senza inviarlo): serve a popolare il riquadro modificabile.
ipcMain.handle("cfg:flags", () => cfgClient.FLAGS);

ipcMain.handle("cfg:build", (_e, { kind, payload }) => cfgClient.buildConfig(kind, payload));

// Invia un XML grezzo (quello mostrato/eventualmente modificato nel riquadro).
ipcMain.handle("cfg:send", async (_e, xml) => {
  const cfg = loadConfig();
  const res = await fpmate.sendToPrinter(cfg, xml);
  return cfgClient.withDecoded(res, xml);
});

// ---- Stampanti comande (ESC/POS su TCP 9100) ----
ipcMain.handle("kitchen:send", (_e, { printer, source }) => escpos.send(exchange, printer, source));
ipcMain.handle("kitchen:status", (_e, printer) => escpos.readStatus(exchange, printer));
ipcMain.handle("kitchen:order", (_e, { printer, order }) => escpos.buildOrder(printer, order));
ipcMain.handle("kitchen:example", (_e, { name, printer }) => escpos.buildExample(name, printer));
ipcMain.handle("kitchen:preview", (_e, source) => escpos.preview(source));
