"use client";
import { useState } from "react";

/**
 * Boolean open state scoped to the active pathname.
 * Resets synchronously during render whenever pathname changes so overlays in
 * persistent layouts close on the first paint of the next route (no flash,
 * no extra history entry) and stay closed if the user navigates back again.
 */
export function usePathnameOpenState(pathname: string) {
  const [openedPathname, setOpenedPathname] = useState<string | null>(null);

  if (openedPathname !== null && openedPathname !== pathname) {
    setOpenedPathname(null);
  }

  const isOpen = openedPathname !== null && openedPathname === pathname;
  const setIsOpen = (open: boolean) => {
    setOpenedPathname(open ? pathname : null);
  };

  return [isOpen, setIsOpen] as const;
}
