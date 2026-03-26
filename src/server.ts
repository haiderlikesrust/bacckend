import { createServer } from "node:http";
import { createApp } from "./app.js";
import { loadEnv } from "./config/env.js";
import { initSocket } from "./socket.js";

const env = loadEnv();
const app = createApp();
const httpServer = createServer(app);
initSocket(httpServer);

httpServer.listen(env.PORT, () => {
  console.log(`Macrofy API listening on port ${env.PORT}`);
});
