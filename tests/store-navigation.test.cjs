const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

function walkSourceFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkSourceFiles(full));
    } else if (/\.(tsx?|jsx?)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

function loadTsModule(relPath, { extraMocks = {}, reactMock = null } = {}) {
  const modules = new Map();
  const env = {
    NEXT_PUBLIC_API_URL: "https://api.example.test/api/",
    NEXT_PUBLIC_WEBSITE_URL: "https://example.test/",
    NEXT_PUBLIC_SITE_NAME: "كوبونك",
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
    const defaultCreateElement = (type, props, ...children) => ({
      type,
      props: props || {},
      children,
    });
    const activeReact = reactMock || {
      default: { createElement: defaultCreateElement, Fragment },
      createElement: defaultCreateElement,
      Fragment,
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
    };

    vm.runInNewContext(
      source,
      {
        module,
        exports: module.exports,
        React: activeReact.default || activeReact,
        console: { error() {}, log() {} },
        process: { env },
        URL,
        URLSearchParams,
        Promise,
        setTimeout,
        clearTimeout,
        require: (name) => {
          if (name in extraMocks) return extraMocks[name];
          if (name.endsWith(".css")) return {};
          if (name === "react") return activeReact;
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

  return load(relPath);
}

function createHooksRuntime() {
  const Fragment = Symbol("Fragment");
  const createElement = (type, props, ...children) => ({
    type,
    props: props || {},
    children,
  });

  let stateSlots = [];
  let effectSlots = [];
  let pendingEffects = [];
  let stateIdx = 0;
  let effectIdx = 0;
  let mounted = false;

  const reactMock = {
    default: { createElement, Fragment },
    createElement,
    Fragment,
    useState(initial) {
      const idx = stateIdx++;
      if (!(idx in stateSlots)) {
        stateSlots[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        stateSlots[idx] =
          typeof next === "function" ? next(stateSlots[idx]) : next;
      };
      return [stateSlots[idx], setState];
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      const prev = effectSlots[idx];
      const changed =
        !prev ||
        !deps ||
        !prev.deps ||
        deps.length !== prev.deps.length ||
        deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        pendingEffects.push({ idx, fn, deps });
      }
    },
  };

  function render(Component, props, { strictMode = false } = {}) {
    const isInitialMount = !mounted;
    stateIdx = 0;
    effectIdx = 0;
    pendingEffects = [];

    const tree = Component(props);
    if (strictMode) {
      // Simulate React Strict Mode double-render of component body
      stateIdx = 0;
      effectIdx = 0;
      pendingEffects = [];
      Component(props);
    }

    const toRun = pendingEffects;
    pendingEffects = [];
    mounted = true;

    return {
      tree,
      flushEffects() {
        for (const eff of toRun) {
          const prev = effectSlots[eff.idx];
          if (prev && typeof prev.cleanup === "function") {
            prev.cleanup();
          }
          const cleanup = eff.fn();
          effectSlots[eff.idx] = { deps: eff.deps, cleanup };
          if (strictMode && isInitialMount) {
            // Simulate React Strict Mode mount -> cleanup -> remount cycle
            if (typeof cleanup === "function") {
              cleanup();
            }
            const remountCleanup = eff.fn();
            effectSlots[eff.idx] = { deps: eff.deps, cleanup: remountCleanup };
          }
        }
      },
    };
  }

  function unmount() {
    for (const slot of effectSlots) {
      if (slot && typeof slot.cleanup === "function") {
        slot.cleanup();
      }
    }
    stateSlots = [];
    effectSlots = [];
    pendingEffects = [];
    mounted = false;
  }

  return { reactMock, render, unmount };
}

function findElements(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) findElements(item, predicate, out);
    return out;
  }
  if (predicate(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) findElements(child, predicate, out);
  }
  return out;
}

function collectText(node, out = []) {
  if (node === null || node === undefined || typeof node === "boolean") {
    return out;
  }
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectText(item, out);
    return out;
  }
  if (typeof node === "object" && Array.isArray(node.children)) {
    for (const child of node.children) collectText(child, out);
  }
  return out;
}

test("every next/link <Link> and as={Link} in src/ sets prefetch={false} and no router.prefetch calls exist", () => {
  const srcDir = path.join(root, "src");
  const missing = [];
  const prefetchCalls = [];

  for (const file of walkSourceFiles(srcDir)) {
    const content = fs.readFileSync(file, "utf8");
    const sf = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
    const linkIdentifiers = new Set();

    function collectImportsAndCalls(node) {
      if (
        ts.isImportDeclaration(node) &&
        ts.isStringLiteral(node.moduleSpecifier)
      ) {
        const mod = node.moduleSpecifier.text;
        const isNextLink = mod === "next/link";
        const isI18nNav =
          mod.endsWith("i18n/routing") ||
          mod.endsWith("i18n/navigation") ||
          mod === "next-intl/navigation";
        const ic = node.importClause;
        if (ic && isNextLink && ic.name) {
          linkIdentifiers.add(ic.name.text);
        }
        if (
          ic &&
          (isNextLink || isI18nNav) &&
          ic.namedBindings &&
          ts.isNamedImports(ic.namedBindings)
        ) {
          for (const el of ic.namedBindings.elements) {
            const imported = el.propertyName
              ? el.propertyName.text
              : el.name.text;
            if (imported === "Link" || (isNextLink && imported === "default")) {
              linkIdentifiers.add(el.name.text);
            }
          }
        }
      }

      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "prefetch"
      ) {
        const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
        prefetchCalls.push(
          `${path.relative(root, file)}:${line + 1} (${node.getText(sf)})`,
        );
      }

      ts.forEachChild(node, collectImportsAndCalls);
    }

    collectImportsAndCalls(sf);

    if (linkIdentifiers.size === 0) continue;

    function checkJsx(node) {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(sf);
        const isDirectLink = linkIdentifiers.has(tag);
        let isAsLink = false;
        let hasPrefetchFalse = false;

        for (const attr of node.attributes.properties) {
          if (!ts.isJsxAttribute(attr)) continue;
          const attrName = attr.name.getText(sf);
          if (
            attrName === "as" &&
            attr.initializer &&
            ts.isJsxExpression(attr.initializer) &&
            attr.initializer.expression &&
            linkIdentifiers.has(attr.initializer.expression.getText(sf))
          ) {
            isAsLink = true;
          }
          if (
            attrName === "prefetch" &&
            attr.initializer &&
            ts.isJsxExpression(attr.initializer) &&
            attr.initializer.expression &&
            attr.initializer.expression.kind === ts.SyntaxKind.FalseKeyword
          ) {
            hasPrefetchFalse = true;
          }
        }

        if ((isDirectLink || isAsLink) && !hasPrefetchFalse) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          missing.push(
            `${path.relative(root, file)}:${line + 1} (<${tag}${isAsLink ? " as={Link}" : ""}>)`,
          );
        }
      }
      ts.forEachChild(node, checkJsx);
    }

    checkJsx(sf);
  }

  assert.deepEqual(
    missing,
    [],
    `Links missing prefetch={false}:\n${missing.join("\n")}`,
  );
  assert.deepEqual(
    prefetchCalls,
    [],
    `Unexpected router.prefetch() calls:\n${prefetchCalls.join("\n")}`,
  );
});

test("ShowCouponDetails clears selectedCoupon on unmount and pathname change, blocks cross-store flash, and reopens on repeated copy including under Strict Mode", () => {
  const DrawerStub = Symbol("Drawer");
  const hooks = createHooksRuntime();
  let currentPathname = "/store/store-a/";

  // Use a real lightweight zustand-compatible store matching src/store/index.ts
  let storeState;
  const setState = (updater) => {
    const partial =
      typeof updater === "function" ? updater(storeState) : updater;
    storeState = { ...storeState, ...partial };
  };
  const useStore = (selector) => selector(storeState);
  useStore.getState = () => storeState;

  const storeMod = loadTsModule("src/store/index.ts", {
    extraMocks: {
      zustand: {
        create: (initializer) => {
          storeState = initializer(setState, () => storeState);
          return useStore;
        },
      },
    },
  });

  const couponA = {
    id: 1,
    title: "Store A 20% Off",
    slug: "store-a-20",
    code: "SAVEA",
    type: "coupon",
    store_id: 101,
    store_slug: "store-a",
    url: "https://store-a.example/go",
    landing_page: null,
  };

  const ShowCouponDetails = loadTsModule(
    "src/components/Modals/ShowCouponDetails.tsx",
    {
      reactMock: hooks.reactMock,
      extraMocks: {
        "lucide-react": {
          BadgePercent: "svg",
          CheckCircle: "svg",
          CircleCheckBig: "svg",
          CopyIcon: "svg",
          X: "svg",
        },
        "@/lib/htmlUtils": { secureHtmlLinks: (s) => s },
        "@/lib/copy-and-open": { copyCode() {}, openDestination() {} },
        "next-intl": {
          useTranslations: () => (k) => k,
          useLocale: () => "ar",
        },
        "next/navigation": {
          usePathname: () => currentPathname,
        },
        "@/store": storeMod,
        "@/lib/utils": {
          cn: (...args) => args.filter(Boolean).join(" "),
          useCoupon() {},
        },
        "@/components/ui/custom-toast": { toast: { success() {} } },
        "@/components/ui/drawer": {
          Drawer: DrawerStub,
          DrawerContent: "div",
          DrawerDescription: "div",
          DrawerHeader: "div",
          DrawerTitle: "div",
        },
        "@heroui/button": { Button: "button" },
      },
    },
  ).default;

  // 1. Mount on Store A under React Strict Mode: nothing open initially
  let r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر أ - Store A", storeId: 101 },
    { strictMode: true },
  );
  assert.equal(r.tree, null);
  r.flushEffects();
  assert.equal(storeMod.useStore.getState().selectedCoupon, null);

  // 2. Pressing copy opens the drawer
  storeMod.useStore.getState().setSelectedCoupon(couponA);
  r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر أ - Store A", storeId: 101 },
    { strictMode: true },
  );
  r.flushEffects();
  assert.ok(r.tree && r.tree.type === DrawerStub);
  assert.equal(r.tree.props.open, true);

  // 3. Closing and pressing copy a second time on the SAME coupon opens it again
  r.tree.props.onClose();
  assert.equal(storeMod.useStore.getState().selectedCoupon, null);
  r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر أ - Store A", storeId: 101 },
    { strictMode: true },
  );
  r.flushEffects();
  assert.equal(r.tree, null);

  storeMod.useStore.getState().setSelectedCoupon(couponA);
  r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر أ - Store A", storeId: 101 },
    { strictMode: true },
  );
  r.flushEffects();
  assert.ok(r.tree && r.tree.type === DrawerStub);
  assert.equal(r.tree.props.open, true);

  // 4. Coupon of Store A NEVER renders when storeId belongs to Store B (even before effects flush)
  currentPathname = "/store/store-b/";
  r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر ب - Store B", storeId: 202 },
    { strictMode: true },
  );
  assert.equal(
    r.tree,
    null,
    "must not flash Store A coupon on first paint of Store B",
  );
  // Flushing effects after pathname change clears selectedCoupon from zustand
  r.flushEffects();
  assert.equal(
    storeMod.useStore.getState().selectedCoupon,
    null,
    "pathname change must clear selectedCoupon",
  );

  // Re-rendering Store B after cleanup still shows nothing
  r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر ب - Store B", storeId: 202 },
    { strictMode: true },
  );
  r.flushEffects();
  assert.equal(r.tree, null);

  // 5. Numeric comparison works when store_id is a string and storeId is a number (and vice versa)
  storeMod.useStore.getState().setSelectedCoupon({
    ...couponA,
    store_id: "202",
  });
  r = hooks.render(ShowCouponDetails, {
    storeName: "متجر ب - Store B",
    storeId: 202,
  });
  assert.ok(r.tree && r.tree.type === DrawerStub);

  // Mismatched string vs number does NOT render
  r = hooks.render(ShowCouponDetails, {
    storeName: "متجر أ - Store A",
    storeId: "101",
  });
  assert.equal(r.tree, null);

  // Omitting storeId (other callers) keeps working
  r = hooks.render(ShowCouponDetails, { storeName: "متجر ب - Store B" });
  assert.ok(r.tree && r.tree.type === DrawerStub);

  // 6. Unmounting clears selectedCoupon so a subsequent mount starts closed
  hooks.unmount();
  assert.equal(
    storeMod.useStore.getState().selectedCoupon,
    null,
    "unmount must clear selectedCoupon",
  );

  currentPathname = "/store/store-a/";
  r = hooks.render(
    ShowCouponDetails,
    { storeName: "متجر أ - Store A", storeId: 101 },
    { strictMode: true },
  );
  r.flushEffects();
  assert.equal(r.tree, null);
});

test("ShowStore keeps rendering store page when data exists despite isError, and renders translated error screen when no store data exists", () => {
  const arMessages = JSON.parse(
    fs.readFileSync(path.join(root, "messages/ar.json"), "utf8"),
  );
  const enMessages = JSON.parse(
    fs.readFileSync(path.join(root, "messages/en.json"), "utf8"),
  );

  // Verify translation keys exist in both locales and have no dot-namespace traps
  for (const key of [
    "Error Loading Store",
    "We could not load the store information",
    "Browse All Stores",
  ]) {
    assert.equal(key.includes("."), false, `Key must not contain a dot: ${key}`);
    assert.equal(typeof enMessages[key], "string", `en.json missing ${key}`);
    assert.equal(typeof arMessages[key], "string", `ar.json missing ${key}`);
    assert.ok(enMessages[key].trim().length > 0);
    assert.ok(arMessages[key].trim().length > 0);
  }

  const ShowCouponDetailsStub = Symbol("ShowCouponDetails");
  const StoreHeaderStub = Symbol("StoreHeader");
  const StoreCouponsStub = Symbol("StoreCoupons");
  const ButtonStub = Symbol("Button");
  const LinkStub = Symbol("Link");

  function renderShowStore({ queryResult, locale = "ar" }) {
    const messages = locale === "ar" ? arMessages : enMessages;
    const ShowStore = loadTsModule("src/components/Pages/Stores/show/index.tsx", {
      extraMocks: {
        "@/components/Modals/ShowCouponDetails": {
          default: ShowCouponDetailsStub,
        },
        "@/components/Pages/Home/FAQ": { default: "div" },
        "@/components/StorePageComponents/FollowStore": { default: "div" },
        "@/components/StorePageComponents/StoreCoupons": {
          default: StoreCouponsStub,
        },
        "@/components/StorePageComponents/StoreHeader": {
          default: StoreHeaderStub,
        },
        "@/components/StorePageComponents/StoreRatingCard": { default: "div" },
        "@/components/StorePageComponents/StoreSidePart": { default: "div" },
        "@/components/ui/skeleton": { Skeleton: "div" },
        "@/hooks/useDetectMobile": { default: () => false },
        "@/hooks/useStoreData": {
          useStoreData: () => queryResult,
        },
        "@/lib/storeHtmlUtils": {
          getContentDirection: () => "rtl",
          secureStoreHtmlLinks: (s) => s,
        },
        "@/services/ScrollPageAnalytics": { default: "div" },
        "@heroui/button": { Button: ButtonStub },
        "@heroui/divider": { Divider: "hr" },
        "next-intl": {
          useLocale: () => locale,
          useTranslations: () => (key) => {
            assert.ok(
              Object.prototype.hasOwnProperty.call(messages, key),
              `Missing translation key "${key}" in ${locale}.json`,
            );
            return messages[key];
          },
        },
        "next/dynamic": { default: () => "div" },
        "next/link": { default: LinkStub },
        "@/styles/htmlTablesScroll.module.css": { prose: "prose" },
        "next/image": { default: "img" },
        "../../Home/Hero": { default: "div" },
        "lucide-react": { PenLine: "svg" },
      },
    }).default;

    return ShowStore({ slug: "noon" });
  }

  // 1. Data present + isError: true => renders the full store page, NOT the error screen
  const withDataAndError = renderShowStore({
    locale: "ar",
    queryResult: {
      isLoading: false,
      isError: true,
      data: {
        store: {
          id: 42,
          slug: "noon",
          store_name: "نون - Noon",
          title: "كود خصم نون",
          keywords: "كود خصم نون",
          image: "https://cdn.example.test/noon.png",
          rate: "4.9",
          voters: 100,
          isInFavorites: false,
          coupons: [],
          social_links: [],
        },
        similarStores: [],
        store_reviews: [],
        store_banner: null,
        store_faqs: [],
        store_infos: [],
        side_table: null,
      },
    },
  });

  const headers = findElements(
    withDataAndError,
    (el) => el.type === StoreHeaderStub,
  );
  const couponLists = findElements(
    withDataAndError,
    (el) => el.type === StoreCouponsStub,
  );
  const drawers = findElements(
    withDataAndError,
    (el) => el.type === ShowCouponDetailsStub,
  );
  assert.equal(headers.length, 1, "store header must render when data exists");
  assert.equal(couponLists.length, 1, "store coupons must render when data exists");
  assert.equal(drawers.length, 1, "ShowCouponDetails must render");
  assert.equal(drawers[0].props.storeId, 42, "ShowCouponDetails must receive storeId");
  const pageText = collectText(withDataAndError).join(" ");
  assert.equal(pageText.includes(arMessages["Error Loading Store"]), false);
  assert.equal(pageText.includes("Error Loading Store"), false);

  // 2. No data + isError: true => renders translated error screen in both ar and en
  for (const [locale, messages] of [
    ["ar", arMessages],
    ["en", enMessages],
  ]) {
    const errorTree = renderShowStore({
      locale,
      queryResult: {
        isLoading: false,
        isError: true,
        data: undefined,
      },
    });
    const text = collectText(errorTree).join(" ");
    assert.ok(
      text.includes(messages["Error Loading Store"]),
      `Expected translated title for ${locale}`,
    );
    assert.ok(
      text.includes(messages["We could not load the store information"]),
      `Expected translated message for ${locale}`,
    );
    assert.ok(
      text.includes(messages["Browse All Stores"]),
      `Expected translated CTA for ${locale}`,
    );
    const buttons = findElements(errorTree, (el) => el.type === ButtonStub);
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].props.as, LinkStub);
    assert.equal(buttons[0].props.href, "/stores/");
    assert.equal(buttons[0].props.prefetch, false);
  }
});
