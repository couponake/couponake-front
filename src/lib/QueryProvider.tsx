"use client";

import { getQueryClient } from "@/lib/get-query-client";
import { QueryClientProvider } from "@tanstack/react-query";
import { ReactQueryDevtools } from "@tanstack/react-query-devtools";
import { ReactNode } from "react";

export default function QueryProvider({ children }: { children: ReactNode }) {
  // Per request on the server (getQueryClient returns a fresh client there), one
  // singleton in the browser. A module-level client was shared by every SSR
  // render of a warm lambda, so a page re-rendered right after an edit could
  // reuse the previous render's store data (HydrationBoundary only replaces
  // existing queries in an effect, which never runs on the server).
  const queryClient = getQueryClient();
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      <ReactQueryDevtools initialIsOpen={false} />
    </QueryClientProvider>
  );
}
