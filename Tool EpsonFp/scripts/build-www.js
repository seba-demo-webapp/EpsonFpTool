// Prepara www/ per Capacitor: stessa UI del desktop + bridge Android.
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const root = path.join(__dirname, "..");
const www = path.join(root, "www");
const TAG = '<script src="renderer.js"></script>';

fs.rmSync(www, { recursive: true, force: true });
fs.cpSync(path.join(root, "renderer"), www, { recursive: true });

const index = path.join(www, "index.html");
const html = fs.readFileSync(index, "utf-8");
if (!html.includes(TAG)) throw new Error("index.html: script renderer.js non trovato");
fs.writeFileSync(index, html.replace(TAG, '<script src="bridge.js"></script>\n' + TAG));

esbuild.buildSync({
  entryPoints: [path.join(root, "mobile", "bridge.js")],
  outfile: path.join(www, "bridge.js"),
  bundle: true,
  format: "iife",
  target: "es2020",
});
