// Runs the real TypeScript sitemap modules with only the framework and network
// boundaries replaced. The `next/cache` stand-in keeps a successful value and
// hands later callers a JSON copy of it, as the real Data Cache does; it does not
// imitate stale-while-error (tests/sitemap-cache.integration.cjs proves that on
// a real Next.js build).
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..", "..");
const API_BASE = "https://api.example.test/api/";

function createHarness(api, { stubs = {} } = {}) {
  const modules = new Map();
  const cacheOptions = [];
  const cached = new Map();
  const errors = [];
  const fetchOptions = [];

  async function fetchStub(url, options) {
    fetchOptions.push({ url, options });
    const result = api.respond(url, options?.headers ?? {});
    // api.hold = { stores: promise }: the answer for that endpoint waits for the
    // promise, so a test can have several requests in flight at the same time.
    const held = api.hold?.[api.requests.at(-1).kind];
    if (held) await held;
    if (result.disconnect) throw new TypeError("fetch failed");
    const empty = result.status === 204 || (result.status >= 300 && result.status < 400);
    return new Response(empty ? null : result.body, {
      status: result.status,
      headers: result.status >= 300 && result.status < 400 ? { Location: "https://elsewhere.example.test/" } : {},
    });
  }

  function resolve(from, name) {
    const target = name.startsWith("@/") ? path.join(root, "src", name.slice(2))
      : name.startsWith(".") ? path.resolve(path.dirname(from), name) : null;
    if (!target) return null;
    for (const suffix of [".ts", ".tsx", path.sep + "index.ts"])
      if (fs.existsSync(target + suffix)) return target + suffix;
    throw new Error("Cannot resolve " + name + " from " + from);
  }

  function load(file) {
    const absolute = path.resolve(root, file);
    if (modules.has(absolute)) return modules.get(absolute).exports;
    const relative = path.relative(root, absolute).split(path.sep).join("/");
    const module = { exports: {} };
    modules.set(absolute, module);
    if (stubs[relative]) {
      module.exports = stubs[relative]({ fetch: fetchStub, base: API_BASE });
      return module.exports;
    }
    const source = ts.transpileModule(fs.readFileSync(absolute, "utf8"), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    const sandbox = {
      module, exports: module.exports,
      console: { ...console, error: (...args) => errors.push(args.map(String).join(" ")) },
      process: { env: { NEXT_PUBLIC_API_URL: API_BASE } },
      AbortSignal, Response, URL,
      // The settings client waits 3 s before its single retry; do not sleep in unit tests.
      setTimeout: fn => setTimeout(fn, 0),
      fetch: fetchStub,
      require: name => {
        if (name === "react") return { cache: fn => fn };
        if (name === "server-only") return {};
        if (name === "next/server") return { NextResponse: Response };
        if (name === "next/cache") return {
          unstable_cache: (fn, keys, options) => {
            cacheOptions.push({ keys, options });
            return async (...args) => {
              const key = JSON.stringify([keys, args]);
              if (cached.has(key)) return JSON.parse(cached.get(key));
              const value = await fn(...args);
              cached.set(key, JSON.stringify(value));
              return value;
            };
          },
        };
        const resolved = resolve(absolute, name);
        return resolved ? load(resolved) : require(name);
      },
    };
    vm.runInNewContext(source, sandbox, { filename: absolute });
    return module.exports;
  }

  // GET one sitemap route file; `page` is the raw [page] segment for paged routes.
  async function get(routeFile, page) {
    const handler = load(routeFile).GET;
    const response = page === undefined ? await handler()
      : await handler(new Request("https://couponake.com/sitemap/"), { params: Promise.resolve({ page }) });
    const headers = {};
    response.headers.forEach((value, key) => { headers[key] = value; });
    return { status: response.status, headers, body: await response.text() };
  }

  return { load, get, cacheOptions, errors, fetchOptions };
}

module.exports = { createHarness, API_BASE, root };
