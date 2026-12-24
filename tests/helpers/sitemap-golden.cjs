// Golden XML for the ten sitemap routes. The files in tests/fixtures/sitemap/ were
// written from `main` at 0268aa8 (before the fix for #41), with the old API client
// stubbed to read the fake API; the unit tests require the fixed routes to produce
// the same bytes for the same API data.
//   node tests/helpers/sitemap-golden.cjs --write   (rewrites the fixtures)
const fs = require("node:fs");
const path = require("node:path");
const { createFakeApi } = require("./sitemap-fake-api.cjs");
const { createHarness, root } = require("./sitemap-harness.cjs");

const fixtures = path.join(root, "tests", "fixtures", "sitemap");
const datasets = {
  // 120 stores = 3 pages of 50; blogs legitimately empty (as on the live site).
  a: { stores: 120, blogs: 0, countries: 5, categories: 7 },
  // 305 blogs = 2 pages of 300.
  b: { stores: 120, blogs: 305, countries: 5, categories: 7 },
};
const route = name => "src/app/sitemap/" + (name ? name + "/" : "") + "route.ts";
// [fixture name, dataset, route file, raw [page] segment]
const cases = [
  ["index", "a", route("")],
  ["main", "a", route("main")],
  ["countries", "a", route("countries")],
  ["categories", "a", route("categories")],
  ["stores", "a", route("stores")],
  ["stores-images", "a", route("stores-images")],
  ["blogs-empty", "a", route("blogs")],
  ["stores-1", "a", route("stores/[page]"), "1"],
  ["stores-2", "a", route("stores/[page]"), "2"],
  ["stores-3", "a", route("stores/[page]"), "3"],
  ["stores-out-of-range", "a", route("stores/[page]"), "4"],
  ["stores-images-1", "a", route("stores-images/[page]"), "1"],
  ["stores-images-2", "a", route("stores-images/[page]"), "2"],
  ["stores-images-3", "a", route("stores-images/[page]"), "3"],
  ["stores-images-out-of-range", "a", route("stores-images/[page]"), "4"],
  ["blogs-1-empty", "a", route("blogs/[page]"), "1"],
  ["index-with-blogs", "b", route("")],
  ["blogs", "b", route("blogs")],
  ["blogs-1", "b", route("blogs/[page]"), "1"],
  ["blogs-2", "b", route("blogs/[page]"), "2"],
  ["blogs-out-of-range", "b", route("blogs/[page]"), "3"],
];
const lf = text => text.replace(/\r\n/g, "\n");
const golden = name => lf(fs.readFileSync(path.join(fixtures, name + ".xml"), "utf8"));

module.exports = { cases, datasets, golden, lf, route };

if (require.main === module) {
  if (!process.argv.includes("--write")) throw new Error("Pass --write to rewrite the golden files");
  // Only the pre-fix code imports src/lib/api.ts; the stub is ignored afterwards.
  const stubs = {
    "src/lib/api.ts": ({ fetch, base }) => ({
      default: { static: async endpoint => (await fetch(base + endpoint, {})).json() },
    }),
  };
  (async () => {
    fs.mkdirSync(fixtures, { recursive: true });
    for (const [name, dataset, file, page] of cases) {
      const harness = createHarness(createFakeApi(datasets[dataset]), { stubs });
      const response = await harness.get(file, page);
      if (response.status !== 200) throw new Error(name + ": status " + response.status);
      fs.writeFileSync(path.join(fixtures, name + ".xml"), lf(response.body));
      console.log(name, response.body.length, (response.body.match(/<loc>/g) || []).length);
    }
  })().catch(error => { console.error(error); process.exitCode = 1; });
}
