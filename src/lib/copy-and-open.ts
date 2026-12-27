export type CouponDestination = {
  href: string;
  target: "_self" | "_blank";
};

/**
 * Synchronously copies `text` inside the current user-gesture call stack
 * without calling `focus()` (avoiding scroll jumps and dialog focus traps).
 */
export function copyTextSync(text: string, near?: Element | null): boolean {
  if (!text || typeof document === "undefined") return false;

  const host = near?.closest?.('[role="dialog"]') ?? document.body;
  if (!host) return false;

  const span = document.createElement("span");
  span.textContent = text;
  span.setAttribute("aria-hidden", "true");
  span.style.cssText =
    "position:fixed;top:0;inset-inline-start:0;width:1px;height:1px;opacity:0;overflow:hidden;pointer-events:none;white-space:pre;user-select:text";
  span.style.setProperty("-webkit-user-select", "text");

  const selection =
    (typeof window !== "undefined" ? window.getSelection?.() : null) ??
    document.getSelection?.() ??
    null;
  const savedRanges: Range[] = [];
  if (selection) {
    for (let i = 0; i < selection.rangeCount; i += 1) {
      try {
        const existing = selection.getRangeAt(i);
        savedRanges.push(
          typeof existing.cloneRange === "function"
            ? existing.cloneRange()
            : existing,
        );
      } catch {
        // Ignore unreadable selection ranges
      }
    }
  }

  const onCopy = (event: ClipboardEvent) => {
    if (!event.clipboardData) return;
    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    event.stopPropagation();
  };

  let listenerAdded = false;
  try {
    host.appendChild(span);

    const range = document.createRange();
    range.selectNodeContents(span);
    if (selection) {
      selection.removeAllRanges();
      selection.addRange(range);
    }

    document.addEventListener("copy", onCopy, true);
    listenerAdded = true;

    return document.execCommand("copy") === true;
  } catch {
    return false;
  } finally {
    if (listenerAdded) {
      try {
        document.removeEventListener("copy", onCopy, true);
      } catch {
        // Ignore listener cleanup errors
      }
    }
    try {
      if (span.parentNode) {
        span.parentNode.removeChild(span);
      } else if (typeof span.remove === "function") {
        span.remove();
      }
    } catch {
      // Ignore DOM cleanup errors
    }
    if (selection) {
      try {
        selection.removeAllRanges();
        for (const savedRange of savedRanges) {
          selection.addRange(savedRange);
        }
      } catch {
        // Ignore selection restoration errors
      }
    }
  }
}

/**
 * Copies `text` synchronously first so a subsequent `window.open` stays within
 * the user gesture; falls back to `navigator.clipboard.writeText` when sync
 * copy fails, and only invokes `onCopied` if a copy actually succeeded.
 */
export function copyCode(
  text: string,
  near?: Element | null,
  onCopied?: () => void,
): void {
  if (!text) return;

  if (copyTextSync(text, near)) {
    onCopied?.();
    return;
  }

  if (
    typeof navigator === "undefined" ||
    typeof navigator.clipboard?.writeText !== "function"
  ) {
    return;
  }

  try {
    Promise.resolve(navigator.clipboard.writeText(text)).then(
      () => {
        onCopied?.();
      },
      () => {
        // Swallow clipboard rejection; never claim a copy that did not happen.
      },
    );
  } catch {
    // Swallow synchronous clipboard errors.
  }
}

/**
 * Navigates to a resolved coupon destination synchronously inside a click.
 */
export function openDestination(destination: CouponDestination | null): void {
  if (!destination || typeof window === "undefined") return;

  const { href, target } = destination;

  if (target === "_self") {
    window.location.assign(href);
    return;
  }

  // Never pass "noopener" as a feature to window.open: it always returns null,
  // which prevents distinguishing an opened tab from a blocked pop-up.
  const tab = window.open(href, "_blank");
  if (tab) {
    try {
      tab.opener = null;
    } catch {
      // Cross-origin or restricted windows may disallow writing opener.
    }
    return;
  }

  setTimeout(() => {
    if (
      typeof document !== "undefined" &&
      document.visibilityState === "visible"
    ) {
      window.location.assign(href);
    }
  }, 400);
}
