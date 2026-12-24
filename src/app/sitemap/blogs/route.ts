import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { getAllBlogsData } from "@/lib/sitemap-utils";
import { sitemapUnavailable } from "@/lib/sitemap-response";
import { NextResponse } from "next/server";

async function render() {
  const baseURL = "https://couponake.com/sitemap/";
  //get Settings
  const blogSettings = await getSitemapSettingEnabled();
  if (!blogSettings.blogs || !blogSettings.superSite) {
    return new NextResponse("Sitemap disabled", { status: 404 });
  }

  const blogPages = await getAllBlogsData(1);

  const pages = blogPages.slugs.length === 0 ? 0 : blogPages.totalPages;
  const urls = [];

  for (let page = 1; page <= pages; page++) {
    urls.push(`<url>
    <loc>${baseURL}blogs/${page}/</loc>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
  </url>`);
  }

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <?xml-stylesheet type="text/xsl" href="/sitemapXSL/sitemap-blogs.xsl"?>
  <!-- Blogs count: ${pages} -->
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
    return sitemapUnavailable("/sitemap/blogs", error);
  }
}
