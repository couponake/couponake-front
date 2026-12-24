import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { getAllStoresData } from "@/lib/sitemap-utils";
import { sitemapUnavailable } from "@/lib/sitemap-response";
import { NextResponse } from "next/server";

async function render() {
  const baseURL = "https://couponake.com/sitemap/";
  //get Settings
  const storesSettings = await getSitemapSettingEnabled();
  if (!storesSettings.stores || !storesSettings.superSite) {
    return new NextResponse("", { status: 404 });
  }

  const slugs = await getAllStoresData(1);

  const pages = slugs.storesSlugs.length === 0 ? 0 : slugs.totalPages;
  const urls = [];

  for (let page = 1; page <= pages; page++) {
    urls.push(`<url>
    <loc>${baseURL}stores-images/${page}/</loc>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>`);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?xml-stylesheet type="text/xsl" href="/sitemapXSL/sitemap-stores.xsl"?>
<!-- Stores pages: ${pages} -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  ${urls.join("")}
</urlset>`;

  return new NextResponse(xml, {
    headers: {
      "Content-Type": "application/xml",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}

export async function GET() {
  try {
    return await render();
  } catch (error) {
    return sitemapUnavailable("/sitemap/stores-images", error);
  }
}
