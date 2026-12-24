import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { getAllCountries } from "@/lib/sitemap-utils";
import { sitemapUnavailable } from "@/lib/sitemap-response";
import { NextResponse } from "next/server";

async function render() {
  const baseURL = "https://couponake.com/";
  //get Settings
  const countriesSettings = await getSitemapSettingEnabled();
  if (!countriesSettings.countries || !countriesSettings.superSite) {
    return new NextResponse("", { status: 404 });
  }

  const countries = await getAllCountries();

  const urls = countries
    .map(
      (name) => `
    <url>
      <loc>${baseURL}coupon_country/${encodeURI(name)}/</loc>
      <changefreq>monthly</changefreq>
      <priority>0.7</priority>
    </url>
  `,
    )
    .join("");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
  <?xml-stylesheet type="text/xsl" href="/sitemapXSL/sitemap-countries.xsl"?>
  <!-- Country count: ${countries.length} -->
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
    return sitemapUnavailable("/sitemap/countries", error);
  }
}
