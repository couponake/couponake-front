// A small paginating fake of the API endpoints the sitemap reads. It follows the
// backend controllers: Laravel's paginator for stores, blogs and categories, and
// the hand-written paging of the countries endpoint (last_page 0 when empty,
// current_page clamped). Used by the unit tests (as a function) and by the
// integration test (behind a loopback HTTP server). It never talks to a network.
const SETTING_NAMES = ["super_site", "categories", "stores", "countries", "blogs",
  "contact_us", "faqs", "syas-alkhsosy-alafdl", "shrot-alastkhdam", "mn-nhn"];
const KINDS = {
  stores: { listKey: "stores", metaKey: "pagination", itemKey: "slug" },
  blogs: { listKey: "blogs", metaKey: "pagination", itemKey: "slug" },
  countries: { listKey: "data", metaKey: "meta", itemKey: "name" },
  categories: { listKey: "data", metaKey: "pagination", itemKey: "slug" },
};
// One entry of an otherwise complete, consistent page carries a value the routes
// cannot print: [field, value]. "key" stands for the endpoint's slug or name.
// U+D800 alone is an unpaired surrogate: valid in JSON, refused by encodeURI.
const BAD_ENTRY = {
  "key-surrogate": ["key", "bad-\ud800-entry"],
  "image-number": ["image", 12345],
  "image-surrogate": ["image", "https://cdn.example.test/logos/\ud800.webp"],
  "date-number": ["content_updated_at", 1766500000],
};
const pad = n => String(n).padStart(2, "0");

function makeDataset({ stores = 120, blogs = 0, countries = 5, categories = 7 } = {}) {
  return {
    stores: Array.from({ length: stores }, (_, i) => {
      const n = i + 1;
      return {
        id: n,
        // One Arabic slug and one image URL with "&" keep encodeURI and the XML
        // escaping of the image sitemap inside the golden files.
        slug: n === 7 ? "متجر-7" : "store-" + n,
        store_name: "Store " + n,
        image: n === 3 ? null : "https://cdn.example.test/logos/" + n + ".webp" + (n === 5 ? "?w=200&h=200" : ""),
        content_updated_at: n === 4 ? null : "2026-12-" + pad((n % 28) + 1) + "T10:00:00+00:00",
      };
    }),
    blogs: Array.from({ length: blogs }, (_, i) => ({
      id: i + 1,
      slug: "blog-" + (i + 1),
      content_updated_at: i === 1 ? null : "2026-11-" + pad((i % 28) + 1) + "T08:30:00+00:00",
    })),
    countries: ["السعودية", "الإمارات", "مصر", "الكويت", "قطر", "عمان", "البحرين"]
      .slice(0, countries).map(name => ({ name, meta: {} })),
    categories: Array.from({ length: categories }, (_, i) => ({
      id: i + 1, name: "Category " + (i + 1), slug: "category-" + (i + 1), image: "/c.webp",
    })),
  };
}

function settingsBody(flags = {}) {
  return {
    status: "success",
    data: {
      menus: [], notifications: [],
      settings: SETTING_NAMES.map((name, id) => ({ id, name, val: flags[name] ?? "on" })),
    },
  };
}

function kindOf(pathname) {
  if (pathname.includes("stores/all-stores")) return "stores";
  if (pathname.includes("home/countries-meta")) return "countries";
  if (pathname.includes("home/categories-data")) return "categories";
  if (/\/blogs$/.test(pathname)) return "blogs";
  if (/\/home$/.test(pathname)) return "settings";
  return "unknown";
}

function createFakeApi(sizes) {
  const api = {
    data: makeDataset(sizes),
    flags: {},
    // Per endpoint: "ok", "status:<code>", "disconnect", "bad-json", "empty-object",
    // "partial", "gpt-p1", "gpt-p1-full", "agy-1", "wrong-page", "per-page-10",
    // "failed-flag", and the BAD_ENTRY modes above.
    modes: { settings: "ok", stores: "ok", blogs: "ok", countries: "ok", categories: "ok" },
    // Countries and categories answer with this page size whatever the client
    // asks for, so the loops that assemble those lists run more than one page.
    smallPageCap: 3,
    calls: { settings: 0, stores: 0, blogs: 0, countries: 0, categories: 0, unknown: 0 },
    requests: [],
    setAll(mode) { for (const kind of Object.keys(api.modes)) api.modes[kind] = mode; },
    setLists(mode) { for (const kind of Object.keys(KINDS)) api.modes[kind] = mode; },
    page(kind, page, perPage) {
      const items = api.data[kind];
      const total = items.length;
      if (kind === "countries") {
        const last = Math.ceil(total / perPage);
        const current = Math.max(1, Math.min(page, last));
        return {
          list: items.slice((current - 1) * perPage, current * perPage),
          meta: { current_page: current, last_page: last, per_page: perPage, total, search: "" },
        };
      }
      return {
        list: items.slice((page - 1) * perPage, page * perPage),
        meta: { current_page: page, last_page: Math.max(1, Math.ceil(total / perPage)), per_page: perPage, total },
      };
    },
    // Returns { status, body } (body is a string) or { disconnect: true }.
    respond(urlString, headers = {}) {
      const url = new URL(urlString, "http://fake.invalid");
      const kind = kindOf(url.pathname);
      api.calls[kind]++;
      api.requests.push({ kind, url: urlString, headers });
      const mode = api.modes[kind] ?? "ok";
      if (mode === "disconnect") return { disconnect: true };
      if (mode.startsWith("status:")) return { status: Number(mode.slice(7)), body: "{}" };
      if (mode === "bad-json") return { status: 200, body: "{broken" };
      if (mode === "empty-object") return { status: 200, body: "{}" };
      if (kind === "settings") return { status: 200, body: JSON.stringify(settingsBody(api.flags)) };
      if (kind === "unknown") return { status: 404, body: "{}" };

      const rawPage = Number(url.searchParams.get("page"));
      const page = Number.isInteger(rawPage) && rawPage >= 1 ? rawPage : 1;
      const rawSize = Number(url.searchParams.get("per_page"));
      let perPage = Number.isInteger(rawSize) && rawSize > 0 ? rawSize : 15;
      if (kind === "countries" || kind === "categories") perPage = Math.min(perPage, api.smallPageCap);
      if (mode === "per-page-10") perPage = 10;
      const { listKey, metaKey, itemKey } = KINDS[kind];
      let { list, meta } = api.page(kind, mode === "wrong-page" ? 1 : page, perPage);
      const total = api.data[kind].length;
      if (mode === "partial") list = list.slice(0, -1);
      if (mode === "gpt-p1") { list = []; meta = { last_page: 0, total }; }
      if (mode === "gpt-p1-full") { list = []; meta = { ...meta, last_page: 0 }; }
      if (mode === "agy-1") meta = { ...meta, last_page: 0 };
      if (BAD_ENTRY[mode] && list.length) {
        const [name, value] = BAD_ENTRY[mode];
        const field = name === "key" ? itemKey : name;
        // Only where the endpoint has that field (countries have no image).
        if (field in list[0]) list = [{ ...list[0], [field]: value }, ...list.slice(1)];
      }
      let body = kind === "countries" ? { status: "success" } : { success: true };
      if (mode === "failed-flag") {
        // A failure envelope sent as HTTP 200 with an empty, self-consistent list.
        body = kind === "countries" ? { status: "error" } : { success: false };
        list = [];
        meta = { current_page: page, last_page: kind === "countries" ? 0 : 1, per_page: perPage, total: 0 };
      }
      body[listKey] = list;
      body[metaKey] = meta;
      return { status: 200, body: JSON.stringify(body) };
    },
  };
  return api;
}

module.exports = { SETTING_NAMES, KINDS, BAD_ENTRY, makeDataset, settingsBody, createFakeApi };
