const express = require("express");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const QRCode = require("qrcode");
const { Server } = require("socket.io");
const { registerSignal } = require("./rooms");

const port = Number(process.env.PORT ?? 3001);
const app = express();
const server = http.createServer(app);
const io = new Server(server);

registerSignal(app, io, path.join(__dirname, "data", "rooms"));
app.use(express.static(path.join(__dirname, "public")));

function localAddresses() {
  try {
    const interfaces = Object.values(os.networkInterfaces()).flat();
    const addresses = interfaces.filter(address => address?.family === "IPv4" && !address.internal);
    return [...new Set(addresses.map(address => address.address))];
  } catch {
    return [];
  }
}

app.get("/api/network", (_request, response) => {
  response.json({ addresses: localAddresses() });
});

app.get("/api/qr", async (request, response) => {
  const target = request.query.text;
  if (typeof target !== "string" || !target || target.length > 500) {
    return response.status(400).send("Invalid QR text");
  }
  try {
    const image = await QRCode.toString(target, { type: "svg", margin: 4, width: 240 });
    response.type("image/svg+xml").send(image);
  } catch {
    response.status(500).send("Could not create QR code");
  }
});

server.on("error", error => {
  if (error.code !== "EADDRINUSE") throw error;
  console.error(`Port ${port} is already in use. Close that server or set PORT before starting Signal Room.`);
  process.exitCode = 1;
});

server.listen(port, "0.0.0.0", () => {
  const listeningPort = server.address().port;
  console.log(`Signal Room on this computer: http://localhost:${listeningPort}/`);
  for (const address of localAddresses()) {
    console.log(`Signal Room on Wi-Fi:         http://${address}:${listeningPort}/`);
  }
});
