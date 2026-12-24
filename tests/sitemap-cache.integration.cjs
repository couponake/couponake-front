// Sitemap cache behaviour on a real Next.js build (#41). The ten real route files
// run under `next start` against a loopback fake API; nothing here talks to the
// production API. What the unit tests cannot show is proven here: while a good copy
// exists, a failed refresh (tag invalidation or TTL expiry) keeps serving it, and
// without a good copy the answer is an uncached 503, never an empty 200.
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { createFakeApi, KINDS } = require("./helpers/sitemap-fake-api.cjs");
const { datasets, golden, lf } = require("./helpers/sitemap-golden.cjs");

const root = path.resolve(__dirname, "..");
const dir = fs.mkdtempSync(path.join(root, ".sitemap-test-"));
const nextBin = path.join(root, "node_modules/next/dist/bin/next");
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const SUCCESS_CACHE = "public, s-maxage=3600, stale-while-revalidate=86400";
// Dataset b: 120 stores (3 pages), 305 blogs (2 pages), 5 countries, 7 categories.
const api = createFakeApi(datasets.b);
// When each settings request reached the fake API (ms), to tell a retry from a first attempt.
const settingsAt = [];
const respond = api.respond;
api.respond = (url, headers) => {
  const result = respond(url, headers);
  if (api.requests.at(-1).kind === "settings") settingsAt.push(Date.now());
  return result;
};
// [path, golden file, the lists the route reads]
const routes = [
  ["/sitemap", "index-with-blogs", ["stores", "blogs"]],
  ["/sitemap/main", "main", []],
  ["/sitemap/countries", "countries", ["countries"]],
  ["/sitemap/categories", "categories", ["categories"]],
  ["/sitemap/stores", "stores", ["stores"]],
  ["/sitemap/stores-images", "stores-images", ["stores"]],
  ["/sitemap/blogs", "blogs", ["blogs"]],
  ["/sitemap/stores/2", "stores-2", ["stores"]],
  ["/sitemap/stores/3", "stores-3", ["stores"]],
  ["/sitemap/stores-images/2", "stores-images-2", ["stores"]],
  ["/sitemap/blogs/2", "blogs-2", ["blogs"]],
];
let next, logs = "";

function write(file, content) {
  const dest = path.join(dir, file);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, content);
}
const copy = file => write(file, fs.readFileSync(path.join(root, file), "utf8"));
const listen = server => new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
function run(args, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [nextBin, ...args], { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    child.stdout.on("data", data => output += data);
    child.stderr.on("data", data => output += data);
    child.on("error", reject);
    child.on("exit", code => code === 0 ? resolve(output) : reject(new Error(output)));
  });
}
const server = http.createServer((req, res) => {
  const result = api.respond(req.url, req.headers);
  const answer = () => {
    if (result.disconnect) return req.socket.destroy();
    res.writeHead(result.status, result.status >= 300 && result.status < 400
      ? { Location: "http://127.0.0.1:1/" } : { "Content-Type": "application/json" });
    res.end(result.status === 204 ? undefined : result.body);
  };
  // api.delayMs keeps a read in flight long enough for other requests to arrive.
  if (api.delayMs) setTimeout(answer, api.delayMs); else answer();
});

(async () => {
  const apiPort = await listen(server);
  const reserve = http.createServer();
  const port = await listen(reserve);
  await new Promise(resolve => reserve.close(resolve));
  const origin = "http://127.0.0.1:" + port;

  for (const file of [
    "src/lib/api-result.ts", "src/lib/indexing-settings.ts", "src/lib/sitemap-utils.ts",
    "src/lib/sitemap-response.ts", "src/services/GetSettingsRequest.ts",
    "src/services/getSitemapIndexingSettings.ts", "src/types/settingsEnum.ts",
    ...["", "main/", "countries/", "categories/", "stores/", "stores-images/", "blogs/",
      "stores/[page]/", "stores-images/[page]/", "blogs/[page]/"].map(name => "src/app/sitemap/" + name + "route.ts"),
  ]) copy(file);
  write("src/types/index.ts", "export type Settings = { menus: unknown[]; notifications: unknown[]; settings: { id: number; name: string; val: string }[] };");
  write("package.json", JSON.stringify({ private: true, dependencies: { next: "16.3.0", react: "19.2.3", "react-dom": "19.2.3" } }));
  // A junction needs no special privilege on Windows; elsewhere this is a plain symlink.
  fs.symlinkSync(fs.realpathSync(path.join(root, "node_modules")), path.join(dir, "node_modules"),
    process.platform === "win32" ? "junction" : "dir");
  write("next.config.js", "module.exports = { experimental: { cpus: 1 } };");
  write("tsconfig.json", JSON.stringify({
    compilerOptions: {
      strict: true, skipLibCheck: true, esModuleInterop: true,
      moduleResolution: "bundler", module: "esnext", target: "ES2017", jsx: "preserve",
      paths: { "@/*": ["./src/*"] },
    },
  }));
  write("src/app/layout.tsx", "export default function Layout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }");
  write("src/app/health/route.ts", 'export async function GET() { return new Response("ok"); }');
  write("src/app/invalidate/route.ts", `import { revalidateTag } from "next/cache";
export async function POST() {
  for (const tag of ["sitemap-stores", "sitemap-blogs", "sitemap-countries", "sitemap-categories", "site-settings", "home"])
    revalidateTag(tag, "max");
  return new Response("ok");
}`);
  // The same loaders with a 1 s lifetime and their own keys and tags: time-based
  // expiry can be tested without waiting an hour and without touching the entries
  // of the real routes.
  write("src/app/probe/route.ts", `import { createSitemapLoaders } from "@/lib/sitemap-utils";
export const dynamic = "force-dynamic";
const probe = createSitemapLoaders(1, "-probe");
export async function GET() {
  try {
    const [stores, countries] = await Promise.all([probe.storesPage(3), probe.countriesAll()]);
    return Response.json({ slugs: stores.slugs, countries });
  } catch {
    return new Response("", { status: 503 });
  }
}`);

  const env = {
    ...process.env, NEXT_TELEMETRY_DISABLED: "1", NODE_ENV: "production",
    NEXT_PUBLIC_API_URL: "http://127.0.0.1:" + apiPort + "/",
  };
  console.log("Building isolated Next.js sitemap fixture...");
  const build = await run(["build", "--webpack"], env);
  console.log(build.slice(-1800));
  // Nothing may be prerendered: a sitemap baked at build time (or stored by ISR)
  // would bypass the last-good-copy logic. Next.js does this to app/sitemap/route.ts
  // by default, because it treats that path as a metadata route.
  assert.equal(Object.values(api.calls).reduce((a, b) => a + b, 0), 0, "the build must not read the API");
  // Route table rows look like "├ ƒ /sitemap/main"; ƒ (U+0192) is "server-rendered on demand".
  const rows = build.split(/\r?\n/).map(line => /^\s*\S\s+(\S)\s+(\/sitemap\S*)/.exec(line)).filter(Boolean);
  assert.equal(rows.length, 10, "the route table must list the ten sitemap routes");
  for (const [, mark, route] of rows) assert.equal(mark, "ƒ", route + " is not server-rendered on demand");

  next = spawn(process.execPath, [nextBin, "start", "--hostname", "127.0.0.1", "--port", String(port)],
    { cwd: dir, env, stdio: ["ignore", "pipe", "pipe"] });
  next.stdout.on("data", data => logs += data);
  next.stderr.on("data", data => logs += data);
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(origin + "/health")).ok) break; } catch { }
    if (i === 99) throw new Error("Next did not start: " + logs.slice(-2500));
    await sleep(100);
  }
  const get = async route => {
    const response = await fetch(origin + route, { signal: AbortSignal.timeout(35000) });
    return { status: response.status, headers: response.headers, body: await response.text() };
  };
  const invalidate = async () => assert.equal((await fetch(origin + "/invalidate", { method: "POST" })).status, 200);
  const assertUnavailable = (response, label) => {
    assert.equal(response.status, 503, label);
    assert.equal(response.headers.get("cache-control"), "no-store", label);
    assert.equal(response.headers.get("retry-after"), "300", label);
    assert.equal(response.body, "", label);
  };
  const assertGolden = (response, name, label) => {
    assert.equal(response.status, 200, label);
    assert.equal(lf(response.body), golden(name), label);
    assert.equal(response.headers.get("cache-control"), SUCCESS_CACHE, label);
  };
  // Wait until a background refresh of every list really reached the API.
  const waitForCalls = async (before, kinds = Object.keys(KINDS)) => {
    for (let i = 0; i < 150 && kinds.some(kind => api.calls[kind] === before[kind]); i++) await sleep(100);
    for (const kind of kinds) assert.ok(api.calls[kind] > before[kind], "no refresh reached the API for " + kind);
    await sleep(400);
  };
  // Wait until the API has seen no request at all for quietMs.
  const quiet = async quietMs => {
    let seen = api.requests.length, since = Date.now();
    while (Date.now() - since < quietMs) {
      await sleep(100);
      if (api.requests.length !== seen) { seen = api.requests.length; since = Date.now(); }
    }
  };

  // 1. Nothing cached, API broken. A 200 with an unusable body is not retried by
  //    the settings client, so this stays fast.
  api.setAll("empty-object");
  for (const [route] of routes) assertUnavailable(await get(route), "cold, settings invalid: " + route);
  api.modes.settings = "ok";
  api.setLists("status:503");
  for (const [route, name, kinds] of routes) {
    if (kinds.length) assertUnavailable(await get(route), "cold, lists down: " + route);
    else assertGolden(await get(route), name, "cold, lists down: " + route);
  }
  for (const mode of ["disconnect", "bad-json", "gpt-p1", "agy-1", "partial", "failed-flag", "key-surrogate"]) {
    api.setLists(mode);
    for (const [route, , kinds] of routes) if (kinds.length) assertUnavailable(await get(route), "cold, " + mode + ": " + route);
  }
  console.log("PASS cold failures: uncached 503 with Retry-After on every route, never an empty 200");

  // 2. API healthy: the failures above were not cached, the output is main's XML.
  //    Five routes print from page 1 of the stores list; arriving together on a
  //    cold cache they share one API read (the settings are already cached).
  api.setAll("ok");
  api.delayMs = 300;
  const cold = { ...api.calls };
  const together = ["/sitemap", "/sitemap/stores", "/sitemap/stores-images", "/sitemap/stores/1", "/sitemap/stores-images/1"];
  for (const response of await Promise.all(together.map(get))) assert.equal(response.status, 200);
  assert.equal(api.calls.stores, cold.stores + 1, "five concurrent cold requests must share one read of stores page 1");
  assert.equal(api.calls.settings, cold.settings);
  api.delayMs = 0;
  console.log("PASS five concurrent cold requests for the same list page made one API read");
  for (const [route, name] of routes) assertGolden(await get(route), name, "first good read: " + route);
  const probeGood = await get("/probe");
  assert.equal(probeGood.status, 200);
  assert.equal(JSON.parse(probeGood.body).slugs.length, 20);
  assert.equal(JSON.parse(probeGood.body).countries.length, 5);
  let before = { ...api.calls };
  for (let i = 0; i < 20; i++) for (const [route, name] of routes) assertGolden(await get(route), name, "warm read: " + route);
  assert.deepEqual(api.calls, before);
  for (const { headers } of api.requests)
    assert.ok(!headers.cookie && !headers.authorization, "the sitemap must read the API anonymously");
  console.log("PASS recovery: byte-identical XML; 220 warm reads made 0 API requests");

  // 3. Every failure mode, each after an explicit invalidation of all sitemap tags.
  //    The first read after the invalidation starts the refresh; only a read made
  //    after that refresh has failed proves that the good copy survived it.
  //    In the first four modes the settings fail too. Their client retries a 5xx,
  //    a dropped connection or unparseable JSON once, 3 s later (RETRY_DELAYS_MS in
  //    src/lib/api-result.ts); a 200 with an unusable body is not retried. A list
  //    read is never retried. So "no API request for 3.6 s" means no refresh and no
  //    retry is still pending, both before the second round of reads and before the
  //    next mode starts.
  const logMark = logs.length;
  for (const mode of ["status:503", "disconnect", "bad-json", "empty-object", "gpt-p1", "gpt-p1-full", "agy-1", "partial", "wrong-page", "failed-flag", "key-surrogate", "image-number", "status:302", "status:204"]) {
    const retried = ["status:503", "disconnect", "bad-json"].includes(mode);
    const settingsDown = retried || mode === "empty-object";
    if (settingsDown) api.setAll(mode);
    else { api.modes.settings = "ok"; api.setLists(mode); }
    before = { ...api.calls };
    const settingsMark = settingsAt.length;
    await invalidate();
    for (const [route, name] of routes) assertGolden(await get(route), name, mode + ", read that starts the refresh: " + route);
    await waitForCalls(before);
    if (settingsDown) {
      await quiet(retried ? 3600 : 600);
      const seen = settingsAt.slice(settingsMark);
      assert.ok(seen.length >= 1, mode + ": no settings refresh reached the API");
      // Every route starts its own settings refresh, so a count cannot tell a retry
      // from a first attempt; the 3 s between the first and the last request can.
      if (retried) assert.ok(seen.at(-1) - seen[0] >= 2500, mode + ": the settings retry had not run before the second round of reads");
    }
    for (const [route, name] of routes) assertGolden(await get(route), name, mode + ", after the failed refresh: " + route);
    if (retried) await quiet(3600);
    console.log("PASS last good sitemap kept after a failed refresh: " + mode);
  }
  // Only what was logged during this phase counts: phase 1 logged failures too.
  for (const kind of Object.keys(KINDS))
    assert.ok(logs.slice(logMark).includes("[sitemap] " + kind + " refresh failed"), "failed refresh of " + kind + " was not logged");

  // 4. Time-based expiry (1 s) with the API still failing.
  api.setAll("status:503");
  await sleep(1300);
  before = { ...api.calls };
  assert.equal((await get("/probe")).body, probeGood.body);
  await waitForCalls(before, ["stores", "countries"]);
  const probeStale = await get("/probe");
  assert.equal(probeStale.status, 200);
  assert.equal(probeStale.body, probeGood.body);
  console.log("PASS expired entry keeps the last good list while the refresh fails");

  // 5. The API recovers with one more store: nothing was poisoned.
  api.setAll("ok");
  api.data.stores.push({ id: 121, slug: "store-121", store_name: "Store 121", image: null, content_updated_at: null });
  await invalidate();
  let page;
  for (let i = 0; i < 50; i++) {
    page = await get("/sitemap/stores/3");
    if (page.body.includes("/store-121/")) break;
    await sleep(200);
  }
  assert.equal(page.status, 200);
  assert.equal((page.body.match(/<loc>/g) || []).length, 21);
  assert.ok(page.body.includes("/store-121/"));
  for (let i = 0; i < 50; i++) {
    page = await get("/probe");
    if (JSON.parse(page.body).slugs.length === 21) break;
    await sleep(200);
  }
  assert.equal(JSON.parse(page.body).slugs.length, 21);
  console.log("PASS a new store appears after the API recovers");
  console.log("INTEGRATION PASSED");
})().catch(error => { console.error(error); console.error(logs.slice(-3000)); process.exitCode = 1; }).finally(async () => {
  if (next) {
    const closed = new Promise(resolve => next.once("exit", resolve));
    next.kill("SIGTERM");
    await closed;
  }
  await new Promise(resolve => server.close(resolve));
  // Only remove the temporary fixture this test created, never application data.
  if (path.dirname(dir) !== root || !path.basename(dir).startsWith(".sitemap-test-")) throw new Error("Unsafe fixture path");
  fs.rmSync(dir, { recursive: true, force: true });
});
