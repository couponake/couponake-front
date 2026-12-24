# Indexing settings regression checks

Run with the dependencies from this repository's lockfile:

```sh
node --test tests/indexing-settings.test.cjs
node tests/indexing-settings.integration.cjs
npx tsc --noEmit --incremental false
```

The unit tests execute the real TypeScript services and main sitemap handler with mocked network/framework boundaries. They cover intentional ON/OFF, partial or malformed payloads, duplicate flags, HTTP failures, timeouts, and recovery.

The integration test builds a temporary Next.js app with the actual settings services and sitemap handler. It serves a mock API and the app on loopback-only ephemeral ports, exercises the real persistent cache and tag revalidation, and removes only its temporary fixture on completion. It does not call the production API, change application settings, or delete content. Run tests sequentially before building the full application; the temporary fixture lives under the repository while the test runs.

The six-hour settings refresh interval is unchanged. A cold failed read propagates an error; a failed refresh keeps the previous validated settings. Explicit OFF values remain authoritative. Ordinary streaming responses may already have sent headers when a late error occurs; the fix must not synthesize false indexing settings in either case.

# Sitemap data regression checks (#41)

```sh
node --test tests/sitemap-data.test.cjs
node tests/sitemap-cache.integration.cjs
```

An API failure must never become an empty or shrunken sitemap served as HTTP 200. The unit tests run the ten real sitemap handlers and `src/lib/sitemap-utils.ts` against a fake API (`tests/helpers/sitemap-fake-api.cjs`) and compare every response, byte for byte, with the XML in `tests/fixtures/sitemap/`. Those files were generated from `main` before the change, so a healthy API must keep producing exactly what it produced before. They also cover the response validator (including an entry whose slug, logo or date the routes could not print), the cache keys, the whole-list assembly for countries and categories, the cold-failure 503 (`Cache-Control: no-store`, `Retry-After: 300`, empty body), the single API read shared by requests that miss the same list page together, and the handling of a malformed `[page]` segment.

The integration test builds a temporary Next.js app holding the ten real handlers and proves the part mocks cannot: the real `unstable_cache` keeps the last good sitemap while a refresh fails (after `revalidateTag` and after the entry expires), nothing is stored for a failure, five concurrent cold requests for one list page reach the API once, and a new store appears once the API recovers. It also fails when the build reads the API or when any sitemap route is not listed as server-rendered on demand: Next.js treats `app/sitemap/route.ts` as a metadata route and would prerender it and keep it as an ISR entry, which stores whatever the handler returns, a 503 included. That is why the index exports `dynamic = "force-dynamic"`.

Like the indexing test, it uses loopback-only ports, never calls the production API, and removes only its own temporary fixture. On Windows both tests link `node_modules` into the fixture with a junction, which needs no special privilege. Run one integration test at a time.
