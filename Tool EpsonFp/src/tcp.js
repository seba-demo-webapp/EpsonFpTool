/** Scambio TCP grezzo per Electron (stesso contratto del plugin Android RawTcp). */
const net = require("net");

function exchange({ host, port, steps, connectTimeoutMs = 4000 }) {
  return new Promise((resolve, reject) => {
    const replies = [];
    let received = [];
    let timer;
    let step = -1;
    const socket = net.connect({ host, port });
    const finish = (err) => {
      clearTimeout(timer);
      if (err) { socket.destroy(); reject(err); } else { socket.end(); resolve(replies); }
    };
    const next = () => {
      clearTimeout(timer);
      if (step >= 0) replies.push(received);
      received = [];
      if (++step === steps.length) return finish();
      const s = steps[step];
      socket.write(Buffer.from(s.data));
      timer = setTimeout(next, s.timeoutMs); // nessuna risposta: si prosegue
    };
    timer = setTimeout(() => finish(new Error("tempo scaduto")), connectTimeoutMs);
    socket.on("connect", next);
    socket.on("data", (d) => {
      received.push(...d);
      if (step >= 0 && step < steps.length && received.length >= steps[step].expect) next();
    });
    socket.on("error", finish);
    socket.on("close", () => { if (step < steps.length) finish(new Error("connessione chiusa")); });
  });
}

module.exports = { exchange };
