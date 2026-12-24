import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { sitemapUnavailable } from "@/lib/sitemap-response";
import { NextResponse } from "next/server";

type SitemapEntry = {
  url: string;
  lastModified: Date;
  changeFrequency: "weekly" | "yearly";
  priority: number;
};

async function render() {
  const baseURL = "https://couponake.com/";
  //get Settings
  const settings = await getSitemapSettingEnabled();
  if (!settings.superSite) {
    return new NextResponse("", { status: 404 });
  }

  const mainPages = [
    {
      url: baseURL,
      lastModified: new Date(),
      changeFrequency: "weekly" as const,
      priority: 1,
    },
    settings.countries && {
      url: `${baseURL}all_countries/`,
      lastModified: new Date(),
      changeFrequency: "weekly" as const,
      priority: 1,
    },
    settings.privacy && {
      url: `${baseURL}privacy-policy/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.8,
    },
    settings.terms && {
      url: `${baseURL}terms/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.5,
    },
    settings.about && {
      url: `${baseURL}about-us/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    },
    settings.contact && {
      url: `${baseURL}contact/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    },
    settings.faqs && {
      url: `${baseURL}faq/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    },
    settings.blogs && {
      url: `${baseURL}blog/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    },
    settings.stores && {
      url: `${baseURL}stores/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    },
    settings.categories && {
      url: `${baseURL}categories/`,
      lastModified: new Date(),
      changeFrequency: "yearly" as const,
      priority: 0.6,
    },
  ].filter(Boolean) as SitemapEntry[];

  const urls = mainPages
    .map(
      (page) => `
    <url>
      <loc>${page.url}</loc>
      <changefreq>${page.changeFrequency}</changefreq>
      <priority>${page.priority}</priority>
    </url>
  `,
    )
    .join("");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <?xml-stylesheet type="text/xsl" href="/sitemapXSL/sitemap-main.xsl"?>
  <!-- Pages count: ${mainPages.length} -->
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  ${urls}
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
    return sitemapUnavailable("/sitemap/main", error);
  }
}
