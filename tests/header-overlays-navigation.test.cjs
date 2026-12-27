const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");

const root = path.resolve(__dirname, "..");

function loadTsModule(
  relPath,
  { extraMocks = {}, reactMock = null, windowMock = undefined } = {},
) {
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
      default: {
        createElement: defaultCreateElement,
        Fragment,
        forwardRef: (fn) => fn,
      },
      createElement: defaultCreateElement,
      Fragment,
      forwardRef: (fn) => fn,
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useEffect: () => {},
      useRef: (init) => ({ current: init }),
      useCallback: (fn) => fn,
    };

    const sandbox = {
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
    };
    if (windowMock !== undefined) {
      sandbox.window = windowMock;
    }

    vm.runInNewContext(source, sandbox, { filename: absolute });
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
  const forwardRef = (renderFn) => renderFn;

  let stateSlots = [];
  let refSlots = [];
  let effectSlots = [];
  let pendingEffects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let mounted = false;

  const reactMock = {
    default: { createElement, Fragment, forwardRef },
    createElement,
    Fragment,
    forwardRef,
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
    useRef(initial) {
      const idx = refIdx++;
      if (!(idx in refSlots)) {
        refSlots[idx] = { current: initial };
      }
      return refSlots[idx];
    },
    useCallback(fn) {
      return fn;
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
    refIdx = 0;
    effectIdx = 0;
    pendingEffects = [];

    const tree = Component(props);
    if (strictMode) {
      stateIdx = 0;
      refIdx = 0;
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

  return { reactMock, render };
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

test("MobileDrawer closes synchronously on pathname change without flash or extra history entry, stays open on same pathname re-render, and preserves link onClose handlers", () => {
  const DrawerStub = Symbol("Drawer");
  const DrawerContentStub = Symbol("DrawerContent");
  const LinkStub = Symbol("Link");
  const hooks = createHooksRuntime();
  let currentPathname = "/stores/";

  const historyCalls = [];
  const windowMock = {
    history: {
      pushState: (...args) => historyCalls.push(["pushState", ...args]),
      replaceState: (...args) => historyCalls.push(["replaceState", ...args]),
    },
  };

  const MobileDrawer = loadTsModule("src/components/Header/MobileDrawer.tsx", {
    reactMock: hooks.reactMock,
    windowMock,
    extraMocks: {
      "next/image": { default: "img" },
      "next-intl": {
        useTranslations: () => (k) => k,
        useLocale: () => "ar",
      },
      "../HomePageComponents/UserDropDown": { default: "div" },
      "next/link": { default: LinkStub },
      "lucide-react": { Menu: "svg" },
      "@/store": {
        useStore: (sel) => sel({ user: null }),
      },
      "@heroui/drawer": {
        Drawer: DrawerStub,
        DrawerContent: DrawerContentStub,
        DrawerHeader: "div",
        DrawerBody: "div",
      },
      "@/lib/utils": {
        cn: (...args) => args.filter(Boolean).join(" "),
      },
      "next/navigation": {
        usePathname: () => currentPathname,
      },
    },
  }).default;

  const getDrawer = (tree) => {
    const drawers = findElements(tree, (el) => el.type === DrawerStub);
    assert.equal(drawers.length, 1);
    return drawers[0];
  };
  const getOpenButton = (tree) => {
    const buttons = findElements(
      tree,
      (el) => el.type === "button" && typeof el.props.onClick === "function",
    );
    assert.ok(buttons.length >= 1);
    return buttons[0];
  };

  // 1. Initial mount: closed
  let r = hooks.render(
    MobileDrawer,
    { websiteLogo: "/logo.png" },
    { strictMode: true },
  );
  assert.equal(getDrawer(r.tree).props.isOpen, false);
  r.flushEffects();

  // 2. Open drawer via hamburger button
  getOpenButton(r.tree).props.onClick();
  r = hooks.render(
    MobileDrawer,
    { websiteLogo: "/logo.png" },
    { strictMode: true },
  );
  assert.equal(getDrawer(r.tree).props.isOpen, true);
  r.flushEffects();

  // 3. Re-render on the SAME pathname keeps drawer open
  r = hooks.render(
    MobileDrawer,
    { websiteLogo: "/logo.png" },
    { strictMode: true },
  );
  assert.equal(
    getDrawer(r.tree).props.isOpen,
    true,
    "same-pathname re-render must keep MobileDrawer open",
  );
  r.flushEffects();

  // Verify every navigation <Link> inside DrawerContent still wires onClick={onClose}
  const drawerContent = findElements(
    r.tree,
    (el) => el.type === DrawerContentStub,
  )[0];
  assert.equal(typeof drawerContent.children[0], "function");
  const sentinelOnClose = () => {};
  const renderedContent = drawerContent.children[0](sentinelOnClose);
  const drawerLinks = findElements(
    renderedContent,
    (el) => el.type === LinkStub,
  );
  assert.ok(drawerLinks.length >= 4, "expected navigation links in drawer");
  for (const link of drawerLinks) {
    assert.equal(
      link.props.onClick,
      sentinelOnClose,
      `Link to ${link.props.href} must keep its onClick={onClose} handler`,
    );
  }

  // 4. Pathname changes (browser Back to "/"): MUST be closed on the very first render (no flash!)
  currentPathname = "/";
  r = hooks.render(
    MobileDrawer,
    { websiteLogo: "/logo.png" },
    { strictMode: true },
  );
  assert.equal(
    getDrawer(r.tree).props.isOpen,
    false,
    "MobileDrawer must close synchronously on pathname change without flashing open",
  );
  r.flushEffects();

  // 5. Navigating Forward back to "/stores/" keeps it closed
  currentPathname = "/stores/";
  r = hooks.render(
    MobileDrawer,
    { websiteLogo: "/logo.png" },
    { strictMode: true },
  );
  assert.equal(
    getDrawer(r.tree).props.isOpen,
    false,
    "returning to the previous pathname must not reopen MobileDrawer",
  );
  r.flushEffects();

  // 6. Opening again works normally
  getOpenButton(r.tree).props.onClick();
  r = hooks.render(
    MobileDrawer,
    { websiteLogo: "/logo.png" },
    { strictMode: true },
  );
  assert.equal(getDrawer(r.tree).props.isOpen, true);

  // 7. No history entries added
  assert.deepEqual(historyCalls, []);
});

test("UserDropDown closes synchronously on pathname change without flash and stays open on same pathname re-render", () => {
  const DropdownStub = Symbol("Dropdown");
  const hooks = createHooksRuntime();
  let currentPathname = "/stores/";

  const UserDropDown = loadTsModule(
    "src/components/HomePageComponents/UserDropDown.tsx",
    {
      reactMock: hooks.reactMock,
      extraMocks: {
        "@heroui/dropdown": {
          Dropdown: DropdownStub,
          DropdownTrigger: "div",
          DropdownMenu: "div",
          DropdownSection: "div",
          DropdownItem: "div",
        },
        "next-intl": { useTranslations: () => (k) => k },
        "lucide-react": { HeartIcon: "svg", LogOut: "svg", UserIcon: "svg" },
        "next/link": { default: "a" },
        "@/store": {
          useStore: (sel) => sel({ user: { id: 1, name: "Ali", image: null } }),
        },
        "@heroui/button": { Button: "button" },
        "@heroui/avatar": { Avatar: "img" },
        "@/lib/utils": { logout: () => {} },
        "next/navigation": { usePathname: () => currentPathname },
      },
    },
  ).default;

  const getDropdown = (tree) => {
    const found = findElements(tree, (el) => el.type === DropdownStub);
    assert.equal(found.length, 1);
    return found[0];
  };

  // 1. Initial mount: controlled and closed
  let r = hooks.render(UserDropDown, {}, { strictMode: true });
  let dd = getDropdown(r.tree);
  assert.equal(dd.props.isOpen, false, "UserDropDown must control isOpen");
  assert.equal(
    typeof dd.props.onOpenChange,
    "function",
    "UserDropDown must pass onOpenChange",
  );
  r.flushEffects();

  // 2. Open dropdown
  dd.props.onOpenChange(true);
  r = hooks.render(UserDropDown, {}, { strictMode: true });
  assert.equal(getDropdown(r.tree).props.isOpen, true);
  r.flushEffects();

  // 3. Same-pathname re-render keeps it open
  r = hooks.render(UserDropDown, {}, { strictMode: true });
  assert.equal(getDropdown(r.tree).props.isOpen, true);
  r.flushEffects();

  // 4. Pathname change closes synchronously on first render (no flash)
  currentPathname = "/";
  r = hooks.render(UserDropDown, {}, { strictMode: true });
  assert.equal(
    getDropdown(r.tree).props.isOpen,
    false,
    "UserDropDown must close synchronously when pathname changes",
  );
  r.flushEffects();

  // 5. Navigating back to original pathname keeps it closed
  currentPathname = "/stores/";
  r = hooks.render(UserDropDown, {}, { strictMode: true });
  assert.equal(getDropdown(r.tree).props.isOpen, false);
});

test("UserNotifications popover closes synchronously on pathname change without flash and stays open on same pathname re-render", () => {
  const PopoverStub = Symbol("Popover");
  const hooks = createHooksRuntime();
  let currentPathname = "/stores/";

  const UserNotifications = loadTsModule(
    "src/components/HomePageComponents/UserNotifications.tsx",
    {
      reactMock: hooks.reactMock,
      extraMocks: {
        "@/components/ui/card": {
          Card: "div",
          CardContent: "div",
          CardDescription: "div",
          CardHeader: "div",
          CardTitle: "div",
        },
        "@/components/ui/custom-toast": {
          toast: { success() {}, error() {} },
        },
        "@/services/getRelativeTime": { getRelativeTime: () => "now" },
        "@/lib/api": { default: { request: { post: async () => ({}) } } },
        "@/lib/utils": { cn: (...args) => args.filter(Boolean).join(" ") },
        "@/store": { useStore: (sel) => sel({ user: null }) },
        "@heroui/badge": { Badge: "div" },
        "@heroui/popover": {
          Popover: PopoverStub,
          PopoverContent: "div",
          PopoverTrigger: "div",
        },
        "@heroui/spinner": { Spinner: "div" },
        "@heroui/switch": { Switch: "input" },
        "lucide-react": { BellIcon: "svg" },
        "next-intl": {
          useTranslations: () => (k) => k,
          useLocale: () => "ar",
        },
        "next/navigation": { usePathname: () => currentPathname },
      },
    },
  ).default;

  const getPopover = (tree) => {
    const found = findElements(tree, (el) => el.type === PopoverStub);
    assert.equal(found.length, 1);
    return found[0];
  };

  // 1. Initial mount: controlled and closed
  let r = hooks.render(
    UserNotifications,
    { notifications: [] },
    { strictMode: true },
  );
  let pop = getPopover(r.tree);
  assert.equal(
    pop.props.isOpen,
    false,
    "UserNotifications Popover must control isOpen",
  );
  assert.equal(
    typeof pop.props.onOpenChange,
    "function",
    "UserNotifications Popover must pass onOpenChange",
  );
  r.flushEffects();

  // 2. Open popover
  pop.props.onOpenChange(true);
  r = hooks.render(
    UserNotifications,
    { notifications: [] },
    { strictMode: true },
  );
  assert.equal(getPopover(r.tree).props.isOpen, true);
  r.flushEffects();

  // 3. Same-pathname re-render keeps it open
  r = hooks.render(
    UserNotifications,
    { notifications: [] },
    { strictMode: true },
  );
  assert.equal(getPopover(r.tree).props.isOpen, true);
  r.flushEffects();

  // 4. Pathname change closes synchronously on first render (no flash)
  currentPathname = "/";
  r = hooks.render(
    UserNotifications,
    { notifications: [] },
    { strictMode: true },
  );
  assert.equal(
    getPopover(r.tree).props.isOpen,
    false,
    "UserNotifications Popover must close synchronously when pathname changes",
  );
  r.flushEffects();

  // 5. Navigating back to original pathname keeps it closed
  currentPathname = "/stores/";
  r = hooks.render(
    UserNotifications,
    { notifications: [] },
    { strictMode: true },
  );
  assert.equal(getPopover(r.tree).props.isOpen, false);
});

test("SearchInput closes SearchResults modal synchronously on pathname change (even while debounced query lingers), stays open on same pathname re-render, and ignores stale in-flight responses", async () => {
  const SearchResultsStub = Symbol("SearchResults");
  const InputStub = Symbol("Input");
  const hooks = createHooksRuntime();
  let currentPathname = "/stores/";

  // Simulate nuqs query state and a debounce that lags behind query clears
  let queryValue = null;
  let debouncedOverride = undefined;
  const setQueryCalls = [];
  const setSearchQuery = (next) => {
    setQueryCalls.push(next);
    queryValue = next;
  };

  let pendingResolve = null;
  const SearchInput = loadTsModule("src/components/Header/SearchInput.tsx", {
    reactMock: hooks.reactMock,
    extraMocks: {
      "lucide-react": { SearchIcon: "svg", XIcon: "svg" },
      "@/components/ui/input": { Input: InputStub },
      "../HomePageComponents/SearchResults": { default: SearchResultsStub },
      "@uidotdev/usehooks": {
        useDebounce: (val) =>
          debouncedOverride !== undefined ? debouncedOverride : val,
      },
      nuqs: {
        parseAsString: {},
        useQueryState: () => [queryValue, setSearchQuery],
      },
      "@/components/ui/custom-toast": { toast: { error() {} } },
      "@heroui/button": { Button: "button" },
      "next-intl": { useTranslations: () => (k) => k },
      "@/lib/api": {
        default: {
          request: {
            post: () =>
              new Promise((resolve) => {
                pendingResolve = resolve;
              }),
          },
        },
      },
      "next/navigation": { usePathname: () => currentPathname },
    },
  }).default;

  const hasResultsModal = (tree) =>
    findElements(tree, (el) => el.type === SearchResultsStub).length > 0;

  // 1. Initial mount: no results modal
  let r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(hasResultsModal(r.tree), false);

  // 2. Type query and resolve API on "/stores/" -> modal opens
  const input = findElements(r.tree, (el) => el.type === InputStub)[0];
  input.props.onChange({ target: { value: "noon" } });
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.ok(pendingResolve, "expected search request to fire");
  pendingResolve({
    success: true,
    results: [{ id: 1, store_name: "Noon", slug: "noon", type: "store" }],
  });
  pendingResolve = null;
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.equal(
    hasResultsModal(r.tree),
    true,
    "SearchResults modal should be open after search results load",
  );
  r.flushEffects();

  // 3. Same-pathname re-render keeps SearchResults modal open
  r = hooks.render(SearchInput, {});
  assert.equal(
    hasResultsModal(r.tree),
    true,
    "same-pathname re-render must keep SearchResults modal open",
  );
  r.flushEffects();

  // 4. Pathname changes to "/" while debounced query still lingers (Back button 300ms debounce window):
  //    MUST close synchronously on the very first render (no flash!)
  currentPathname = "/";
  queryValue = null;
  debouncedOverride = "noon";
  r = hooks.render(SearchInput, {});
  assert.equal(
    hasResultsModal(r.tree),
    false,
    "SearchResults modal must close synchronously on pathname change without flashing",
  );
  r.flushEffects();
  debouncedOverride = undefined;

  // 5. Navigating back to "/stores/" keeps it closed
  currentPathname = "/stores/";
  r = hooks.render(SearchInput, {});
  assert.equal(hasResultsModal(r.tree), false);
  r.flushEffects();

  // 6. Start a search on "/stores/", navigate to "/" BEFORE the API resolves ->
  //    stale response must not open SearchResults on "/"
  queryValue = "namshi";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.ok(pendingResolve, "expected second search request");

  // Navigate via link (nuqs/adapters/react didn't clear queryValue yet)
  currentPathname = "/";
  r = hooks.render(SearchInput, {});
  assert.equal(hasResultsModal(r.tree), false);
  r.flushEffects();
  // Stale query in nuqs was cleared with null (replaceState, no extra history entry)
  assert.equal(setQueryCalls[setQueryCalls.length - 1], null);

  // Now the stale in-flight request resolves
  pendingResolve({
    success: true,
    results: [{ id: 2, store_name: "Namshi", slug: "namshi", type: "store" }],
  });
  pendingResolve = null;
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.equal(
    hasResultsModal(r.tree),
    false,
    "stale in-flight search response from previous pathname must not open SearchResults",
  );
});

test("SearchInput clears the loading spinner on pathname change when a search with no earlier results is still in flight", async () => {
  const SearchResultsStub = Symbol("SearchResults");
  const InputStub = Symbol("Input");
  const hooks = createHooksRuntime();
  let currentPathname = "/stores/";
  let queryValue = null;
  const toastErrors = [];
  let pendingResolve = null;

  const SearchInput = loadTsModule("src/components/Header/SearchInput.tsx", {
    reactMock: hooks.reactMock,
    extraMocks: {
      "lucide-react": { SearchIcon: "svg", XIcon: "svg" },
      "@/components/ui/input": { Input: InputStub },
      "../HomePageComponents/SearchResults": { default: SearchResultsStub },
      "@uidotdev/usehooks": { useDebounce: (val) => val },
      nuqs: {
        parseAsString: {},
        useQueryState: () => [
          queryValue,
          (next) => {
            queryValue = next;
          },
        ],
      },
      "@/components/ui/custom-toast": {
        toast: { error: (msg) => toastErrors.push(msg) },
      },
      "@heroui/button": { Button: "button" },
      "next-intl": { useTranslations: () => (k) => k },
      "@/lib/api": {
        default: {
          request: {
            post: () =>
              new Promise((resolve) => {
                pendingResolve = resolve;
              }),
          },
        },
      },
      "next/navigation": { usePathname: () => currentPathname },
    },
  }).default;

  const getInput = (tree) =>
    findElements(tree, (el) => el.type === InputStub)[0];
  const hasResultsModal = (tree) =>
    findElements(tree, (el) => el.type === SearchResultsStub).length > 0;

  // 1. Mount on "/stores/" with no earlier results
  let r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(getInput(r.tree).props.isLoading, false);

  // 2. Start first-ever search (no prior resultsPathname); reply has not arrived yet
  getInput(r.tree).props.onChange({ target: { value: "namshi" } });
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.ok(pendingResolve, "expected search request to be in flight");

  r = hooks.render(SearchInput, {});
  assert.equal(getInput(r.tree).props.isLoading, true);
  r.flushEffects();

  // 3. Navigate away before the reply arrives -> spinner must clear immediately
  currentPathname = "/";
  r = hooks.render(SearchInput, {});
  assert.equal(
    getInput(r.tree).props.isLoading,
    false,
    "spinner must clear on pathname change even with no earlier results",
  );
  r.flushEffects();

  r = hooks.render(SearchInput, {});
  assert.equal(
    getInput(r.tree).props.isLoading,
    false,
    "spinner must remain cleared after effects flush on the new pathname",
  );

  // 4. Stale reply settles later -> spinner stays false, no results modal, no toast
  pendingResolve({
    success: true,
    results: [{ id: 1, store_name: "Namshi", slug: "namshi", type: "store" }],
  });
  pendingResolve = null;
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.equal(
    getInput(r.tree).props.isLoading,
    false,
    "spinner must not stay stuck true after stale reply settles",
  );
  assert.equal(hasResultsModal(r.tree), false);
  assert.deepEqual(toastErrors, []);
});

test("SearchInput sequence ref blocks stale A -> B -> A replies, cleared requests, and superseded searches from writing results, toast, or spinner", async () => {
  const SearchResultsStub = Symbol("SearchResults");
  const InputStub = Symbol("Input");
  const ButtonStub = Symbol("Button");
  const hooks = createHooksRuntime();
  let currentPathname = "/stores/";
  let queryValue = null;
  let debouncedOverride = undefined;
  const toastErrors = [];
  const gtagCalls = [];
  const pendingRequests = [];

  const SearchInput = loadTsModule("src/components/Header/SearchInput.tsx", {
    reactMock: hooks.reactMock,
    windowMock: { gtag: (...args) => gtagCalls.push(args) },
    extraMocks: {
      "lucide-react": { SearchIcon: "svg", XIcon: "svg" },
      "@/components/ui/input": { Input: InputStub },
      "../HomePageComponents/SearchResults": { default: SearchResultsStub },
      "@uidotdev/usehooks": {
        useDebounce: (val) =>
          debouncedOverride !== undefined ? debouncedOverride : val,
      },
      nuqs: {
        parseAsString: {},
        useQueryState: () => [
          queryValue,
          (next) => {
            queryValue = next;
          },
        ],
      },
      "@/components/ui/custom-toast": {
        toast: { error: (msg) => toastErrors.push(msg) },
      },
      "@heroui/button": { Button: ButtonStub },
      "next-intl": { useTranslations: () => (k) => k },
      "@/lib/api": {
        default: {
          request: {
            post: (_url, payload) =>
              new Promise((resolve, reject) => {
                pendingRequests.push({ payload, resolve, reject });
              }),
          },
        },
      },
      "next/navigation": { usePathname: () => currentPathname },
    },
  }).default;

  const getInput = (tree) =>
    findElements(tree, (el) => el.type === InputStub)[0];
  const getClearButton = (tree) =>
    findElements(getInput(tree).props.endContent, (el) => el.type === ButtonStub)[0];
  const hasResultsModal = (tree) =>
    findElements(tree, (el) => el.type === SearchResultsStub).length > 0;

  // 1. Mount on A ("/stores/") and start request 1
  let r = hooks.render(SearchInput, {});
  r.flushEffects();
  getInput(r.tree).props.onChange({ target: { value: "noon" } });
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(pendingRequests.length, 1);

  // 2. Navigate A -> B -> A while debounced query still lingers
  debouncedOverride = "noon";
  currentPathname = "/";
  r = hooks.render(SearchInput, {});
  r.flushEffects();

  currentPathname = "/stores/";
  r = hooks.render(SearchInput, {});
  r.flushEffects();

  // 3. Old A request (request 1) resolves -> must NOT open SearchResults or track analytics
  pendingRequests[0].resolve({
    success: true,
    results: [{ id: 1, store_name: "Noon", slug: "noon", type: "store" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.equal(
    hasResultsModal(r.tree),
    false,
    "stale A -> B -> A response must not open SearchResults by itself",
  );
  assert.equal(getInput(r.tree).props.isLoading, false);
  assert.equal(gtagCalls.length, 0);

  // 4. Start request 2 on A, navigate A -> B -> A, start request 3 on A.
  //    Request 2 rejecting must NOT toast, write results, or clear request 3's spinner.
  debouncedOverride = undefined;
  queryValue = "amazon";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(pendingRequests.length, 2);

  currentPathname = "/";
  r = hooks.render(SearchInput, {});
  r.flushEffects();

  currentPathname = "/stores/";
  r = hooks.render(SearchInput, {});
  r.flushEffects();

  queryValue = "shein";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(pendingRequests.length, 3);

  r = hooks.render(SearchInput, {});
  assert.equal(getInput(r.tree).props.isLoading, true);
  r.flushEffects();

  pendingRequests[1].reject(new Error("network down"));
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.deepEqual(
    toastErrors,
    [],
    "stale A -> B -> A rejection must not trigger toast.error",
  );
  assert.equal(
    hasResultsModal(r.tree),
    false,
    "stale A -> B -> A rejection must not open SearchResults",
  );
  assert.equal(
    getInput(r.tree).props.isLoading,
    true,
    "stale rejection must not clear spinner for the newer active request",
  );

  // Request 3 resolves -> latest request writes results and clears spinner
  pendingRequests[2].resolve({
    success: true,
    results: [{ id: 3, store_name: "Shein", slug: "shein", type: "store" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.equal(hasResultsModal(r.tree), true);
  assert.equal(getInput(r.tree).props.isLoading, false);
  assert.equal(gtagCalls.length, 1);

  // 5. Start request 4, then clear search -> stale request 4 settling must not reopen or toast
  queryValue = "temu";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(pendingRequests.length, 4);

  debouncedOverride = "temu";
  getClearButton(r.tree).props.onPress();
  r = hooks.render(SearchInput, {});
  assert.equal(getInput(r.tree).props.isLoading, false);
  assert.equal(hasResultsModal(r.tree), false);
  r.flushEffects();

  // The debounce catches up with the clear, then the old request settles
  debouncedOverride = null;
  r = hooks.render(SearchInput, {});
  r.flushEffects();

  pendingRequests[3].reject(new Error("network down"));
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.deepEqual(
    toastErrors,
    [],
    "cleared in-flight request rejecting must not trigger toast.error",
  );
  assert.equal(
    hasResultsModal(r.tree),
    false,
    "cleared in-flight request must not reopen SearchResults",
  );
  assert.equal(getInput(r.tree).props.isLoading, false);

  // 5b. Clear and re-enter the same term before the debounce settles: no new
  //     request is sent, so the pending one must still deliver its results
  debouncedOverride = undefined;
  queryValue = "temu";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  const reentered = pendingRequests.pop();
  debouncedOverride = "temu";
  getClearButton(r.tree).props.onPress();
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  queryValue = "temu";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  reentered.resolve({
    success: true,
    results: [{ id: 4, store_name: "Temu", slug: "temu", type: "store" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  r = hooks.render(SearchInput, {});
  assert.equal(hasResultsModal(r.tree), true, "re-entered term must show its results");

  // 5c. Delete the text with the keyboard while a request is pending
  debouncedOverride = undefined;
  queryValue = "namshi";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  const deleted = pendingRequests.pop();
  assert.equal(deleted.payload.search, "namshi");
  r = hooks.render(SearchInput, {});
  assert.equal(getInput(r.tree).props.isLoading, true);
  getInput(r.tree).props.onChange({ target: { value: "" } });
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  r = hooks.render(SearchInput, {});
  assert.equal(getInput(r.tree).props.isLoading, false, "deleting the text stops the spinner");
  deleted.resolve({
    success: true,
    results: [{ id: 6, store_name: "Namshi", slug: "namshi", type: "store" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  r = hooks.render(SearchInput, {});
  assert.equal(getInput(r.tree).props.isLoading, false);
  assert.equal(hasResultsModal(r.tree), false);

  // 6. Overlapping searches on the same pathname: superseded request settling out of order
  //    must not overwrite results, toast, or clear the newer search's spinner
  debouncedOverride = undefined;
  queryValue = "noo";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(pendingRequests.length, 5);

  queryValue = "noon-ksa";
  r = hooks.render(SearchInput, {});
  r.flushEffects();
  assert.equal(pendingRequests.length, 6);

  pendingRequests[4].resolve({
    success: true,
    results: [{ id: 5, store_name: "Stale", slug: "stale", type: "store" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  assert.equal(
    hasResultsModal(r.tree),
    false,
    "superseded search response must not write results",
  );
  assert.equal(
    getInput(r.tree).props.isLoading,
    true,
    "superseded search response must not clear spinner while newer search is in flight",
  );

  pendingRequests[5].resolve({
    success: true,
    results: [{ id: 6, store_name: "Noon KSA", slug: "noon-ksa", type: "store" }],
  });
  await new Promise((resolve) => setTimeout(resolve, 0));

  r = hooks.render(SearchInput, {});
  const resultsEl = findElements(
    r.tree,
    (el) => el.type === SearchResultsStub,
  )[0];
  assert.ok(resultsEl, "latest search should render SearchResults");
  assert.deepEqual(resultsEl.props.results, [
    { id: 6, store_name: "Noon KSA", slug: "noon-ksa", type: "store" },
  ]);
  assert.equal(getInput(r.tree).props.isLoading, false);
});
