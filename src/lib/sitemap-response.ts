import { NextResponse } from "next/server";

// A sitemap that cannot be built is a temporary failure, not an empty sitemap:
// an empty 200 tells crawlers the URLs are gone and gets cached for an hour.
// 503 with Retry-After is the honest signal, and it must never be stored.
export function sitemapUnavailable(route: string, error: unknown) {
  console.error(`[sitemap] ${route} unavailable`, error);
  return new NextResponse("", {
    status: 503,
    headers: { "Cache-Control": "no-store", "Retry-After": "300" },
  });
}
