// Sitemap data and routes (#41): an API failure must never become an empty 200.
// The real TypeScript modules run against a paginating fake API. What this file
// cannot prove is "a failed refresh keeps the last good copy": that needs the
// real Next.js cache and lives in tests/sitemap-cache.integration.cjs.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createFakeApi, KINDS } = require("./helpers/sitemap-fake-api.cjs");
const { createHarness, API_BASE } = require("./helpers/sitemap-harness.cjs");
const { cases, datasets, golden, lf, route } = require("./helpers/sitemap-golden.cjs");

const SUCCESS_CACHE = "public, s-maxage=3600, stale-while-revalidate=86400";
const listCalls = api => api.calls.stores + api.calls.blogs + api.calls.countries + api.calls.categories;
const endpoints = {
  stores: page => API_BASE + "stores/all-stores?page=" + page + "&per_page=50",
  blogs: page => API_BASE + "blogs?page=" + page + "&per_page=300",
  countries: page => API_BASE + "home/countries-meta?page=" + page + "&per_page=300",
  categories: page => API_BASE + "home/categories-data?page=" + page + "&per_page=300",
};
const body = (api, kind, page) => JSON.parse(api.respond(endpoints[kind](page)).body);
// The fields of a store the routes print besides the slug, as the loader declares them.
const STORE_FIELDS = { image: "uri", content_updated_at: "text" };
// [route file, raw [page] segment, the lists the route reads]
const routes = [
  [route(""), undefined, ["stores", "blogs"]],
  [route("main"), undefined, []],
  [route("countries"), undefined, ["countries"]],
  [route("categories"), undefined, ["categories"]],
  [route("stores"), undefined, ["stores"]],
  [route("stores-images"), undefined, ["stores"]],
  [route("blogs"), undefined, ["blogs"]],
  [route("stores/[page]"), "2", ["stores"]],
  [route("stores-images/[page]"), "2", ["stores"]],
  [route("blogs/[page]"), "2", ["blogs"]],
];
function assertUnavailable(response, label) {
  assert.equal(response.status, 503, label);
  assert.equal(response.headers["cache-control"], "no-store", label);
  assert.equal(response.headers["retry-after"], "300", label);
  assert.equal(response.body, "", label);
}

test("every route reproduces main's XML byte for byte, cold and from the cache", async () => {
  for (const [name, dataset, file, page] of cases) {
    const api = createFakeApi(datasets[dataset]);
    const harness = createHarness(api);
    const cold = await harness.get(file, page);
    assert.equal(cold.status, 200, name);
    assert.equal(lf(cold.body), golden(name), name + " (cold)");
    assert.equal(cold.headers["cache-control"], SUCCESS_CACHE, name);
    assert.equal(cold.headers["content-type"],
      file === route("") ? "application/xml; charset=utf-8" : "application/xml", name);
    const before = { ...api.calls };
    // The second read comes back from the cache as JSON (null, not undefined).
    const warm = await harness.get(file, page);
    assert.equal(lf(warm.body), golden(name), name + " (warm)");
    assert.deepEqual(api.calls, before, name + " made API calls when warm");
  }
});

test("no sitemap route is prerendered: the index opts out of the metadata-route default", () => {
  // Next.js prerenders app/sitemap/route.ts (a "metadata route") at build time and
  // stores whatever a later refresh returns, a 503 included. The integration test
  // checks the build itself; this keeps the opt-out from being removed unnoticed.
  const harness = createHarness(createFakeApi(datasets.a));
  assert.equal(harness.load(route("")).dynamic, "force-dynamic");
  for (const [file] of routes) {
    const module = harness.load(file);
    assert.equal(module.revalidate, undefined, file);
    assert.equal(module.generateStaticParams, undefined, file);
    if (file !== route("")) assert.equal(module.dynamic, undefined, file);
  }
});

test("the validator accepts every page the API can legitimately send", () => {
  const api = createFakeApi(datasets.b);
  const { validateListPage } = createHarness(api).load("src/lib/sitemap-utils.ts");
  for (const page of [1, 2, 3]) // 3 = last partial page (20 of 120)
    assert.equal(validateListPage(body(api, "stores", page), "stores", "pagination", page, "slug", 50).items.length, page === 3 ? 20 : 50);
  // Out of range: Laravel answers 200 with an empty list and the real totals.
  assert.equal(validateListPage(body(api, "stores", 4), "stores", "pagination", 4, "slug", 50).items.length, 0);
  assert.equal(validateListPage(body(api, "blogs", 2), "blogs", "pagination", 2, "slug", 300).items.length, 5);
  for (const page of [1, 2]) validateListPage(body(api, "countries", page), "data", "meta", page, "name");
  // A store may lack a logo or a date (null, absent or ""), as on main. Page 1 of
  // the dataset already has a null image and a null date.
  const sparse = body(api, "stores", 1);
  delete sparse.stores[0].image;
  delete sparse.stores[0].content_updated_at;
  sparse.stores[1].image = "";
  sparse.stores[1].content_updated_at = "";
  assert.equal(validateListPage(sparse, "stores", "pagination", 1, "slug", 50, STORE_FIELDS).items.length, 50);
  for (const page of [1, 2, 3]) validateListPage(body(api, "categories", page), "data", "pagination", page, "slug");
  // An empty site: Laravel reports last_page 1, the countries endpoint reports 0.
  const empty = createFakeApi({ stores: 0, blogs: 0, countries: 0, categories: 0 });
  assert.equal(body(empty, "stores", 1).pagination.last_page, 1);
  assert.equal(body(empty, "countries", 1).meta.last_page, 0);
  validateListPage(body(empty, "stores", 1), "stores", "pagination", 1, "slug", 50);
  validateListPage(body(empty, "blogs", 1), "blogs", "pagination", 1, "slug", 300);
  validateListPage(body(empty, "countries", 1), "data", "meta", 1, "name");
  validateListPage(body(empty, "categories", 1), "data", "pagination", 1, "slug");
});

test("the validator rejects broken and self-contradicting responses", () => {
  const api = createFakeApi(datasets.b);
  const { validateListPage } = createHarness(api).load("src/lib/sitemap-utils.ts");
  const stores = (value, page = 1) => () => validateListPage(value, "stores", "pagination", page, "slug", 50, STORE_FIELDS);
  const good = () => body(api, "stores", 1);
  const meta = { current_page: 1, last_page: 3, per_page: 50, total: 120 };
  const withMeta = change => ({ ...good(), pagination: { ...meta, ...change } });
  const withStores = list => ({ ...good(), stores: list });
  const withFirst = change => withStores([{ ...good().stores[0], ...change }, ...good().stores.slice(1)]);
  assert.doesNotThrow(stores(good()));
  const broken = {
    "null": null,
    "a list instead of an object": [],
    "{}": {},
    "list missing": { pagination: meta },
    "list not an array": { stores: {}, pagination: meta },
    "entry without slug": withStores([{ id: 1 }, ...good().stores.slice(1)]),
    "entry with a blank slug": withStores([{ slug: "  " }, ...good().stores.slice(1)]),
    "entry with a numeric slug": withStores([{ slug: 7 }, ...good().stores.slice(1)]),
    "entry that is not an object": withStores(["store-1", ...good().stores.slice(1)]),
    // Values the routes cannot print. Dropping one silently would shrink the image
    // sitemap behind a 200; caching one would make encodeURI throw on every request.
    "slug with an unpaired surrogate": withFirst({ slug: "bad-\ud800-entry" }),
    "numeric image": withFirst({ image: 12345 }),
    "image that is an object": withFirst({ image: { url: "https://cdn.example.test/1.webp" } }),
    "image false": withFirst({ image: false }),
    "image with an unpaired surrogate": withFirst({ image: "https://cdn.example.test/\ud800.webp" }),
    "numeric date": withFirst({ content_updated_at: 1766500000 }),
    "date that is a list": withFirst({ content_updated_at: ["2026-12-01"] }),
    "pagination missing": { stores: good().stores },
    "pagination null": { stores: good().stores, pagination: null },
    "string numbers": withMeta({ last_page: "3", total: "120", per_page: "50" }),
    "string last_page only": withMeta({ last_page: "3" }),
    "fractional total": withMeta({ total: 120.5 }),
    "negative total": withMeta({ total: -1 }),
    "per_page 0": withMeta({ per_page: 0 }),
    // Reviewer cases: an empty first page while the API still reports stores.
    "empty, last_page 0, total 3597, no per_page": { stores: [], pagination: { last_page: 0, total: 3597 } },
    "empty, last_page 0, total 3597, full meta": { stores: [], pagination: { current_page: 1, last_page: 0, per_page: 50, total: 3597 } },
    "items with last_page 0": withMeta({ last_page: 0 }),
    "last_page 1 with total 3597": { stores: good().stores, pagination: { current_page: 1, last_page: 1, per_page: 50, total: 3597 } },
    "empty page inside the range": withStores([]),
    "one entry short": withStores(good().stores.slice(0, 49)),
    "one entry too many": withStores([...good().stores, { slug: "extra" }]),
    // A failure envelope sent as HTTP 200 with an empty, self-consistent list.
    "success false with an empty consistent list": { success: false, stores: [], pagination: { current_page: 1, last_page: 1, per_page: 50, total: 0 } },
    "status error with an empty consistent list": { status: "error", stores: [], pagination: { current_page: 1, last_page: 1, per_page: 50, total: 0 } },
    "consistent page but per_page 10": { stores: good().stores.slice(0, 10), pagination: { current_page: 1, last_page: 12, per_page: 10, total: 120 } },
  };
  for (const [label, value] of Object.entries(broken)) assert.throws(stores(value), /Sitemap data/, label);
  // The API ignored the page parameter and answered page 5 with page 1.
  assert.throws(stores(good(), 5), /wrong current_page/);
  // The pagination object is required on all four endpoints.
  for (const [kind, { listKey, metaKey }] of Object.entries(KINDS)) {
    const value = body(api, kind, 1);
    delete value[metaKey];
    assert.throws(() => validateListPage(value, listKey, metaKey, 1, kind === "countries" ? "name" : "slug"), /is missing/, kind);
  }
  const country = body(api, "countries", 1);
  country.data[1] = { name: null, meta: {} };
  assert.throws(() => validateListPage(country, "data", "meta", 1, "name"), /entry without a usable name/);
  const lone = body(api, "countries", 1);
  lone.data[0] = { name: "\ud800", meta: {} };
  assert.throws(() => validateListPage(lone, "data", "meta", 1, "name"), /entry without a usable name/);
});

test("the loaders read anonymously, without the fetch cache, under their own cache keys and tags", async () => {
  const api = createFakeApi(datasets.b);
  const harness = createHarness(api);
  for (const [file, page] of routes) assert.equal((await harness.get(file, page)).status, 200, file);
  const lists = harness.fetchOptions.filter(request => !request.url.endsWith("/home"));
  assert.ok(lists.length >= 7);
  for (const { url, options } of lists) {
    assert.equal(options.cache, "no-store", url);
    assert.equal(options.redirect, "manual", url);
    assert.equal(options.credentials, "omit", url);
    assert.equal(options.next, undefined, url);
    assert.equal(JSON.stringify(options.headers), JSON.stringify({ Accept: "application/json", "Accept-Language": "ar" }), url);
  }
  const options = Object.fromEntries(harness.cacheOptions
    .filter(entry => String(entry.keys[0]).startsWith("sitemap-"))
    .map(entry => [entry.keys[0], entry]));
  for (const name of ["stores", "blogs", "countries", "categories"]) {
    const entry = options["sitemap-" + name + "-v1"];
    assert.equal(entry.keys[1], API_BASE, name);
    assert.equal(entry.options.revalidate, 3600, name);
    assert.equal(JSON.stringify(entry.options.tags), JSON.stringify(["sitemap-" + name]), name);
  }
  assert.equal(JSON.stringify(lists.map(request => request.url).filter(url => url.includes("countries")).sort()),
    JSON.stringify([endpoints.countries(1), endpoints.countries(2)]));
});

test("a test copy of the loaders cannot share cache entries or tags with the routes", () => {
  const harness = createHarness(createFakeApi(datasets.a));
  harness.load("src/lib/sitemap-utils.ts").createSitemapLoaders(1, "-probe");
  const probe = harness.cacheOptions.filter(entry => String(entry.keys[0]).endsWith("-probe"));
  assert.equal(probe.length, 4);
  for (const entry of probe) {
    assert.equal(entry.options.revalidate, 1);
    assert.ok(entry.options.tags.every(tag => tag.endsWith("-probe")));
  }
});

test("countries and categories are assembled from every page, in order, or not at all", async () => {
  const api = createFakeApi(datasets.a);
  const utils = createHarness(api).load("src/lib/sitemap-utils.ts");
  assert.equal(JSON.stringify(await utils.getAllCountries()), JSON.stringify(api.data.countries.map(country => country.name)));
  assert.equal(JSON.stringify(await utils.getAllCategories()), JSON.stringify(api.data.categories.map(category => category.slug)));
  assert.equal(api.calls.countries, 2);
  assert.equal(api.calls.categories, 3);

  // More than 50 pages: refuse after the first read instead of truncating.
  const huge = createFakeApi({ countries: 0 });
  huge.data.countries = Array.from({ length: 51 }, (_, i) => ({ name: "Country " + i, meta: {} }));
  huge.smallPageCap = 1;
  await assert.rejects(createHarness(huge).load("src/lib/sitemap-utils.ts").getAllCountries(), /too many pages/);
  assert.equal(huge.calls.countries, 1);

  // The list changed between two pages. Every page is self-consistent, so only
  // the comparison with page 1 can notice it.
  const changes = {
    total: api => { api.data.categories.push({ id: 99, name: "New", slug: "new" }); },        // 7 → 8, still 3 pages
    last_page: api => { api.data.categories.push(...["x", "y", "z"].map(slug => ({ slug }))); }, // 7 → 10, 4 pages
  };
  for (const [what, change] of Object.entries(changes)) {
    const moving = createFakeApi(datasets.a);
    const respond = moving.respond;
    moving.respond = (url, headers) => {
      if (url.includes("categories-data") && url.includes("page=2")) change(moving);
      return respond(url, headers);
    };
    await assert.rejects(createHarness(moving).load("src/lib/sitemap-utils.ts").getAllCategories(),
      /changed while it was being read/, what);
  }
  // Page size changed between pages (4 items: page 1 of 2+2, page 2 of 3+1):
  // same total and last_page, but an item would be lost.
  const resized = createFakeApi({ categories: 4 });
  resized.smallPageCap = 2;
  const respond = resized.respond;
  resized.respond = (url, headers) => {
    if (url.includes("categories-data") && url.includes("page=2")) resized.smallPageCap = 3;
    return respond(url, headers);
  };
  await assert.rejects(createHarness(resized).load("src/lib/sitemap-utils.ts").getAllCategories(),
    /changed while it was being read/);
});

test("a cold failure of anything a route reads is an uncached 503, never an empty 200", async () => {
  const failures = ["disconnect", "status:500", "status:503", "status:302", "status:204", "status:404",
    "bad-json", "empty-object", "partial", "gpt-p1", "gpt-p1-full", "agy-1", "failed-flag"];
  for (const [file, page, kinds] of routes) {
    for (const kind of kinds) {
      const modes = [...failures, "key-surrogate",
        ...(kind === "stores" || kind === "blogs" ? ["per-page-10", "date-number"] : []),
        ...(kind === "stores" ? ["image-number", "image-surrogate"] : [])];
      for (const mode of modes) {
        const api = createFakeApi(datasets.b);
        api.modes[kind] = mode;
        const harness = createHarness(api);
        assertUnavailable(await harness.get(file, page), file + " with " + kind + " " + mode);
        assert.ok(harness.errors.some(line => line.startsWith("[sitemap] " + kind + " refresh failed")), file + " log");
        // Not cached: the next request reads again and succeeds.
        api.modes[kind] = "ok";
        assert.equal((await harness.get(file, page)).status, 200, file + " recovery after " + mode);
      }
    }
    // Settings are read by all ten routes.
    for (const mode of ["disconnect", "status:503", "bad-json", "empty-object"]) {
      const api = createFakeApi(datasets.b);
      api.modes.settings = mode;
      const harness = createHarness(api);
      assertUnavailable(await harness.get(file, page), file + " with settings " + mode);
      api.modes.settings = "ok";
      assert.equal((await harness.get(file, page)).status, 200, file + " recovery after settings " + mode);
    }
  }
});

test("requests that miss the same list together share one API read, and a failed read is not kept", async () => {
  // Five routes print from page 1 of the stores list.
  const together = [[route("")], [route("stores")], [route("stores-images")],
    [route("stores/[page]"), "1"], [route("stores-images/[page]"), "1"]];
  const api = createFakeApi(datasets.a);
  const harness = createHarness(api);
  // Settings first, so the requests below wait on the stores read only.
  assert.equal((await harness.get(route("main"))).status, 200);
  const failed = () => harness.errors.filter(line => line.startsWith("[sitemap] stores refresh failed")).length;
  // A failing read first: the good read after it proves the failure was not kept.
  for (const mode of ["status:503", "bad-json", "ok"]) {
    api.modes.stores = mode;
    let release;
    api.hold = { stores: new Promise(resolve => { release = resolve; }) };
    const calls = api.calls.stores, logged = failed();
    const pending = together.map(([file, page]) => harness.get(file, page));
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(api.calls.stores, calls + 1, mode + ": five requests in flight, one API read");
    release();
    for (const response of await Promise.all(pending)) {
      if (mode === "ok") assert.equal(response.status, 200, mode);
      else assertUnavailable(response, mode);
    }
    assert.equal(api.calls.stores, calls + 1, mode);
    assert.equal(failed(), logged + (mode === "ok" ? 0 : 1), mode + ": one log line per failed read");
  }
  api.hold = undefined;
  // A different page is a different read.
  const calls = api.calls.stores;
  await Promise.all([harness.get(route("stores/[page]"), "2"), harness.get(route("stores-images/[page]"), "2"),
    harness.get(route("stores/[page]"), "3")]);
  assert.equal(api.calls.stores, calls + 2);
});

test("the API answering another page than the one asked for is a failure", async () => {
  for (const file of [route("stores/[page]"), route("stores-images/[page]"), route("blogs/[page]")]) {
    const api = createFakeApi(datasets.b);
    api.modes.stores = api.modes.blogs = "wrong-page";
    assertUnavailable(await createHarness(api).get(file, "2"), file);
  }
});

test("a route never depends on a list it does not print", async () => {
  for (const [file, page, kinds] of routes) {
    const api = createFakeApi(datasets.b);
    for (const kind of Object.keys(KINDS)) if (!kinds.includes(kind)) api.modes[kind] = "status:503";
    assert.equal((await createHarness(api).get(file, page)).status, 200, file);
    for (const kind of Object.keys(KINDS)) if (!kinds.includes(kind)) assert.equal(api.calls[kind], 0, file + " read " + kind);
  }
  // The main sitemap reads no list at all.
  const api = createFakeApi(datasets.a);
  api.setLists("status:503");
  const response = await createHarness(api).get(route("main"));
  assert.equal(lf(response.body), golden("main"));
  assert.equal(listCalls(api), 0);
});

test("the index does not fetch a section that is switched off", async () => {
  for (const [flag, kind] of [["blogs", "blogs"], ["stores", "stores"]]) {
    const api = createFakeApi(datasets.b);
    api.flags = { [flag]: "off" };
    api.modes[kind] = "status:503";
    const response = await createHarness(api).get(route(""));
    assert.equal(response.status, 200, flag);
    assert.equal(api.calls[kind], 0, flag);
    assert.equal(response.body.includes("/sitemap/" + kind + "/1/"), false, flag);
    assert.equal(response.body.includes("/sitemap/" + (kind === "blogs" ? "stores" : "blogs") + "/1/"), true, flag);
  }
});

test("switched-off sitemaps keep their 404 and read no list", async () => {
  const expected = {
    super_site: routes.map(([file]) => file),
    stores: [route("stores"), route("stores-images"), route("stores/[page]"), route("stores-images/[page]")],
    blogs: [route("blogs"), route("blogs/[page]")],
    countries: [route("countries")],
    categories: [route("categories")],
  };
  for (const [flag, files] of Object.entries(expected)) {
    for (const [file, page] of routes) {
      const api = createFakeApi(datasets.b);
      api.flags = { [flag]: "off" };
      const response = await createHarness(api).get(file, page);
      if (!files.includes(file)) { assert.equal(response.status, 200, flag + " off: " + file); continue; }
      assert.equal(response.status, 404, flag + " off: " + file);
      // Bodies as on main: only /sitemap/blogs answers with text.
      assert.equal(response.body, file === route("blogs") ? "Sitemap disabled" : "", file);
      assert.equal(listCalls(api), 0, flag + " off: " + file + " read a list");
    }
  }
});

test("page segments answer exactly as on main, and junk shares the page-1 cache entry", async () => {
  const paged = [
    [route("stores/[page]"), "stores", "stores-1", "stores-2", "stores-out-of-range", "a"],
    [route("stores-images/[page]"), "stores", "stores-images-1", "stores-images-2", "stores-images-out-of-range", "a"],
    [route("blogs/[page]"), "blogs", "blogs-1", "blogs-2", "blogs-out-of-range", "b"],
  ];
  for (const [file, kind, first, second, outOfRange, dataset] of paged) {
    const api = createFakeApi(datasets[dataset]);
    const harness = createHarness(api);
    // parseInt: "abc" → NaN, "1.5" → 1, "01" → 1; 0 and negatives are not pages.
    for (const segment of ["abc", "0", "-1", "1.5", "01", "", "NaN"])
      assert.equal(lf((await harness.get(file, segment)).body), golden(first), file + " " + JSON.stringify(segment));
    assert.equal(api.calls[kind], 1, file + ": junk segments must reuse page 1");
    assert.equal(lf((await harness.get(file, "2abc")).body), golden(second), file + " 2abc");
    assert.equal(api.calls[kind], 2);
    // Far out of range, and a number too long to be finite: no API call at all.
    for (const segment of ["1000001", "9".repeat(400)]) {
      const response = await harness.get(file, segment);
      assert.equal(response.status, 200);
      assert.equal(lf(response.body), golden(outOfRange), file + " " + segment.slice(0, 8));
    }
    assert.equal(api.calls[kind], 2, file + ": impossible pages must not reach the API");
    // The largest page that is still looked up.
    await harness.get(file, "1000000");
    assert.equal(api.calls[kind], 3);
  }
});

test("a missing logo or date survives the cache without changing the output", async () => {
  const api = createFakeApi(datasets.a);
  const utils = createHarness(api).load("src/lib/sitemap-utils.ts");
  for (const read of ["cold", "warm"]) {
    const data = await utils.getAllStoresData(1);
    assert.equal(data.images[2], "", read);            // store 3 has no logo
    assert.equal(data.lastmods[3], undefined, read);   // store 4 has no content date
    assert.equal(data.storesSlugs.length, 50, read);
    assert.equal(data.totalPages, 3, read);
  }
  assert.equal(api.calls.stores, 1);
  assert.equal(JSON.stringify(await utils.getAllStoresData(4)), JSON.stringify({ images: [], totalPages: 0, storesSlugs: [], lastmods: [] }));
  assert.equal(JSON.stringify(await utils.getAllBlogsData(1)), JSON.stringify({ slugs: [], lastmods: [], totalPages: 1 }));
});
