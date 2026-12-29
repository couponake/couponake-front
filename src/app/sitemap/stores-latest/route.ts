import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { getLatestStores, storesSitemapXml } from "@/lib/sitemap-utils";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const settings = await getSitemapSettingEnabled();
  if (!settings.stores || !settings.superSite) {
    return new NextResponse("", { status: 404 });
  }

  const stores = await getLatestStores();
  const xml = storesSitemapXml(
    stores.map((s) => s.slug),
    stores.map((s) => s.content_updated_at),
  );

  return new NextResponse(xml, {
    headers: {
      "Content-Type": "application/xml",
      "Cache-Control": "public, s-maxage=900",
    },
  });
}
