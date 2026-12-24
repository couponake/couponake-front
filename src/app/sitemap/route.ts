// app/sitemap.xml/route.ts
import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { getAllBlogsData, getAllStoresData } from "@/lib/sitemap-utils";
import { sitemapUnavailable } from "@/lib/sitemap-response";
import { NextResponse } from "next/server";

// Next.js treats app/sitemap/route.ts as a metadata route: unlike the other nine
// sitemap routes it would be prerendered at build time and kept as a static (ISR)
// entry, and a 503 returned during a refresh of that entry is stored like any
// other response. Run it per request instead; what it reads is cached, and kept
// through failed refreshes, in sitemap-utils.
export const dynamic = "force-dynamic";

async function render() {
  const baseURL = "https://couponake.com/sitemap/";
  //get Settings
  const settings = await getSitemapSettingEnabled();
  if (!settings.superSite) {
    return new NextResponse("", { status: 404 });
  }

  // A disabled section is never fetched; the two enabled ones are read together.
  const [blogPages, slugs] = await Promise.all([
    settings.blogs ? getAllBlogsData(1) : null,
    settings.stores ? getAllStoresData(1) : null,
  ]);

  //blogs pages
  const blogsURLs = [];
  if (blogPages) {
    const blogTotalPages =
      blogPages.slugs.length === 0 ? 0 : blogPages.totalPages;
    for (let page = 1; page <= blogTotalPages; page++) {
      blogsURLs.push(`<sitemap>
        <loc>${baseURL}blogs/${page}/</loc>
        </sitemap>`);
    }
  }

  //stores images & pages
  const StoreImagesURLs = [];
  const storesURLs = [];
  if (slugs) {
    const StoresPages = slugs.storesSlugs.length === 0 ? 0 : slugs.totalPages;
    for (let page = 1; page <= StoresPages; page++) {
      StoreImagesURLs.push(`<sitemap>
      <loc>${baseURL}stores-images/${page}/</loc>
    </sitemap>`);

      storesURLs.push(`<sitemap>
      <loc>${baseURL}stores/${page}/</loc>
    </sitemap>`);
    }
  }

  //main urls
  const URLs: string[] = [];

  URLs.push(`${baseURL}main.xml`);
  if (settings.countries) {
    URLs.push(`${baseURL}countries.xml`);
  }
  if (settings.categories) {
    URLs.push(`${baseURL}categories.xml`);
  }

  const urls = URLs.map(
    (url) => `<sitemap>
    <loc>${url}</loc>
  </sitemap>`,
  ).join("");

  const sitemapIndex = `<?xml version="1.0" encoding="UTF-8"?>
  <?xml-stylesheet type="text/xsl" href="/sitemapXSL/sitemap.xsl"?>
<!-- URLs count: ${URLs.length + storesURLs.length + StoreImagesURLs.length + blogsURLs.length} -->
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  ${urls}
  ${storesURLs.join("")}
  ${StoreImagesURLs.join("")}
  ${blogsURLs.join("")}
</sitemapindex>`;

  return new NextResponse(sitemapIndex, {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}

export async function GET() {
  try {
    return await render();
  } catch (error) {
    return sitemapUnavailable("/sitemap", error);
  }
}
