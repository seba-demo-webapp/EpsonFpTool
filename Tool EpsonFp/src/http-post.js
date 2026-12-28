/** POST HTTP per Electron; non segue i redirect (stesso contratto usato su Android). */
const http = require("http");

module.exports = ({ host, port, path, headers, body, timeoutMs }) => new Promise((resolve, reject) => {
  const data = Buffer.from(body, "utf-8");
  const req = http.request(
    { host, port, path, method: "POST", timeout: timeoutMs, headers: { ...headers, "Content-Length": data.length } },
    (res) => {
      let out = "";
      res.setEncoding("utf-8");
      res.on("data", (c) => (out += c));
      res.on("end", () => resolve({ status: res.statusCode, body: out }));
      res.on("error", reject);
    });
  req.on("timeout", () => req.destroy(new Error("tempo scaduto")));
  req.on("error", reject);
  req.end(data);
});
