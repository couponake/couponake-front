const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

function loadTsModule(
  relPath,
  { envOverrides = {}, extraMocks = {}, globals = {} } = {},
) {
  const modules = new Map();
  const rendered = [];
  const env = {
    NEXT_PUBLIC_API_URL: "https://api.example.test/api/",
    NEXT_PUBLIC_WEBSITE_URL: "https://example.test/",
    NEXT_PUBLIC_SITE_NAME: "كوبونك",
    ...envOverrides,
  };

  function resolveTsFile(base) {
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      path.join(base, "index.ts"),
      path.join(base, "index.tsx"),
    ]) {
      const full = path.resolve(root, candidate);
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    }
    throw new Error(`Unable to resolve module: ${base}`);
  }

  function load(file) {
    const absolute = resolveTsFile(file);
    if (modules.has(absolute)) return modules.get(absolute).exports;
    const module = { exports: {} };
    modules.set(absolute, module);
    const source = ts.transpileModule(fs.readFileSync(absolute, "utf8"), {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        jsx: ts.JsxEmit.React,
      },
    }).outputText;

    const Fragment = Symbol("Fragment");
    const createElement = (type, props, ...children) => {
      const el = { type, props, children };
      rendered.push(el);
      return el;
    };

    vm.runInNewContext(
      source,
      {
        module,
        exports: module.exports,
        React: { createElement, Fragment },
        console: { error() {}, log() {} },
        process: { env },
        URL,
        URLSearchParams,
        encodeURI,
        decodeURI,
        encodeURIComponent,
        decodeURIComponent,
        Promise,
        setTimeout: (fn) => {
          fn();
          return 0;
        },
        ...globals,
        require: (name) => {
          if (name in extraMocks) return extraMocks[name];
          if (name.endsWith(".css")) return {};
          if (name === "react") {
            return {
              default: { createElement, Fragment },
              createElement,
              Fragment,
              useState: (init) => [
                typeof init === "function" ? init() : init,
                () => {},
              ],
              useEffect: () => {},
            };
          }
          if (name === "next/image") return { default: "img" };
          if (name === "next/link") return { default: "a" };
          if (name.startsWith("@/")) return load("src/" + name.slice(2));
          if (name.startsWith("./") || name.startsWith("../")) {
            return load(
              path.join(path.dirname(path.relative(root, absolute)), name),
            );
          }
          return require(name);
        },
      },
      { filename: absolute },
    );
    return module.exports;
  }

  return { exports: load(relPath), rendered };
}

function createFakeDom({
  execCommandMode = "true",
  visibilityState = "visible",
  openReturn = undefined,
  clipboard = undefined,
  gtag = undefined,
  initialRanges = [],
  onExecCommand = null,
} = {}) {
  const createdSpans = [];
  const listeners = [];
  const clipboardWrites = [];
  const openCalls = [];
  const assignCalls = [];
  const timers = [];
  let focusCalls = 0;

  function makeContainer(tag) {
    const node = {
      tag,
      children: [],
      appendChild(child) {
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) this.children.splice(idx, 1);
        child.parentNode = null;
        return child;
      },
    };
    return node;
  }

  const body = makeContainer("body");

  const activeRanges = [...initialRanges];
  const selection = {
    get rangeCount() {
      return activeRanges.length;
    },
    getRangeAt(i) {
      return activeRanges[i];
    },
    removeAllRanges() {
      activeRanges.length = 0;
    },
    addRange(r) {
      activeRanges.push(r);
    },
  };

  const document = {
    body,
    get visibilityState() {
      return visibilityState;
    },
    set visibilityState(v) {
      visibilityState = v;
    },
    createElement(tag) {
      const attrs = {};
      const styleProps = {};
      const el = {
        tag,
        textContent: "",
        parentNode: null,
        attrs,
        styleProps,
        style: {
          cssText: "",
          setProperty(prop, value) {
            styleProps[prop] = value;
          },
        },
        setAttribute(k, v) {
          attrs[k] = v;
        },
        focus() {
          focusCalls += 1;
        },
        remove() {
          if (this.parentNode) this.parentNode.removeChild(this);
        },
      };
      if (tag === "span") createdSpans.push(el);
      return el;
    },
    createRange() {
      return {
        node: null,
        selectNodeContents(node) {
          this.node = node;
        },
        cloneRange() {
          return { ...this };
        },
      };
    },
    getSelection() {
      return selection;
    },
    addEventListener(type, fn, capture) {
      listeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener(type, fn, capture) {
      const idx = listeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === Boolean(capture),
      );
      if (idx !== -1) listeners.splice(idx, 1);
    },
    execCommand(cmd) {
      if (onExecCommand) onExecCommand({ cmd, body, listeners, createdSpans });
      if (cmd !== "copy") return false;
      if (execCommandMode === "throw") {
        throw new Error("execCommand exploded");
      }
      const copyEvent = {
        defaultPrevented: false,
        propagationStopped: false,
        clipboardData: {
          setData(mime, data) {
            clipboardWrites.push({ mime, data });
          },
        },
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {
          this.propagationStopped = true;
        },
      };
      for (const l of [...listeners]) {
        if (l.type === "copy") l.fn(copyEvent);
      }
      copyEvent.execCommandMode = execCommandMode;
      document._lastCopyEvent = copyEvent;
      return execCommandMode === "true";
    },
  };

  const windowObj = {
    gtag,
    getSelection() {
      return selection;
    },
    location: {
      assign(href) {
        assignCalls.push(href);
      },
    },
    open(...args) {
      openCalls.push(args);
      if (openReturn === undefined) {
        return { opener: windowObj };
      }
      return openReturn;
    },
  };

  const setTimeoutMock = (fn, delay) => {
    timers.push({ fn, delay });
    return timers.length;
  };

  const globals = {
    window: windowObj,
    document,
    setTimeout: setTimeoutMock,
  };
  if (clipboard !== undefined) {
    globals.navigator = { clipboard };
  } else {
    globals.navigator = {};
  }

  return {
    globals,
    windowObj,
    document,
    body,
    makeContainer,
    createdSpans,
    listeners,
    clipboardWrites,
    openCalls,
    assignCalls,
    timers,
    activeRanges,
    getFocusCalls: () => focusCalls,
  };
}

test("copyTextSync: success, execCommand false, execCommand throws, cleanup, dialog mount, and empty text", () => {
  // 1. Success: copies text via capture listener, never calls focus, restores selection, cleans up
  const initialRange = {
    id: "orig",
    cloneRange() {
      return { id: "orig-clone" };
    },
  };
  let observedDuringExec = null;
  const okDom = createFakeDom({
    execCommandMode: "true",
    initialRanges: [initialRange],
    onExecCommand({ body, listeners, createdSpans }) {
      observedDuringExec = {
        spanParent: createdSpans[0].parentNode,
        bodyChildCount: body.children.length,
        copyListeners: listeners.filter((l) => l.type === "copy" && l.capture)
          .length,
      };
    },
  });
  const okMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: okDom.globals,
  }).exports;

  assert.equal(okMod.copyTextSync("SAVE20"), true);
  assert.equal(observedDuringExec.spanParent, okDom.body);
  assert.equal(observedDuringExec.bodyChildCount, 1);
  assert.equal(observedDuringExec.copyListeners, 1);

  assert.deepEqual(okDom.clipboardWrites, [
    { mime: "text/plain", data: "SAVE20" },
  ]);
  assert.equal(okDom.document._lastCopyEvent.defaultPrevented, true);
  assert.equal(okDom.document._lastCopyEvent.propagationStopped, true);

  const span = okDom.createdSpans[0];
  assert.equal(span.textContent, "SAVE20");
  assert.equal(span.attrs["aria-hidden"], "true");
  assert.ok(span.style.cssText.includes("position:fixed"));
  assert.ok(span.style.cssText.includes("inset-inline-start:0"));
  assert.ok(span.style.cssText.includes("user-select:text"));
  assert.equal(span.styleProps["-webkit-user-select"], "text");
  assert.equal(okDom.getFocusCalls(), 0);

  // Listener and span gone; previous selection restored
  assert.equal(okDom.listeners.length, 0);
  assert.equal(okDom.body.children.length, 0);
  assert.equal(span.parentNode, null);
  assert.deepEqual(okDom.activeRanges, [{ id: "orig-clone" }]);

  // 2. execCommand returns false -> returns false, listener and span gone
  const falseDom = createFakeDom({
    execCommandMode: "false",
    initialRanges: [initialRange],
  });
  const falseMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: falseDom.globals,
  }).exports;
  assert.equal(falseMod.copyTextSync("SAVE20"), false);
  assert.equal(falseDom.listeners.length, 0);
  assert.equal(falseDom.body.children.length, 0);
  assert.deepEqual(falseDom.activeRanges, [{ id: "orig-clone" }]);

  // 3. execCommand throws -> catches and returns false, listener and span gone
  const throwDom = createFakeDom({
    execCommandMode: "throw",
    initialRanges: [initialRange],
  });
  const throwMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: throwDom.globals,
  }).exports;
  assert.equal(throwMod.copyTextSync("SAVE20"), false);
  assert.equal(throwDom.listeners.length, 0);
  assert.equal(throwDom.body.children.length, 0);
  assert.deepEqual(throwDom.activeRanges, [{ id: "orig-clone" }]);

  // 4. Mounted inside [role="dialog"] when near is inside one
  let hostDuringExec = null;
  const dialogDom = createFakeDom({
    execCommandMode: "true",
    onExecCommand({ createdSpans }) {
      hostDuringExec = createdSpans[0].parentNode;
    },
  });
  const dialog = dialogDom.makeContainer("div");
  const nearButton = {
    closest(selector) {
      return selector === '[role="dialog"]' ? dialog : null;
    },
  };
  const dialogMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: dialogDom.globals,
  }).exports;
  assert.equal(dialogMod.copyTextSync("DIALOG10", nearButton), true);
  assert.equal(hostDuringExec, dialog);
  assert.equal(dialogDom.body.children.length, 0);
  assert.equal(dialog.children.length, 0);
  assert.equal(dialogDom.listeners.length, 0);

  // 5. Empty text -> returns false without touching DOM or execCommand
  let execCalled = false;
  const emptyDom = createFakeDom({
    execCommandMode: "true",
    onExecCommand() {
      execCalled = true;
    },
  });
  const emptyMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: emptyDom.globals,
  }).exports;
  assert.equal(emptyMod.copyTextSync(""), false);
  assert.equal(execCalled, false);
  assert.equal(emptyDom.createdSpans.length, 0);
  assert.equal(emptyDom.listeners.length, 0);
});

test("copyCode: sync success, async resolve fallback, async rejection, and missing navigator.clipboard", async () => {
  // 1. Sync success calls onCopied once immediately and skips navigator.clipboard
  let writeTextCalls = 0;
  const syncDom = createFakeDom({
    execCommandMode: "true",
    clipboard: {
      writeText() {
        writeTextCalls += 1;
        return Promise.resolve();
      },
    },
  });
  const syncMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: syncDom.globals,
  }).exports;

  let syncCopiedCount = 0;
  syncMod.copyCode("SYNC1", null, () => {
    syncCopiedCount += 1;
  });
  assert.equal(syncCopiedCount, 1);
  assert.equal(writeTextCalls, 0);

  // 2. Sync failure falls back to navigator.clipboard.writeText and calls onCopied after resolve
  let resolveWrite;
  const written = [];
  const asyncOkDom = createFakeDom({
    execCommandMode: "false",
    clipboard: {
      writeText(text) {
        written.push(text);
        return new Promise((resolve) => {
          resolveWrite = resolve;
        });
      },
    },
  });
  const asyncOkMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: asyncOkDom.globals,
  }).exports;

  let asyncOkCount = 0;
  asyncOkMod.copyCode("ASYNC1", null, () => {
    asyncOkCount += 1;
  });
  assert.deepEqual(written, ["ASYNC1"]);
  assert.equal(asyncOkCount, 0);
  resolveWrite();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(asyncOkCount, 1);

  // 3. Sync failure + rejected writeText swallows rejection and never calls onCopied
  let unhandled = false;
  const onUnhandled = () => {
    unhandled = true;
  };
  process.on("unhandledRejection", onUnhandled);
  try {
    const rejectDom = createFakeDom({
      execCommandMode: "false",
      clipboard: {
        writeText() {
          return Promise.reject(new Error("permission denied"));
        },
      },
    });
    const rejectMod = loadTsModule("src/lib/copy-and-open.ts", {
      globals: rejectDom.globals,
    }).exports;

    let rejectCopiedCount = 0;
    rejectMod.copyCode("NOPE1", null, () => {
      rejectCopiedCount += 1;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(rejectCopiedCount, 0);
    assert.equal(unhandled, false);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }

  // 4. Sync failure + no navigator.clipboard -> does not throw and never calls onCopied
  const noClipDom = createFakeDom({
    execCommandMode: "false",
    clipboard: undefined,
  });
  const noClipMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: noClipDom.globals,
  }).exports;

  let noClipCount = 0;
  noClipMod.copyCode("NOCLIP", null, () => {
    noClipCount += 1;
  });
  assert.equal(noClipCount, 0);
});

test("openDestination: two-arg window.open, opener cleared, null fallback only when visible, null destination, and _self", () => {
  // 1. _blank returning a tab: exact 2 args, opener cleared, no fallback timer
  const tab = { opener: "parent-window" };
  const okDom = createFakeDom({ openReturn: tab });
  const okMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: okDom.globals,
  }).exports;

  okMod.openDestination({ href: "https://store.example/go", target: "_blank" });
  assert.equal(okDom.openCalls.length, 1);
  assert.equal(okDom.openCalls[0].length, 2);
  assert.deepEqual(okDom.openCalls[0], ["https://store.example/go", "_blank"]);
  assert.equal(tab.opener, null);
  assert.equal(okDom.assignCalls.length, 0);
  assert.equal(okDom.timers.length, 0);

  // 2. _blank returning null: falls back after 400ms ONLY when document.visibilityState === "visible"
  const blockedVisibleDom = createFakeDom({
    openReturn: null,
    visibilityState: "visible",
  });
  const blockedVisibleMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: blockedVisibleDom.globals,
  }).exports;

  blockedVisibleMod.openDestination({
    href: "https://store.example/blocked",
    target: "_blank",
  });
  assert.equal(blockedVisibleDom.assignCalls.length, 0);
  assert.equal(blockedVisibleDom.timers.length, 1);
  assert.equal(blockedVisibleDom.timers[0].delay, 400);
  blockedVisibleDom.timers[0].fn();
  assert.deepEqual(blockedVisibleDom.assignCalls, [
    "https://store.example/blocked",
  ]);

  const blockedHiddenDom = createFakeDom({
    openReturn: null,
    visibilityState: "hidden",
  });
  const blockedHiddenMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: blockedHiddenDom.globals,
  }).exports;

  blockedHiddenMod.openDestination({
    href: "https://store.example/in-app-opened",
    target: "_blank",
  });
  assert.equal(blockedHiddenDom.timers.length, 1);
  blockedHiddenDom.timers[0].fn();
  assert.deepEqual(blockedHiddenDom.assignCalls, []);

  // 3. null destination -> no-op
  const nullDom = createFakeDom();
  const nullMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: nullDom.globals,
  }).exports;
  nullMod.openDestination(null);
  assert.equal(nullDom.openCalls.length, 0);
  assert.equal(nullDom.assignCalls.length, 0);
  assert.equal(nullDom.timers.length, 0);

  // 4. _self -> window.location.assign directly, never window.open
  const selfDom = createFakeDom();
  const selfMod = loadTsModule("src/lib/copy-and-open.ts", {
    globals: selfDom.globals,
  }).exports;
  selfMod.openDestination({ href: "/redirect/noon", target: "_self" });
  assert.deepEqual(selfDom.assignCalls, ["/redirect/noon"]);
  assert.equal(selfDom.openCalls.length, 0);
  assert.equal(selfDom.timers.length, 0);
});

test("ShowCouponDetails, LatestCoupons, and Hero call window.open synchronously before returning even when setTimeout never fires and gtag throws", () => {
  // 1. ShowCouponDetails
  for (const throwingGtag of [false, true]) {
    let hostDuringCopy = null;
    const dom = createFakeDom({
      execCommandMode: "true",
      gtag: throwingGtag
        ? () => {
            throw new Error("gtag failed");
          }
        : () => {},
      onExecCommand({ createdSpans }) {
        hostDuringCopy = createdSpans[0].parentNode;
      },
    });
    const dialog = dom.makeContainer("div");
    const fakeBtn = {
      closest(sel) {
        return sel === '[role="dialog"]' ? dialog : null;
      },
    };
    const recorded = [];
    const toasts = [];
    const h = loadTsModule("src/components/Modals/ShowCouponDetails.tsx", {
      globals: dom.globals,
      extraMocks: {
        "lucide-react": {
          BadgePercent: "svg",
          CheckCircle: "svg",
          CircleCheckBig: "svg",
          CopyIcon: "svg",
          X: "svg",
        },
        "@/lib/htmlUtils": { secureHtmlLinks: (s) => s },
        "next-intl": {
          useTranslations: () => (k) => k,
          useLocale: () => "ar",
        },
        "next/navigation": {
          usePathname: () => "/store/noon/",
        },
        "@/store": {
          useStore: (selector) =>
            selector({
              selectedCoupon: {
                id: 10,
                title: "Deal",
                slug: "deal",
                code: "MODAL10",
                type: "coupon",
                store_id: 1,
                store_slug: "noon",
                url: "https://merchant.example/modal",
                landing_page: null,
              },
              setSelectedCoupon() {},
            }),
        },
        "@/lib/utils": {
          cn: (...args) => args.filter(Boolean).join(" "),
          useCoupon: (id) => recorded.push(id),
        },
        "@/components/ui/custom-toast": {
          toast: { success: (msg) => toasts.push(msg) },
        },
        "@/components/ui/drawer": {
          Drawer: "div",
          DrawerContent: "div",
          DrawerDescription: "div",
          DrawerHeader: "div",
          DrawerTitle: "div",
        },
        "@heroui/button": { Button: "button" },
      },
    });

    h.exports.default({ storeName: "نون - Noon" });
    const copyBtn = h.rendered.find(
      (el) => el.type === "button" && typeof el.props?.onClick === "function",
    );
    // setTimeout mock in dom.globals NEVER fires callbacks
    copyBtn.props.onClick({ currentTarget: fakeBtn });

    assert.equal(hostDuringCopy, dialog);
    assert.deepEqual(dom.clipboardWrites, [
      { mime: "text/plain", data: "MODAL10" },
    ]);
    assert.deepEqual(recorded, [10]);
    assert.deepEqual(toasts, ["Coupon copied successfully"]);
    assert.deepEqual(dom.openCalls, [
      ["https://merchant.example/modal", "_blank"],
    ]);
  }

  // 2. LatestCoupons (both with code and without code)
  for (const throwingGtag of [false, true]) {
    const dom = createFakeDom({
      execCommandMode: "true",
      gtag: throwingGtag
        ? () => {
            throw new Error("gtag failed");
          }
        : () => {},
    });
    const recorded = [];
    const toasts = [];
    const h = loadTsModule("src/components/Pages/Home/LatestCoupons.tsx", {
      globals: dom.globals,
      extraMocks: {
        "@/components/Empty": { default: "div" },
        "@heroui/spinner": { Spinner: "div" },
        "next-intl": {
          useTranslations: () => (k) => k,
          useLocale: () => "ar",
        },
        "@/lib/api": {
          default: { request: { get: async () => ({ data: [] }) } },
        },
        "../../ui/custom-toast": {
          toast: { success: (msg) => toasts.push(msg) },
        },
        "@tanstack/react-query": {
          useQuery: () => ({
            isLoading: false,
            data: [
              {
                id: 21,
                title: "With Code",
                store_slug: "noon",
                store_image: "https://cdn.example.test/noon.png",
                code: "LATEST21",
                type: "coupon",
                store_id: 2,
                url: "https://merchant.example/latest-code",
                landing_page: null,
              },
              {
                id: 22,
                title: "Offer Only",
                store_slug: "namshi",
                store_image: "https://cdn.example.test/namshi.png",
                code: "",
                type: "offer",
                store_id: 3,
                url: "https://merchant.example/latest-offer",
                landing_page: null,
              },
            ],
          }),
        },
      },
    });

    h.exports.default();
    const buttons = h.rendered.filter(
      (el) => el.props && typeof el.props.onClick === "function",
    );

    // Coupon with code: copies, toasts, opens synchronously before return
    buttons[0].props.onClick({ currentTarget: null });
    assert.deepEqual(dom.clipboardWrites, [
      { mime: "text/plain", data: "LATEST21" },
    ]);
    assert.deepEqual(toasts, ["Coupon copied successfully"]);
    assert.deepEqual(dom.openCalls, [
      ["https://merchant.example/latest-code", "_blank"],
    ]);

    // Offer with empty code: does NOT copy, STILL opens synchronously
    dom.clipboardWrites.length = 0;
    dom.openCalls.length = 0;
    toasts.length = 0;
    buttons[1].props.onClick({ currentTarget: null });
    assert.deepEqual(dom.clipboardWrites, []);
    assert.deepEqual(dom.openCalls, [
      ["https://merchant.example/latest-offer", "_blank"],
    ]);
  }

  // 3. Hero
  for (const throwingGtag of [false, true]) {
    const dom = createFakeDom({
      execCommandMode: "true",
      gtag: throwingGtag
        ? () => {
            throw new Error("gtag failed");
          }
        : () => {},
    });
    const toasts = [];
    const h = loadTsModule("src/components/Pages/Home/Hero.tsx", {
      globals: dom.globals,
      extraMocks: {
        "@/components/ui/carousel": {
          Carousel: "div",
          CarouselContent: "div",
          CarouselItem: "div",
          CarouselNext: "button",
          CarouselPrevious: "button",
        },
        "@/components/ui/custom-toast": {
          toast: { success: (msg) => toasts.push(msg) },
        },
        "@/lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
        "embla-carousel-autoplay": { default: () => ({}) },
        "next-intl": {
          useTranslations: () => (k) => k,
          useLocale: () => "ar",
        },
      },
    });

    h.exports.default({
      banners: [
        {
          id: 31,
          title: "Hero Banner",
          code: "HERO31",
          image: "https://cdn.example.test/hero.webp",
          url: "https://merchant.example/hero",
        },
      ],
    });
    const bannerBtn = h.rendered.find(
      (el) => el.type === "button" && typeof el.props?.onClick === "function",
    );
    bannerBtn.props.onClick({ currentTarget: null });
    assert.deepEqual(dom.clipboardWrites, [
      { mime: "text/plain", data: "HERO31" },
    ]);
    assert.deepEqual(toasts, [
      "Coupon copied successfully and will be redirected to the store",
    ]);
    assert.deepEqual(dom.openCalls, [
      ["https://merchant.example/hero", "_blank"],
    ]);
  }
});

test("source guard: no deferred link.click() or window.open() inside setTimeout in src/", () => {
  const threeComponents = [
    "src/components/Modals/ShowCouponDetails.tsx",
    "src/components/Pages/Home/LatestCoupons.tsx",
    "src/components/Pages/Home/Hero.tsx",
  ];
  for (const rel of threeComponents) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal(
      src.includes("link.click()"),
      false,
      `${rel} must not contain link.click()`,
    );
  }

  function scan(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        scan(full);
      } else if (entry.isFile() && /\.(ts|tsx)$/.test(entry.name)) {
        const rel = path.relative(root, full);
        const text = fs.readFileSync(full, "utf8");
        assert.equal(
          text.includes("useCopyToClipboard"),
          false,
          `${rel} must not use useCopyToClipboard`,
        );

        // Inspect every setTimeout(...) call in the file using TS AST
        const sf = ts.createSourceFile(
          full,
          text,
          ts.ScriptTarget.ES2022,
          true,
          entry.name.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
        );
        function visit(node) {
          if (
            ts.isCallExpression(node) &&
            ts.isIdentifier(node.expression) &&
            node.expression.text === "setTimeout" &&
            node.arguments.length > 0
          ) {
            const cbText = node.arguments[0].getText(sf);
            assert.equal(
              /\.click\s*\(/.test(cbText),
              false,
              `${rel} must not call .click() inside setTimeout`,
            );
            assert.equal(
              /window\.open\s*\(/.test(cbText),
              false,
              `${rel} must not call window.open() inside setTimeout`,
            );
          }
          ts.forEachChild(node, visit);
        }
        visit(sf);
      }
    }
  }

  scan(path.join(root, "src"));
});
