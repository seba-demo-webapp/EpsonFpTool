/** Stampanti comande: sceglie fra ESC/POS (TCP 9100) ed ePOS-Print XML (HTTP). */
const escpos = require("./escpos");
const epos = require("./epos");
const { PRESETS } = require("./order");

const isXml = (source) => /^\s*</.test(source);

module.exports = ({ exchange, post }) => ({
  send: async (printer, source) => (isXml(source) ? epos.send(post, printer, source) : escpos.send(exchange, printer, source)),
  preview: async (source) => (isXml(source) ? epos : escpos).preview(source),
  status: async (printer, proto) => (proto === "epos" ? epos.readStatus(post, printer) : escpos.readStatus(exchange, printer)),
  layouts: async () => PRESETS,
  order: async (printer, order, proto) => (proto === "epos" ? epos : escpos).buildOrder(printer, order),
  example: async (name, printer, proto) => (proto === "epos" ? epos : escpos).buildExample(name, printer),
});
