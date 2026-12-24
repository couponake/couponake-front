import { unstable_cache } from "next/cache";

// Sitemap data. An API failure must never become an empty sitemap served (and
// cached) as HTTP 200: every response is validated BEFORE it can enter the cache,
// a failure throws, and the route turns a thrown error into an uncached 503.
// While a good copy exists, a failed refresh keeps serving that copy.

const STORES_PER_PAGE = 50;
const BLOGS_PER_PAGE = 300;
const LIST_PER_PAGE = 300;
// Countries and categories are assembled from all their pages in one cached read.
const MAX_LIST_PAGES = 50;
// Above this the page cannot exist; answer "out of range" without an API call.
const MAX_PAGE = 1_000_000;

type Item = Record<string, unknown>;
type ListPage = { items: Item[]; lastPage: number; total: number; perPage: number };

const isObject = (value: unknown): value is Item =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const optionalText = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value : null;
// encodeURI throws on an unpaired surrogate. A value the routes cannot print must
// be refused here, before the cache: once stored it would fail on every request.
const encodable = (value: string): boolean => {
  try {
    encodeURI(value);
    return true;
  } catch {
    return false;
  }
};
// "uri" fields are printed through encodeURI, "text" fields as they are.
type OptionalFields = Record<string, "uri" | "text">;

/**
 * Accepts one page of a paginated list only when it is internally consistent.
 * The four endpoints always send a full integer pagination object (Laravel's
 * paginator, and the hand-written paging of home/countries-meta), so a page
 * that contradicts itself is a broken response, not an empty site.
 */
export function validateListPage(
  value: unknown,
  listKey: string,
  metaKey: string,
  page: number,
  itemKey: string,
  pinnedPerPage?: number,
  optionalFields: OptionalFields = {},
): ListPage {
  if (!isObject(value)) throw new Error("Sitemap data: response is not an object");
  // The API's failure envelopes arrive with a 4xx/5xx status today; one that
  // arrived as a 200 with an empty, consistent list would still not be data.
  if (value.success === false || value.status === "error")
    throw new Error("Sitemap data: the API reported a failure");
  const list = value[listKey];
  if (!Array.isArray(list)) throw new Error(`Sitemap data: ${listKey} is not a list`);
  for (const item of list) {
    const key = isObject(item) ? item[itemKey] : undefined;
    // One unusable entry rejects the response: it would print a broken <loc>.
    if (typeof key !== "string" || key.trim() === "" || !encodable(key))
      throw new Error(`Sitemap data: entry without a usable ${itemKey}`);
    // A field the routes print may be missing (null, absent or ""), as it may on
    // the live site. Any other shape is a broken response: dropping it silently
    // would shrink the image sitemap, or lose a lastmod, behind a 200.
    for (const [field, kind] of Object.entries(optionalFields)) {
      const text = (item as Item)[field];
      if (text === undefined || text === null) continue;
      if (typeof text !== "string" || (kind === "uri" && !encodable(text)))
        throw new Error(`Sitemap data: entry with an unusable ${field}`);
    }
  }
  const meta = value[metaKey];
  if (!isObject(meta)) throw new Error(`Sitemap data: ${metaKey} is missing`);
  const { current_page, last_page, per_page, total } = meta;
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0)
    throw new Error("Sitemap data: invalid total");
  if (typeof per_page !== "number" || !Number.isInteger(per_page) || per_page <= 0)
    throw new Error("Sitemap data: invalid per_page");
  if (typeof last_page !== "number" || !Number.isInteger(last_page))
    throw new Error("Sitemap data: invalid last_page");
  if (pinnedPerPage !== undefined && per_page !== pinnedPerPage)
    throw new Error("Sitemap data: per_page is not the requested size");
  if (current_page !== page) throw new Error("Sitemap data: wrong current_page");
  // Laravel reports last_page 1 for an empty list; countries-meta reports 0.
  if (
    last_page !== Math.max(1, Math.ceil(total / per_page)) &&
    !(total === 0 && last_page === 0)
  )
    throw new Error("Sitemap data: last_page does not match total");
  if (list.length !== Math.max(0, Math.min(per_page, total - (page - 1) * per_page)))
    throw new Error("Sitemap data: list length does not match total");
  return { items: list as Item[], lastPage: last_page, total, perPage: per_page };
}

async function fetchJson(base: string, endpoint: string): Promise<unknown> {
  const response = await fetch(`${base}${endpoint}`, {
    cache: "no-store",
    redirect: "manual",
    credentials: "omit",
    headers: { Accept: "application/json", "Accept-Language": "ar" },
    signal: AbortSignal.timeout(10000),
  });
  if (response.status !== 200)
    throw new Error(`Sitemap data unavailable: ${response.status}`);
  return response.json();
}

/**
 * `revalidate` and `keySuffix` exist for the cache integration test (a 1 s copy
 * that cannot share entries with the real routes). Production uses the defaults.
 */
export function createSitemapLoaders(revalidate = 3600, keySuffix = "") {
  const base = process.env.NEXT_PUBLIC_API_URL ?? "";
  // The log line is how a refresh that keeps failing (and so keeps serving the
  // last good copy) is noticed. Rethrow: a failure is never cached.
  const logged =
    <A extends unknown[], T>(name: string, load: (...args: A) => Promise<T>) =>
    async (...args: A): Promise<T> => {
      try {
        return await load(...args);
      } catch (error) {
        console.error(`[sitemap] ${name} refresh failed`, error);
        throw error;
      }
    };
  // One upstream read of a list at a time in this server instance: requests that
  // miss (or refresh) the same entry together share it instead of each calling
  // the API. The entry is removed as soon as the read settles, so neither a
  // result nor a failure is ever kept here; the cache below stays the only store.
  const inFlight = new Map<string, Promise<unknown>>();
  const shared =
    <A extends unknown[], T>(name: string, load: (...args: A) => Promise<T>) =>
    (...args: A): Promise<T> => {
      const key = `${name}:${JSON.stringify(args)}`;
      let pending = inFlight.get(key) as Promise<T> | undefined;
      if (!pending) {
        pending = logged(name, load)(...args).finally(() => inFlight.delete(key));
        inFlight.set(key, pending);
      }
      return pending;
    };

  const storesPage = unstable_cache(
    shared("stores", async (page: number) => {
      const data = validateListPage(
        await fetchJson(base, `stores/all-stores?page=${page}&per_page=${STORES_PER_PAGE}`),
        "stores", "pagination", page, "slug", STORES_PER_PAGE,
        { image: "uri", content_updated_at: "text" },
      );
      return {
        slugs: data.items.map((store) => store.slug as string),
        images: data.items.map((store) => optionalText(store.image)),
        lastmods: data.items.map((store) => optionalText(store.content_updated_at)),
        lastPage: data.lastPage,
      };
    }),
    [`sitemap-stores-v1${keySuffix}`, base],
    { revalidate, tags: [`sitemap-stores${keySuffix}`] },
  );

  const blogsPage = unstable_cache(
    shared("blogs", async (page: number) => {
      const data = validateListPage(
        await fetchJson(base, `blogs?page=${page}&per_page=${BLOGS_PER_PAGE}`),
        "blogs", "pagination", page, "slug", BLOGS_PER_PAGE,
        { content_updated_at: "text" },
      );
      return {
        slugs: data.items.map((blog) => blog.slug as string),
        lastmods: data.items.map((blog) => optionalText(blog.content_updated_at)),
        lastPage: data.lastPage,
      };
    }),
    [`sitemap-blogs-v1${keySuffix}`, base],
    { revalidate, tags: [`sitemap-blogs${keySuffix}`] },
  );

  // Whole list or nothing: never a truncated list, never a mix of two snapshots.
  const wholeList = (name: string, path: string, metaKey: string, itemKey: string) =>
    unstable_cache(
      shared(name, async () => {
        const read = async (page: number) =>
          validateListPage(
            await fetchJson(base, `${path}?page=${page}&per_page=${LIST_PER_PAGE}`),
            "data", metaKey, page, itemKey,
          );
        const first = await read(1);
        if (first.lastPage > MAX_LIST_PAGES)
          throw new Error(`Sitemap data: ${name} has too many pages`);
        const items = [...first.items];
        for (let page = 2; page <= first.lastPage; page++) {
          const next = await read(page);
          if (
            next.lastPage !== first.lastPage ||
            next.total !== first.total ||
            next.perPage !== first.perPage
          )
            throw new Error(`Sitemap data: ${name} changed while it was being read`);
          items.push(...next.items);
        }
        if (items.length !== first.total)
          throw new Error(`Sitemap data: ${name} is incomplete`);
        return items.map((item) => item[itemKey] as string);
      }),
      [`sitemap-${name}-v1${keySuffix}`, base],
      { revalidate, tags: [`sitemap-${name}${keySuffix}`] },
    );

  return {
    storesPage,
    blogsPage,
    countriesAll: wholeList("countries", "home/countries-meta", "meta", "name"),
    categoriesAll: wholeList("categories", "home/categories-data", "pagination", "slug"),
  };
}

const loaders = createSitemapLoaders();

// The [page] routes pass parseInt(segment, 10). As before this change, a segment
// that is not a positive integer reads page 1 (the API does the same), so no URL
// changes its answer; it now shares the page-1 cache entry instead of costing an
// API call of its own.
function requestedPage(pageNumber: number): number | null {
  if (pageNumber > MAX_PAGE) return null;
  return !Number.isInteger(pageNumber) || pageNumber < 1 ? 1 : pageNumber;
}

//blogs data with slugs
export async function getAllBlogsData(
  pageNumber: number
): Promise<{ slugs: string[]; lastmods: (string | undefined)[]; totalPages: number }> {
  const page = requestedPage(pageNumber);
  if (page === null) return { slugs: [], lastmods: [], totalPages: 0 };
  const data = await loaders.blogsPage(page);
  if (page > data.lastPage) return { slugs: [], lastmods: [], totalPages: 0 };
  return {
    slugs: data.slugs,
    // Cached values are JSON: a missing date is null there, undefined here.
    lastmods: data.lastmods.map((date) => date ?? undefined),
    totalPages: data.lastPage,
  };
}

//store data with images and slugs
export async function getAllStoresData(
  pageNumber: number
): Promise<{ images: string[]; totalPages: number; storesSlugs: string[]; lastmods: (string | undefined)[] }> {
  const page = requestedPage(pageNumber);
  if (page === null) return { images: [], totalPages: 0, storesSlugs: [], lastmods: [] };
  const data = await loaders.storesPage(page);
  if (page > data.lastPage) return { images: [], totalPages: 0, storesSlugs: [], lastmods: [] };
  return {
    // A store without a logo keeps its place; the image sitemap prints nothing for "".
    images: data.images.map((image) => image ?? ""),
    totalPages: data.lastPage,
    storesSlugs: data.slugs,
    lastmods: data.lastmods.map((date) => date ?? undefined),
  };
}

export async function getAllCountries(): Promise<string[]> {
  return loaders.countriesAll();
}

// Get all categories data with slugs
export async function getAllCategories(): Promise<string[]> {
  return loaders.categoriesAll();
}
