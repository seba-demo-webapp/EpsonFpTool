const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cassa", {
  getConfig: () => ipcRenderer.invoke("config:get"),
  setConfig: (cfg) => ipcRenderer.invoke("config:set", cfg),
  printReceipt: (input) => ipcRenderer.invoke("printer:receipt", input),
  dailyClose: () => ipcRenderer.invoke("printer:dailyClose"),
  getFlags: () => ipcRenderer.invoke("cfg:flags"),
  buildConfig: (kind, payload) => ipcRenderer.invoke("cfg:build", { kind, payload }),
  sendConfig: (xml) => ipcRenderer.invoke("cfg:send", xml),
  kitchenSend: (...args) => ipcRenderer.invoke("kitchen:send", args),
  kitchenPreview: (...args) => ipcRenderer.invoke("kitchen:preview", args),
  kitchenStatus: (...args) => ipcRenderer.invoke("kitchen:status", args),
  kitchenLayouts: (...args) => ipcRenderer.invoke("kitchen:layouts", args),
  kitchenOrder: (...args) => ipcRenderer.invoke("kitchen:order", args),
  kitchenExample: (...args) => ipcRenderer.invoke("kitchen:example", args),
});
