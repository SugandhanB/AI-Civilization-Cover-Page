import {createServer} from "node:http";
import {Readable} from "node:stream";
import {randomBytes} from "node:crypto";
import {fileURLToPath} from "node:url";
import {readFile} from "node:fs/promises";
import {resolve, extname, sep} from "node:path";
import {handle} from "./netlify-app/netlify/functions/api.mjs";
import {archiveObservation} from "./netlify-app/server/chronicle.mjs";
import {settings, sign, sessionCookie} from "./netlify-app/server/security.mjs";
const rows = new Map();
const db = {
  get: async key => rows.get(key),
  setJSON: async (key, data) => rows.set(key, data),
  list: async ({prefix}) => ({blobs: [...rows.keys()].filter(key => key.startsWith(prefix)).map(key => ({key}))}),
};
const secret = () => randomBytes(32).toString("hex");
const env = {OBSERVATORY_ADMIN_KEY: secret(), OBSERVATORY_SESSION_SECRET: secret(), OBSERVATORY_INGEST_TOKEN: secret()};
const sessionSecret = settings(env).session;
const root = fileURLToPath(new URL("./netlify-app/dist", import.meta.url));
await readFile(resolve(root, "index.html"));
const snapshot = {
  world: {name: "Aitizen Realm (sample data)", seed: 24, width: 50, height: 50},
  captured_at: new Date().toISOString(), received_at: Date.now(), tick: 3289, state: "PAUSED",
  buildings: [{id:"demo-structure",type:"HOUSE",x:12,y:19,progress:1}], citizens: [], population: 4, alerts: [],
  metrics: [{tick: 3289, resources_available: 24, population: 4}], supplies: {wood: 12, stone: 4},
  calendar: {day: 2, hour: 5, weather: "RAIN", season: "SPRING"},
};
const first = {...snapshot, tick: 3200, captured_at: snapshot.captured_at.slice(0,10) + "T00:00:00Z", population: 3};
await archiveObservation(db, first, null, []);
await archiveObservation(db, snapshot, first, [
  {id: "sample-birth", tick: 3270, severity: "INFO", title: "Citizen born", summary: "A new citizen joined the realm"},
  {id: "sample-weather", tick: 3280, severity: "WARNING", title: "Weather changed", summary: "Rain moved into the observed region", x: 12, y: 19},
]);
rows.set("snapshot/latest", snapshot);
createServer(async (req, res) => {
  try {
    if (req.method !== "GET") return res.writeHead(405).end();
    if (req.headers.host !== "127.0.0.1:8891") return res.writeHead(403).end();
    const url = new URL(req.url, "http://127.0.0.1:8891");
    if (url.pathname.startsWith("/api/")) {
      const cookie = sessionCookie(sign(sessionSecret)).split(";")[0];
      const reply = await handle(new Request(url, {headers: {cookie}, method: req.method}), () => db, env);
      res.writeHead(reply.status, Object.fromEntries(reply.headers));
      if (reply.body) Readable.fromWeb(reply.body).pipe(res);
      else res.end();
      return;
    }
    const path = resolve(root, "." + (["/", "/reports", "/reports/"].includes(url.pathname) ? "/index.html" : url.pathname));
    if (!path.startsWith(root + sep)) return res.writeHead(404).end();
    const data = await readFile(path);
    const mime = {".html":"text/html",".js":"text/javascript",".mjs":"text/javascript",".css":"text/css",".svg":"image/svg+xml"};
    res.writeHead(200, {
      "Content-Type": mime[extname(path)] ?? "application/octet-stream",
      "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'",
    });
    res.end(data);
  } catch {
    res.writeHead(404).end();
  }
}).listen(8891, "127.0.0.1", () => {
  console.log("Sample Reports ready at http://127.0.0.1:8891/reports");
});
