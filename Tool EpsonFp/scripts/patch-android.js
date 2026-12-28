// La stampante parla HTTP in chiaro sulla LAN, che Android blocca di default.
const fs = require("fs");
const path = require("path");

const file = path.join(__dirname, "../android/app/src/main/AndroidManifest.xml");
const xml = fs.readFileSync(file, "utf-8");
if (!xml.includes("usesCleartextTraffic")) {
  const out = xml.replace("<application", '<application\n        android:usesCleartextTraffic="true"');
  if (out === xml) throw new Error("AndroidManifest.xml: <application> non trovato");
  fs.writeFileSync(file, out);
}

// Plugin nativo per le stampanti comande (TCP 9100).
const src = path.join(__dirname, "../mobile/android");
const dst = path.join(__dirname, "../android/app/src/main/java/it/rtepson/cassa");
fs.cpSync(src, dst, { recursive: true });
