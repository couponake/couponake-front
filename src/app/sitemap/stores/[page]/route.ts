import { getSitemapSettingEnabled } from "@/services/getSitemapIndexingSettings";
import { getAllStoresData, storesSitemapXml } from "@/lib/sitemap-utils";
import { NextResponse } from "next/server";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ page: string }> },
) {
  //get Settings
  const storesSettings = await getSitemapSettingEnabled();
  if (!storesSettings.stores || !storesSettings.superSite) {
    return new NextResponse("", { status: 404 });
  }

  const resolvedParams = await params;
  const page = resolvedParams?.page;
  const pageNumber = parseInt(page, 10);
  const stores = await getAllStoresData(pageNumber);
  const xml = storesSitemapXml(stores.storesSlugs, stores.lastmods);

  return new NextResponse(xml, {
    headers: {
      "Content-Type": "application/xml",
      "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=86400",
    },
  });
}
