const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const ts = require("typescript");
const { QueryClient } = require("@tanstack/react-query");

const root = path.resolve(__dirname, "..");

function loadTsModule(relPath, { extraMocks = {}, reactMock = null } = {}) {
  const modules = new Map();
  const env = {
    NEXT_PUBLIC_API_URL: "https://api.example.test/api/",
    NEXT_PUBLIC_WEBSITE_URL: "https://example.test/",
    NEXT_PUBLIC_SITE_NAME: "TestSite",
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
      cache: (fn) => fn,
      useState: (init) => [typeof init === "function" ? init() : init, () => {}],
      useRef: (init) => ({ current: init }),
      useEffect: () => {},
    };

    vm.runInNewContext(
      source,
      {
        module,
        exports: module.exports,
        React: activeReact.default || activeReact,
        console: { error() {}, log() {}, warn() {} },
        process: { env },
        URL,
        URLSearchParams,
        encodeURI,
        decodeURI,
        localStorage: {
          getItem() {
            return null;
          },
          setItem() {},
          removeItem() {},
        },
        Error,
        Promise,
        setTimeout,
        clearTimeout,
        AbortController,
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

  let activeInstance = null;

  const reactMock = {
    default: { createElement, Fragment },
    createElement,
    Fragment,
    useState(initial) {
      const inst = activeInstance;
      const idx = inst.stateIdx++;
      if (!(idx in inst.stateSlots)) {
        inst.stateSlots[idx] =
          typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        inst.stateSlots[idx] =
          typeof next === "function" ? next(inst.stateSlots[idx]) : next;
      };
      return [inst.stateSlots[idx], setState];
    },
    useRef(initial) {
      const inst = activeInstance;
      const idx = inst.refIdx++;
      if (!(idx in inst.refSlots)) {
        inst.refSlots[idx] = { current: initial };
      }
      return inst.refSlots[idx];
    },
    useEffect() {},
  };

  function createInstance() {
    const inst = { stateSlots: [], refSlots: [], stateIdx: 0, refIdx: 0 };
    return {
      render(Component, props) {
        const prev = activeInstance;
        activeInstance = inst;
        inst.stateIdx = 0;
        inst.refIdx = 0;
        try {
          return Component(props);
        } finally {
          activeInstance = prev;
        }
      },
    };
  }

  return { reactMock, createInstance };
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

function resolveMessage(messages, key) {
  return key.split(".").reduce((acc, part) => {
    if (acc && typeof acc === "object" && Object.prototype.hasOwnProperty.call(acc, part)) {
      return acc[part];
    }
    return undefined;
  }, messages);
}

function createZustandStoreMock() {
  let storeState;
  const setState = (updater) => {
    const partial =
      typeof updater === "function" ? updater(storeState) : updater;
    storeState = { ...storeState, ...partial };
  };
  const useStore = (selector) => selector(storeState);
  useStore.getState = () => storeState;

  return loadTsModule("src/store/index.ts", {
    extraMocks: {
      zustand: {
        create: (initializer) => {
          storeState = initializer(setState, () => storeState);
          return useStore;
        },
      },
    },
  });
}

test("ApiClient.get throws Error with status and endpoint on 500/502/503/429 and returns body on 200/301/302/400/401/403/404/422", async () => {
  let nextResponse = { status: 200, data: { ok: true }, headers: {} };
  let signOutCalled = false;

  const axiosMock = {
    default: {
      create: () => ({
        interceptors: {
          request: { use() {} },
          response: { use() {} },
        },
        get: async () => nextResponse,
      }),
      isAxiosError: () => false,
    },
    isAxiosError: () => false,
  };

  const apiClient = loadTsModule("src/lib/api-client.ts", {
    extraMocks: {
      axios: axiosMock,
      "js-cookie": { default: { get: () => undefined, remove() {} } },
      "next-auth/react": {
        signOut: async () => {
          signOutCalled = true;
        },
      },
      "next-auth/jwt": { getToken: async () => null },
      "@/lib/auth-cookies": {
        AUTH_COOKIES: { accessToken: "t", sessionToken: "s" },
        clearLegacyAccessToken() {},
      },
    },
  }).default;

  for (const status of [500, 502, 503, 429]) {
    nextResponse = { status, data: { message: "Server hiccup" }, headers: {} };
    await assert.rejects(
      () => apiClient.get("stores/store/example-store"),
      (err) => {
        assert.ok(err instanceof Error);
        assert.equal(err.status, status);
        assert.equal(err.endpoint, "stores/store/example-store");
        assert.ok(err.message.includes(String(status)));
        assert.ok(err.message.includes("stores/store/example-store"));
        return true;
      },
    );
  }

  for (const status of [200, 301, 302, 400, 401, 403, 404, 422]) {
    const body = { statusCode: status, message: `body-${status}` };
    nextResponse = {
      status,
      data: body,
      headers: status === 301 || status === 302 ? { location: "/target" } : {},
    };
    const result = await apiClient.get(`stores/store/case-${status}`);
    assert.deepEqual(result, body);
  }

  assert.equal(signOutCalled, false);
});

test("redirect/[slug] turns status:'error' into 404 and lets 5xx errors propagate as server errors", async () => {
  function loadRedirectPage(getImpl) {
    return loadTsModule("src/app/redirect/[slug]/page.tsx", {
      extraMocks: {
        "@/components/Pages/CouponCountDown/page": { default: "div" },
        "@/lib/api": { default: { request: { get: getImpl } } },
        "@heroui/avatar": { Avatar: "img" },
        "lucide-react": { ArrowLeft: "svg" },
        "next/navigation": {
          notFound: () => {
            const err = new Error("NEXT_NOT_FOUND");
            err.digest = "NEXT_NOT_FOUND";
            throw err;
          },
        },
      },
    });
  }

  // Real status: "error" response stays a 404
  const notFoundPage = loadRedirectPage(async () => ({
    status: "error",
    message: "Landing page not found",
  }));
  await assert.rejects(
    () => notFoundPage.default({ params: Promise.resolve({ slug: "missing" }) }),
    (err) => err.digest === "NEXT_NOT_FOUND",
  );
  await assert.rejects(
    () =>
      notFoundPage.generateMetadata({
        params: Promise.resolve({ slug: "missing" }),
      }),
    (err) => err.digest === "NEXT_NOT_FOUND",
  );

  // A plain 404 body without a status field, and an empty body, are 404s too (never a crash)
  for (const body of [{ message: "Not Found" }, "", null, { status: "success" }]) {
    const page = loadRedirectPage(async () => body);
    for (const run of [page.default, page.generateMetadata]) {
      await assert.rejects(
        () => run({ params: Promise.resolve({ slug: "missing" }) }),
        (err) => err.digest === "NEXT_NOT_FOUND",
      );
    }
  }

  // 5xx server error must NOT become a 404
  const serverErr = Object.assign(
    new Error("API GET landing-pages/broken failed with status 502"),
    { status: 502, endpoint: "landing-pages/broken" },
  );
  const failingPage = loadRedirectPage(async () => {
    throw serverErr;
  });
  await assert.rejects(
    () => failingPage.default({ params: Promise.resolve({ slug: "broken" }) }),
    (err) => err === serverErr && err.digest !== "NEXT_NOT_FOUND",
  );
  await assert.rejects(
    () =>
      failingPage.generateMetadata({
        params: Promise.resolve({ slug: "broken" }),
      }),
    (err) => err === serverErr && err.digest !== "NEXT_NOT_FOUND",
  );
});

test("cached store data survives a 500 refetch in React Query instead of being replaced by error body", async () => {
  const goodStorePayload = {
    store: {
      id: 42,
      slug: "example-store",
      store_name: "متجر تجريبي - Example Store",
      title: "كود خصم متجر تجريبي",
      keywords: "كود خصم متجر تجريبي",
      image: "https://cdn.example.test/logo.png",
      rate: "4.8",
      voters: 15,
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
  };

  let nextResponse = { status: 200, data: goodStorePayload, headers: {} };
  const apiClient = loadTsModule("src/lib/api-client.ts", {
    extraMocks: {
      axios: {
        default: {
          create: () => ({
            interceptors: { request: { use() {} }, response: { use() {} } },
            get: async () => nextResponse,
          }),
          isAxiosError: () => false,
        },
        isAxiosError: () => false,
      },
      "js-cookie": { default: { get: () => undefined, remove() {} } },
      "next-auth/react": { signOut: async () => {} },
      "next-auth/jwt": { getToken: async () => null },
    },
  }).default;

  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 0 } },
  });

  const queryFn = async () => {
    return apiClient.get("stores/store/example-store");
  };

  // Initial load succeeds and populates cache
  const initial = await queryClient.fetchQuery({
    queryKey: ["store", "example-store"],
    queryFn,
  });
  assert.equal(initial.store.id, 42);

  // Subsequent 500 refetch fails, but React Query retains the good cached data
  nextResponse = { status: 500, data: { message: "Internal Server Error" }, headers: {} };
  await assert.rejects(
    () =>
      queryClient.fetchQuery({
        queryKey: ["store", "example-store"],
        queryFn,
        staleTime: 0,
      }),
    (err) => err.status === 500,
  );

  const queryState = queryClient.getQueryState(["store", "example-store"]);
  assert.equal(queryState.status, "error");
  assert.equal(queryState.data.store.id, 42);
  assert.equal(queryState.data.store.slug, "example-store");
  assert.equal(queryState.error.status, 500);
  assert.equal(queryState.error.endpoint, "stores/store/example-store");
});

function createFavoriteHarness() {
  const arMessages = JSON.parse(
    fs.readFileSync(path.join(root, "messages/ar.json"), "utf8"),
  );
  const ButtonStub = Symbol("Button");
  const HeartStub = Symbol("Heart");

  const storeMod = createZustandStoreMock();
  const getCalls = [];
  const postCalls = [];
  const toastErrors = [];
  const toastSuccesses = [];
  const invalidatedKeys = [];
  const cookieJar = new Map();
  const cookieSetCalls = [];
  let getSessionCalls = 0;
  let getSessionImpl = async () => null;
  let getImpl = async () => ({ status: "success", data: { favorites: [] } });
  let postImpl = async () => ({ status: "success" });

  const hooks = createHooksRuntime();
  const AddToFavoriteBtn = loadTsModule(
    "src/components/StorePageComponents/AddToFavoriteBtn.tsx",
    {
      reactMock: hooks.reactMock,
      extraMocks: {
        "@/components/ui/custom-toast": {
          toast: {
            error: (msg) => toastErrors.push(msg),
            success: (msg) => toastSuccesses.push(msg),
          },
        },
        "next-intl": {
          useTranslations: () => (key) => {
            const val = resolveMessage(arMessages, key);
            assert.equal(
              typeof val,
              "string",
              `Missing ar.json translation for "${key}"`,
            );
            return val;
          },
        },
        "next-auth/react": {
          getSession: async () => {
            getSessionCalls += 1;
            return getSessionImpl();
          },
        },
        "js-cookie": {
          default: {
            set: (name, value, options) => {
              cookieJar.set(name, value);
              cookieSetCalls.push({ name, value, options });
            },
            get: (name) => cookieJar.get(name),
          },
        },
        "@/store": storeMod,
        "@heroui/button": { Button: ButtonStub },
        "lucide-react": { Heart: HeartStub },
        "@/lib/api": {
          default: {
            request: {
              get: async (endpoint) => {
                getCalls.push({
                  endpoint,
                  cookieAtCall: cookieJar.get("access_token"),
                });
                return getImpl(endpoint);
              },
              post: async (endpoint, body) => {
                postCalls.push({
                  endpoint,
                  body,
                  cookieAtCall: cookieJar.get("access_token"),
                });
                return postImpl(endpoint, body);
              },
            },
          },
        },
        "@/lib/get-query-client": {
          getQueryClient: () => ({
            invalidateQueries: (opts) => invalidatedKeys.push(opts.queryKey),
          }),
        },
      },
    },
  ).default;

  function mountInstance(props) {
    const inst = hooks.createInstance();
    return {
      render(overrideProps = {}) {
        const tree = inst.render(AddToFavoriteBtn, {
          ...props,
          ...overrideProps,
        });
        const heart = findElements(tree, (el) => el.type === HeartStub)[0];
        return {
          button: tree,
          isFavorite: tree.props.color === "primary",
          heartFilled: Boolean(
            heart && heart.props.className.includes("fill-red-500"),
          ),
          isLoading: Boolean(tree.props.isLoading),
        };
      },
    };
  }

  function makeUser(overrides = {}) {
    return {
      id: 7,
      name: "Visitor",
      email: "visitor@example.test",
      token: "tok-123",
      notify_sub: 1,
      phone: "500000000",
      phone_country_code: "+966",
      image: "",
      created_at: "2026-01-01",
      favorites: null,
      ...overrides,
    };
  }

  return {
    arMessages,
    storeMod,
    getCalls,
    postCalls,
    toastErrors,
    toastSuccesses,
    invalidatedKeys,
    cookieSetCalls,
    getGetSessionCalls: () => getSessionCalls,
    setGetSessionImpl: (fn) => {
      getSessionImpl = fn;
    },
    setGetImpl: (fn) => {
      getImpl = fn;
    },
    setPostImpl: (fn) => {
      postImpl = fn;
    },
    mountInstance,
    makeUser,
  };
}

test("AddToFavoriteBtn reads user.favorites, syncs two instances via setUser, blocks concurrent presses, keeps signed-out behaviour, and uses translated error toasts", async () => {
  const {
    arMessages,
    storeMod,
    postCalls,
    toastErrors,
    invalidatedKeys,
    setGetImpl,
    setPostImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  // 1. Signed-out visitor keeps today's behaviour
  storeMod.useStore.getState().setUser(null);
  const guestBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  let rGuest = guestBtn.render();
  assert.equal(rGuest.isFavorite, false);
  await rGuest.button.props.onPress();
  assert.equal(postCalls.length, 0);
  assert.equal(toastErrors.at(-1), arMessages.auth.please_login);

  // 2. Signed-in visitor whose user.favorites includes store 42 (string id from API)
  //    sees filled heart even when ISR passed isFavoriteInitially: false
  storeMod.useStore.getState().setUser(
    makeUser({
      favorites: [
        { id: 101, store: { id: "42" }, created_at: "2026-01-01" },
        { id: 102, store: { id: 99 }, created_at: "2026-01-01" },
      ],
    }),
  );

  const headerBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  const cardBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });

  let rHeader = headerBtn.render();
  let rCard = cardBtn.render();
  assert.equal(rHeader.isFavorite, true);
  assert.equal(rHeader.heartFilled, true);
  assert.equal(rCard.isFavorite, true);
  assert.equal(rCard.heartFilled, true);

  // 3. Toggle OFF on header instance -> updates user.favorites via setUser, preserves other user fields & other stores, both instances agree
  await rHeader.button.props.onPress();
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].endpoint, "stores/remove-from-favorite");
  assert.deepEqual({ ...postCalls[0].body }, { store_id: 42 });

  const userAfterRemove = storeMod.useStore.getState().user;
  assert.equal(userAfterRemove.id, 7);
  assert.equal(userAfterRemove.name, "Visitor");
  assert.equal(userAfterRemove.token, "tok-123");
  assert.deepEqual(
    userAfterRemove.favorites.map((f) => Number(f.store.id)),
    [99],
  );
  assert.deepEqual([...invalidatedKeys.at(-1)], ["user", 7]);

  rHeader = headerBtn.render();
  rCard = cardBtn.render();
  assert.equal(rHeader.isFavorite, false);
  assert.equal(rCard.isFavorite, false);

  // 4. Toggle ON on card instance -> updates user.favorites, both instances agree again
  await rCard.button.props.onPress();
  assert.equal(postCalls.length, 2);
  assert.equal(postCalls[1].endpoint, "stores/add-to-favorite");
  assert.deepEqual({ ...postCalls[1].body }, { store_id: 42 });

  rHeader = headerBtn.render();
  rCard = cardBtn.render();
  assert.equal(rHeader.isFavorite, true);
  assert.equal(rCard.isFavorite, true);
  assert.ok(
    storeMod.useStore
      .getState()
      .user.favorites.some((f) => Number(f.store.id) === 42),
  );

  // 5. Ignore second press while a request is running on the same instance
  let releasePending;
  setPostImpl(
    () =>
      new Promise((resolve) => {
        releasePending = resolve;
      }),
  );

  const firstPress = rHeader.button.props.onPress();
  const secondPress = rHeader.button.props.onPress();
  assert.equal(
    postCalls.length,
    3,
    "second press while in-flight must be ignored",
  );
  releasePending({ status: "success" });
  await Promise.all([firstPress, secondPress]);
  assert.equal(postCalls.length, 3);

  // 6. Error toast uses ar.json translation and never appends error.message
  setPostImpl(async () => {
    throw new Error("INTERNAL_DB_LEAK_500");
  });
  rHeader = headerBtn.render();
  const stateBeforeError = rHeader.isFavorite;
  toastErrors.length = 0;
  await rHeader.button.props.onPress();
  assert.equal(toastErrors.length, 1);
  assert.equal(toastErrors[0], arMessages.common.error_occurred);
  assert.equal(toastErrors[0].includes("INTERNAL_DB_LEAK_500"), false);
  assert.equal(headerBtn.render().isFavorite, stateBeforeError);

  // 7. user.favorites null/undefined (before profile loads) falls back to isFavoriteInitially
  //    and keeps the favourites page working without clobbering sibling stores
  setPostImpl(async () => ({ status: "success" }));
  setGetImpl(async () => ({
    status: "success",
    data: {
      favorites: [
        { id: 101, store: { id: 42 }, created_at: "2026-01-01" },
        { id: 102, store: { id: 99 }, created_at: "2026-01-01" },
      ],
    },
  }));
  storeMod.useStore.getState().setUser(makeUser({ favorites: null }));

  const favPageBtnA = mountInstance({ storeId: 42, isFavoriteInitially: true });
  const favPageBtnB = mountInstance({ storeId: 99, isFavoriteInitially: true });
  assert.equal(favPageBtnA.render().isFavorite, true);
  assert.equal(favPageBtnB.render().isFavorite, true);

  await favPageBtnA.render().button.props.onPress();
  assert.equal(favPageBtnA.render().isFavorite, false);
  assert.equal(favPageBtnB.render().isFavorite, true);
});

test("AddToFavoriteBtn defect 1: pressing while user.favorites is unloaded loads profile first and sends no POST when store is already saved", async () => {
  const {
    arMessages,
    storeMod,
    getCalls,
    postCalls,
    toastSuccesses,
    invalidatedKeys,
    setGetImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: null }));
  setGetImpl(async () => ({
    status: "success",
    data: {
      favorites: [
        { id: 101, store: { id: "42" }, created_at: "2026-01-01" },
        { id: 102, store: { id: 99 }, created_at: "2026-01-01" },
      ],
    },
  }));

  const headerBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  const cardBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });

  assert.equal(headerBtn.render().isFavorite, false);
  assert.equal(cardBtn.render().isFavorite, false);

  await headerBtn.render().button.props.onPress();

  assert.equal(getCalls.length, 1);
  assert.equal(getCalls[0].endpoint, "profile/7");
  assert.equal(
    postCalls.length,
    0,
    "must not POST add-to-favorite when profile already includes store",
  );
  assert.equal(toastSuccesses.at(-1), arMessages["Added to favorites"]);
  assert.deepEqual(
    storeMod.useStore.getState().user.favorites.map((f) => Number(f.store.id)),
    [42, 99],
  );
  assert.equal(headerBtn.render().isFavorite, true);
  assert.equal(cardBtn.render().isFavorite, true);
  assert.deepEqual([...invalidatedKeys.at(-1)], ["user", 7]);
});

test("AddToFavoriteBtn defect 2: removing while user.favorites is unloaded updates both mounted buttons via shared store list", async () => {
  const {
    storeMod,
    getCalls,
    postCalls,
    setGetImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: null }));
  setGetImpl(async () => ({
    status: "success",
    data: {
      favorites: [
        { id: 101, store: { id: 42 }, created_at: "2026-01-01" },
        { id: 102, store: { id: 99 }, created_at: "2026-01-01" },
      ],
    },
  }));

  const headerBtn = mountInstance({ storeId: 42, isFavoriteInitially: true });
  const cardBtn = mountInstance({ storeId: 42, isFavoriteInitially: true });

  assert.equal(headerBtn.render().isFavorite, true);
  assert.equal(cardBtn.render().isFavorite, true);

  await headerBtn.render().button.props.onPress();

  assert.equal(getCalls.length, 1);
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].endpoint, "stores/remove-from-favorite");
  assert.equal(headerBtn.render().isFavorite, false);
  assert.equal(
    cardBtn.render().isFavorite,
    false,
    "second mounted button must also reflect removal",
  );
  assert.deepEqual(
    storeMod.useStore.getState().user.favorites.map((f) => Number(f.store.id)),
    [99],
  );
});

test("AddToFavoriteBtn defect 3: shared module-level in-flight lock blocks a second mounted button for the same store and releases in finally", async () => {
  const {
    storeMod,
    postCalls,
    setPostImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(
    makeUser({
      id: 7,
      favorites: [{ id: 101, store: { id: 42 }, created_at: "2026-01-01" }],
    }),
  );

  const headerBtn = mountInstance({ storeId: 42, isFavoriteInitially: true });
  const cardBtn = mountInstance({ storeId: 42, isFavoriteInitially: true });
  const otherStoreBtn = mountInstance({
    storeId: 99,
    isFavoriteInitially: false,
  });

  let releaseFirst;
  let releaseOther;
  setPostImpl(
    (endpoint, body) =>
      new Promise((resolve) => {
        if (Number(body.store_id) === 42) releaseFirst = resolve;
        else releaseOther = resolve;
      }),
  );

  const rHeader = headerBtn.render();
  const rCard = cardBtn.render();
  const rOther = otherStoreBtn.render();

  const pHeader = rHeader.button.props.onPress();
  const pCard = rCard.button.props.onPress();
  const pOther = rOther.button.props.onPress();

  assert.equal(
    postCalls.filter((c) => Number(c.body.store_id) === 42).length,
    1,
    "second mounted button for same store must not send a duplicate request",
  );
  assert.equal(
    postCalls.filter((c) => Number(c.body.store_id) === 99).length,
    1,
    "different store id must not be blocked",
  );

  releaseFirst({ status: "success" });
  releaseOther({ status: "success" });
  await Promise.all([pHeader, pCard, pOther]);

  // Lock is released in finally even after an error, allowing a subsequent press
  setPostImpl(async () => {
    throw new Error("boom");
  });
  await headerBtn.render().button.props.onPress();
  const countAfterFail = postCalls.length;

  setPostImpl(async () => ({ status: "success" }));
  await cardBtn.render().button.props.onPress();
  assert.equal(postCalls.length, countAfterFail + 1);
});

test("AddToFavoriteBtn sends no POST when unloaded list already matches remove wish", async () => {
  const {
    arMessages,
    storeMod,
    getCalls,
    postCalls,
    toastSuccesses,
    setGetImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: null }));
  setGetImpl(async () => ({
    status: "success",
    data: {
      favorites: [{ id: 102, store: { id: 99 }, created_at: "2026-01-01" }],
    },
  }));

  const headerBtn = mountInstance({ storeId: 42, isFavoriteInitially: true });
  const cardBtn = mountInstance({ storeId: 42, isFavoriteInitially: true });

  await headerBtn.render().button.props.onPress();

  assert.equal(getCalls.length, 1);
  assert.equal(postCalls.length, 0);
  assert.equal(toastSuccesses.at(-1), arMessages["Removed from favorites"]);
  assert.equal(headerBtn.render().isFavorite, false);
  assert.equal(cardBtn.render().isFavorite, false);
  assert.deepEqual(
    storeMod.useStore.getState().user.favorites.map((f) => Number(f.store.id)),
    [99],
  );
});

test("AddToFavoriteBtn failed profile load (rejected or non-array favorites) shows error toast, sends no POST, and releases lock", async () => {
  const {
    arMessages,
    storeMod,
    postCalls,
    toastErrors,
    setGetImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: null }));
  const btn = mountInstance({ storeId: 42, isFavoriteInitially: false });

  // Case 1: profile returns non-array favorites
  setGetImpl(async () => ({ status: "success", data: { favorites: null } }));
  await btn.render().button.props.onPress();
  assert.equal(postCalls.length, 0);
  assert.equal(toastErrors.length, 1);
  assert.equal(toastErrors[0], arMessages.common.error_occurred);
  assert.equal(storeMod.useStore.getState().user.favorites, null);

  // Case 2: profile returns missing data
  setGetImpl(async () => ({ status: "error" }));
  await btn.render().button.props.onPress();
  assert.equal(postCalls.length, 0);
  assert.equal(toastErrors.length, 2);
  assert.equal(toastErrors[1], arMessages.common.error_occurred);

  // Case 3: profile GET throws
  setGetImpl(async () => {
    throw new Error("network down");
  });
  await btn.render().button.props.onPress();
  assert.equal(postCalls.length, 0);
  assert.equal(toastErrors.length, 3);
  assert.equal(toastErrors[2], arMessages.common.error_occurred);

  // Lock was released so a valid retry succeeds
  setGetImpl(async () => ({ status: "success", data: { favorites: [] } }));
  await btn.render().button.props.onPress();
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].endpoint, "stores/add-to-favorite");
});

test("AddToFavoriteBtn does not modify store if visitor signs out or switches during a request", async () => {
  const {
    storeMod,
    postCalls,
    setGetImpl,
    setPostImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  // Case 1: visitor switches during POST
  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: [] }));
  let releasePost;
  setPostImpl(
    () =>
      new Promise((resolve) => {
        releasePost = resolve;
      }),
  );

  const btn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  const pendingPost = btn.render().button.props.onPress();

  const otherVisitor = makeUser({
    id: 8,
    name: "Other",
    token: "tok-8",
    favorites: [{ id: 201, store: { id: 99 }, created_at: "2026-01-01" }],
  });
  storeMod.useStore.getState().setUser(otherVisitor);
  releasePost({ status: "success" });
  await pendingPost;

  assert.equal(storeMod.useStore.getState().user.id, 8);
  assert.deepEqual(
    storeMod.useStore.getState().user.favorites.map((f) => Number(f.store.id)),
    [99],
  );

  // Case 2: visitor signs out during POST
  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: [] }));
  const pendingSignOut = btn.render().button.props.onPress();
  storeMod.useStore.getState().setUser(null);
  releasePost({ status: "success" });
  await pendingSignOut;
  assert.equal(storeMod.useStore.getState().user, null);

  // Case 3: visitor switches during profile GET -> no POST and no store overwrite
  const postsBefore = postCalls.length;
  storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: null }));
  let releaseGet;
  setGetImpl(
    () =>
      new Promise((resolve) => {
        releaseGet = resolve;
      }),
  );
  setPostImpl(async () => ({ status: "success" }));

  const pendingGet = btn.render().button.props.onPress();
  storeMod.useStore.getState().setUser(otherVisitor);
  releaseGet({ status: "success", data: { favorites: [] } });
  await pendingGet;

  assert.equal(postCalls.length, postsBefore);
  assert.equal(storeMod.useStore.getState().user.id, 8);
  assert.deepEqual(
    storeMod.useStore.getState().user.favorites.map((f) => Number(f.store.id)),
    [99],
  );
});

test("store page uses CSS-only 660px breakpoint with no isMobile/innerWidth branches and no space-y margin leak", () => {
  // useDetectMobile.ts must be deleted
  assert.equal(
    fs.existsSync(path.join(root, "src/hooks/useDetectMobile.ts")),
    false,
    "src/hooks/useDetectMobile.ts must be deleted",
  );

  // No isMobile / useDetectMobile / innerWidth in store page components
  for (const rel of [
    "src/components/Pages/Stores/show/index.tsx",
    "src/components/StorePageComponents/StoreHeader.tsx",
    "src/components/StorePageComponents/StoreRatingCard.tsx",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal(/\bisMobile\b/.test(src), false, `${rel} must not reference isMobile`);
    assert.equal(
      /\buseDetectMobile\b/.test(src),
      false,
      `${rel} must not reference useDetectMobile`,
    );
    assert.equal(
      /\binnerWidth\b/.test(src),
      false,
      `${rel} must not reference innerWidth`,
    );
  }

  // Render StoreHeader and verify single <Image> + responsive classes + hidden rating/buttons below 660px
  const StoreHeader = loadTsModule(
    "src/components/StorePageComponents/StoreHeader.tsx",
    {
      extraMocks: {
        "next/image": { default: "img" },
        "lucide-react": { StarIcon: "svg" },
        "@/components/StorePageComponents/RateThisComponent": { default: "rate" },
        "@/components/StorePageComponents/AddToFavoriteBtn": { default: "fav" },
      },
    },
  ).default;

  const headerTree = StoreHeader({
    store_id: 42,
    store_slug: "example-store",
    store_image: "https://cdn.example.test/logo.png",
    store_title: "Example Store",
    store_rate: "4.9",
    store_voters: 20,
    store_isInFavorites: false,
    t: (k) => k,
  });

  const headerImages = findElements(headerTree, (el) => el.type === "img");
  assert.equal(headerImages.length, 1);
  assert.equal(headerImages[0].props.width, 106);
  assert.equal(headerImages[0].props.height, 60);
  assert.ok(headerImages[0].props.className.includes("w-[71px]"));
  assert.ok(headerImages[0].props.className.includes("h-[40px]"));
  assert.ok(headerImages[0].props.className.includes("min-[660px]:w-[106px]"));
  assert.ok(headerImages[0].props.className.includes("min-[660px]:h-[60px]"));

  const hiddenDesktopBlocks = findElements(
    headerTree,
    (el) =>
      el.type === "div" &&
      typeof el.props.className === "string" &&
      el.props.className.includes("hidden") &&
      el.props.className.includes("min-[660px]:flex"),
  );
  assert.equal(
    hiddenDesktopBlocks.length,
    2,
    "header rating and buttons wrapper must both use hidden min-[660px]:flex",
  );

  // Render StoreRatingCard and verify always rendered with min-[660px]:hidden
  const CardStub = Symbol("Card");
  const StoreRatingCard = loadTsModule(
    "src/components/StorePageComponents/StoreRatingCard.tsx",
    {
      extraMocks: {
        "../ui/card": { Card: CardStub, CardContent: "div" },
        "lucide-react": { StarIcon: "svg" },
        "@/components/StorePageComponents/RateThisComponent": { default: "rate" },
        "@/components/StorePageComponents/AddToFavoriteBtn": { default: "fav" },
      },
    },
  ).default;

  const ratingTree = StoreRatingCard({
    store_id: 42,
    store_slug: "example-store",
    store_title: "Example Store",
    store_rate: "4.9",
    store_voters: 20,
    store_isInFavorites: false,
    t: (k) => k,
  });
  assert.equal(ratingTree.type, CardStub);
  assert.ok(ratingTree.props.className.includes("min-[660px]:hidden"));

  // Render ShowStore and verify StoreRatingCard is NOT inside space-y-5 and both affiliate notes are rendered with opposite visibility
  const StoreRatingCardStub = Symbol("StoreRatingCard");
  const ShowStore = loadTsModule("src/components/Pages/Stores/show/index.tsx", {
    extraMocks: {
      "@/components/Modals/ShowCouponDetails": { default: "div" },
      "@/components/Pages/Home/FAQ": { default: "div" },
      "@/components/StorePageComponents/FollowStore": { default: "div" },
      "@/components/StorePageComponents/StoreCoupons": { default: "div" },
      "@/components/StorePageComponents/StoreHeader": {
        default: "header",
      },
      "@/components/StorePageComponents/StoreRatingCard": {
        default: StoreRatingCardStub,
      },
      "@/components/StorePageComponents/StoreSidePart": { default: "div" },
      "@/components/ui/skeleton": { Skeleton: "div" },
      "@/hooks/useStoreData": {
        useStoreData: () => ({
          isLoading: false,
          isError: false,
          data: {
            store: {
              id: 42,
              slug: "example-store",
              store_name: "Example Store",
              title: "Example Store Coupons",
              keywords: "Example",
              image: "https://cdn.example.test/logo.png",
              rate: "4.9",
              voters: 10,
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
        }),
      },
      "@/lib/storeHtmlUtils": {
        getContentDirection: () => "rtl",
        secureStoreHtmlLinks: (s) => s,
      },
      "@/services/ScrollPageAnalytics": { default: "div" },
      "@heroui/button": { Button: "button" },
      "@heroui/divider": { Divider: "hr" },
      "next-intl": {
        useLocale: () => "ar",
        useTranslations: () => (k) => k,
      },
      "next/dynamic": { default: () => "div" },
      "next/link": { default: "a" },
      "@/styles/htmlTablesScroll.module.css": { prose: "prose" },
      "next/image": { default: "img" },
      "../../Home/Hero": { default: "div" },
      "lucide-react": { Sparkles: "svg" },
    },
  }).default;

  const pageTree = ShowStore({ slug: "example-store" });
  const spaceYContainers = findElements(
    pageTree,
    (el) =>
      el.type === "div" &&
      typeof el.props.className === "string" &&
      el.props.className.includes("space-y-5"),
  );
  for (const container of spaceYContainers) {
    const nestedRatingCard = findElements(
      container,
      (el) => el.type === StoreRatingCardStub,
    );
    assert.equal(
      nestedRatingCard.length,
      0,
      "StoreRatingCard must not sit inside a space-y-5 container where display:none would leave top margin on its next sibling",
    );
  }

  const affiliateNodes = findElements(
    pageTree,
    (el) =>
      el.type === "div" &&
      collectText(el).join("").trim() === "Affiliate links",
  );
  assert.equal(affiliateNodes.length, 2);
  assert.ok(
    affiliateNodes.some(
      (n) =>
        n.props.className.includes("hidden") &&
        n.props.className.includes("min-[660px]:block"),
    ),
    "desktop affiliate note must use hidden min-[660px]:block",
  );
  assert.ok(
    affiliateNodes.some((n) => n.props.className.includes("min-[660px]:hidden")),
    "mobile affiliate note must use min-[660px]:hidden",
  );
});

test("error toasts in AddToFavoriteBtn, useStoresData, Blogs, Home/Blogs, and Home/Infos use ar/en translations and never append error.message", () => {
  const arMessages = JSON.parse(
    fs.readFileSync(path.join(root, "messages/ar.json"), "utf8"),
  );
  const enMessages = JSON.parse(
    fs.readFileSync(path.join(root, "messages/en.json"), "utf8"),
  );

  for (const key of [
    "common.error_occurred",
    "Failed to fetch stores",
    "Failed to fetch categories",
    "Failed to load blogs",
    "Failed to load infos",
  ]) {
    const arVal = resolveMessage(arMessages, key);
    const enVal = resolveMessage(enMessages, key);
    assert.equal(typeof arVal, "string", `messages/ar.json missing "${key}"`);
    assert.equal(typeof enVal, "string", `messages/en.json missing "${key}"`);
    assert.ok(arVal.trim().length > 0);
    assert.ok(enVal.trim().length > 0);
  }

  for (const rel of [
    "src/components/StorePageComponents/AddToFavoriteBtn.tsx",
    "src/components/Pages/Stores/index.tsx",
    "src/hooks/useStoresData.ts",
    "src/components/Pages/Blogs/index.tsx",
    "src/components/Pages/Home/Blogs.tsx",
    "src/components/Pages/Home/Infos.tsx",
  ]) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.equal(
      /toast\.error\(\s*["'`]/.test(src),
      false,
      `${rel} must not pass hard-coded English strings to toast.error`,
    );
    assert.equal(
      /error\.message/.test(src),
      false,
      `${rel} must never append error.message`,
    );
  }
});

test("a session refresh keeps the favorites the profile already loaded, and never hands them to another visitor", () => {
  let user = { id: 7, name: "old", favorites: [{ id: 1, store: { id: 3 } }] };
  let session = { user: { id: 7, email: "a@example.test", name: "new", token: "t" } };
  const useStore = (select) => select(useStore.getState());
  useStore.getState = () => ({ user, setUser: (next) => { user = next; } });
  const createElement = (type, props, ...children) => ({ type, props, children });
  const react = {
    default: { createElement, Fragment: "fragment" },
    createElement,
    Fragment: "fragment",
    lazy: () => "lazy",
    Suspense: "suspense",
    useEffect: (fn) => fn(),
  };
  const page = loadTsModule("src/lib/Providers.tsx", {
    reactMock: react,
    extraMocks: {
      "nuqs/adapters/react": { NuqsAdapter: "div" },
      "next-intl": { useLocale: () => "ar" },
      "next-auth/react": { useSession: () => ({ data: session }) },
      "@/store": { useStore },
      "@heroui/system": { HeroUIProvider: "div" },
      "nextjs-toploader": { default: "div" },
      "next/navigation": { useRouter: () => ({ push() {} }) },
      "js-cookie": { default: { set() {} } },
      "@/lib/QueryProvider": { default: "div" },
      "./QueryProvider": { default: "div" },
      "@/lib/api": { default: { request: { get: () => new Promise(() => {}) } } },
    },
  });
  page.default({ children: null });
  assert.equal(user.name, "new");
  assert.equal(user.favorites.length, 1);

  session = { user: { id: 8, email: "b@example.test", name: "other", token: "u" } };
  page.default({ children: null });
  assert.equal(user.id, 8);
  assert.equal(user.favorites, undefined);
});

test("Providers getUserProfile ignores late answers for other visitors, preserves button-stored favorites and latest token, and ignores missing data", async () => {
  let user = null;
  let getImpl = () => new Promise(() => {});
  const useStore = (select) => select(useStore.getState());
  useStore.getState = () => ({
    user,
    setUser: (next) => {
      user = next;
    },
  });
  const createElement = (type, props, ...children) => ({ type, props, children });
  const react = {
    default: { createElement, Fragment: "fragment" },
    createElement,
    Fragment: "fragment",
    lazy: () => "lazy",
    Suspense: "suspense",
    useEffect: (fn) => fn(),
  };
  const Providers = loadTsModule("src/lib/Providers.tsx", {
    reactMock: react,
    extraMocks: {
      "nuqs/adapters/react": { NuqsAdapter: "div" },
      "next-intl": { useLocale: () => "ar" },
      "next-auth/react": { useSession: () => ({ data: null }) },
      "@/store": { useStore },
      "@heroui/system": { HeroUIProvider: "div" },
      "nextjs-toploader": { default: "div" },
      "next/navigation": { useRouter: () => ({ push() {} }) },
      "js-cookie": { default: { set() {} } },
      "@/lib/QueryProvider": { default: "div" },
      "./QueryProvider": { default: "div" },
      "@/lib/api": { default: { request: { get: (ep) => getImpl(ep) } } },
    },
  }).default;

  const flushMicrotasks = () => new Promise((r) => setTimeout(r, 0));

  // 1. Late profile answer must not overwrite a favorites array already stored by AddToFavoriteBtn (even []), and keeps latest token
  user = { id: 7, name: "Initial", token: "tok-old", favorites: null };
  let resolveProfile;
  getImpl = () =>
    new Promise((resolve) => {
      resolveProfile = resolve;
    });
  Providers({ children: null });

  // Button updates favorites to [] and session refreshes token before profile resolves
  user = { id: 7, name: "Initial", token: "tok-new", favorites: [] };
  resolveProfile({
    data: {
      id: 7,
      name: "From Profile",
      favorites: [{ id: 101, store: { id: 42 } }],
    },
  });
  await flushMicrotasks();

  assert.equal(user.name, "From Profile");
  assert.deepEqual(user.favorites, []);
  assert.equal(user.token, "tok-new");

  // 2. When latest.favorites is still null/undefined, profile populates favorites and keeps latest token
  user = { id: 7, name: "Initial", token: "tok-1", favorites: null };
  getImpl = async () => ({
    data: {
      id: 7,
      name: "Loaded",
      favorites: [{ id: 101, store: { id: 42 } }],
    },
  });
  Providers({ children: null });
  await flushMicrotasks();

  assert.equal(user.name, "Loaded");
  assert.deepEqual(
    user.favorites.map((f) => f.store.id),
    [42],
  );
  assert.equal(user.token, "tok-1");

  // 3. Late profile answer after visitor switched to another id must do nothing
  user = { id: 7, name: "User 7", token: "tok-7", favorites: null };
  getImpl = () =>
    new Promise((resolve) => {
      resolveProfile = resolve;
    });
  Providers({ children: null });

  user = { id: 8, name: "User 8", token: "tok-8", favorites: null };
  resolveProfile({
    data: {
      id: 7,
      name: "Stale User 7",
      favorites: [{ id: 101, store: { id: 42 } }],
    },
  });
  await flushMicrotasks();

  assert.equal(user.id, 8);
  assert.equal(user.name, "User 8");
  assert.equal(user.token, "tok-8");
  assert.equal(user.favorites, null);

  // 4. Late profile answer after visitor signed out must do nothing
  user = { id: 7, name: "User 7", token: "tok-7", favorites: null };
  getImpl = () =>
    new Promise((resolve) => {
      resolveProfile = resolve;
    });
  Providers({ children: null });
  user = null;
  resolveProfile({
    data: {
      id: 7,
      name: "Stale User 7",
      favorites: [{ id: 101, store: { id: 42 } }],
    },
  });
  await flushMicrotasks();
  assert.equal(user, null);

  // 5. Answer with no data object changes nothing
  for (const badResponse of [null, undefined, {}, { data: null }, { data: "bad" }, { data: [] }]) {
    const before = { id: 7, name: "Keep Me", token: "tok-7", favorites: null };
    user = before;
    getImpl = async () => badResponse;
    Providers({ children: null });
    await flushMicrotasks();
    assert.strictEqual(user, before);
  }
});

test("the favorites page hands its fresh list to the hearts, but never a list being refetched or another visitor's", () => {
  const list = [{ id: 1, store: { id: 3, slug: "a" } }];
  let user = { id: 7, name: "n", favorites: [] };
  let query = {};
  const useStore = (select) => select(useStore.getState());
  useStore.getState = () => ({ user, setUser: (next) => { user = next; } });
  const createElement = (type, props, ...children) => ({ type, props, children });
  const page = loadTsModule("src/app/profile/favorites/page.tsx", {
    reactMock: {
      default: { createElement, Fragment: "fragment" },
      createElement,
      Fragment: "fragment",
      useEffect: (fn) => fn(),
    },
    extraMocks: {
      "@/components/ui/blur-fade": { default: "div" },
      "@/components/StorePageComponents/AddToFavoriteBtn": { default: "button" },
      "@/store": { useStore },
      "next/link": { default: "a" },
      "@/components/Empty": { default: "div" },
      "@heroui/avatar": { Avatar: "img" },
      "@/components/ui/skeleton": { Skeleton: "div" },
      "@/lib/htmlUtils": { secureHtmlLinks: (x) => x },
      "@tanstack/react-query": { useQuery: () => query },
      "@/lib/api": { default: { request: { get: async () => ({}) } } },
    },
  });
  query = { data: { id: 7, favorites: list }, status: "success", isLoading: false, isFetching: true };
  page.default();
  assert.deepEqual(user.favorites, []);
  query = { ...query, isFetching: false };
  page.default();
  assert.equal(user.favorites, list);
  assert.equal(user.name, "n");

  // The API answers the same stores with other counters: no write, or the profile re-renders and asks again forever
  const before = user;
  query = { ...query, data: { id: 7, favorites: [{ id: 1, store: { id: 3, slug: "a", used: 9 } }] } };
  page.default();
  assert.equal(user, before);

  // A failed refetch keeps the old rows on screen: they must not undo a change that succeeded
  user = { id: 7, name: "n", favorites: [] };
  query = { ...query, status: "error" };
  page.default();
  assert.deepEqual(user.favorites, []);
  query = { ...query, status: "success" };

  user = { id: 8, favorites: [] };
  page.default();
  assert.deepEqual(user.favorites, []);
});

test("ProfileLayout renders ask the profile API once, not on every render", async () => {
  let calls = 0;
  const client = new QueryClient();
  const createElement = (type, props, ...children) => ({ type, props, children });
  const shell = loadTsModule("src/app/profile/layout.tsx", {
    reactMock: {
      default: { createElement, Fragment: "fragment" },
      createElement,
      Fragment: "fragment",
    },
    extraMocks: {
      "next-intl": { useTranslations: () => (k) => k, useLocale: () => "ar" },
      "@/store": { useStore: (select) => select({ user: { id: 7, name: "n" } }) },
      "../../lib/get-query-client": { getQueryClient: () => client },
      "@/lib/get-query-client": { getQueryClient: () => client },
      "@/lib/api": { default: { request: { get: async () => { calls += 1; return { data: { id: 7 } }; } } } },
      "@heroui/avatar": { Avatar: "img" },
      "@/components/Pages/Profile/Navigation": { default: "nav" },
    },
  });
  for (let i = 0; i < 3; i += 1) {
    shell.default({ children: null });
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  client.clear();
  assert.equal(calls, 1);
});

test("AddToFavoriteBtn early press with a session sets token cookie, writes user to store, and completes toggle", async () => {
  const {
    arMessages,
    storeMod,
    getCalls,
    postCalls,
    toastErrors,
    toastSuccesses,
    cookieSetCalls,
    getGetSessionCalls,
    setGetSessionImpl,
    setGetImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(null);
  setGetSessionImpl(async () => ({
    user: makeUser({ id: 7, token: "early-tok", favorites: null }),
  }));
  setGetImpl(async () => ({
    status: "success",
    data: { favorites: [] },
  }));

  const btn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  assert.equal(btn.render().isFavorite, false);

  await btn.render().button.props.onPress();

  assert.equal(getGetSessionCalls(), 1);
  assert.equal(cookieSetCalls.length, 1);
  assert.deepEqual(cookieSetCalls[0], {
    name: "access_token",
    value: "early-tok",
    options: undefined,
  });
  assert.equal(getCalls.length, 1);
  assert.equal(getCalls[0].endpoint, "profile/7");
  assert.equal(
    getCalls[0].cookieAtCall,
    "early-tok",
    "access token cookie must be set before the first API request",
  );
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].endpoint, "stores/add-to-favorite");
  assert.deepEqual({ ...postCalls[0].body }, { store_id: 42 });
  assert.equal(postCalls[0].cookieAtCall, "early-tok");
  assert.equal(toastErrors.length, 0);
  assert.equal(toastSuccesses.at(-1), arMessages["Added to favorites"]);
  assert.equal(storeMod.useStore.getState().user.id, 7);
  assert.deepEqual(
    Array.from(storeMod.useStore.getState().user.favorites, (f) =>
      Number(f.store.id),
    ),
    [42],
  );
  assert.equal(btn.render().isFavorite, true);
  assert.equal(btn.render().isLoading, false);
});

test("AddToFavoriteBtn early press uses store user if store was populated during getSession wait", async () => {
  const {
    storeMod,
    getCalls,
    postCalls,
    cookieSetCalls,
    setGetSessionImpl,
    mountInstance,
    makeUser,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(null);
  let resolveSession;
  setGetSessionImpl(
    () =>
      new Promise((resolve) => {
        resolveSession = resolve;
      }),
  );

  const btn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  const press = btn.render().button.props.onPress();

  storeMod.useStore.getState().setUser(
    makeUser({
      id: 7,
      name: "From Providers",
      token: "providers-tok",
      favorites: [{ id: 102, store: { id: 99 }, created_at: "2026-01-01" }],
    }),
  );
  resolveSession({
    user: makeUser({
      id: 7,
      name: "From Session",
      token: "session-tok",
      favorites: null,
    }),
  });
  await press;

  assert.equal(
    getCalls.length,
    0,
    "must use store user's already-loaded favorites instead of overwriting store user",
  );
  assert.equal(cookieSetCalls.length, 0);
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].endpoint, "stores/add-to-favorite");
  assert.equal(storeMod.useStore.getState().user.name, "From Providers");
  assert.deepEqual(
    Array.from(storeMod.useStore.getState().user.favorites, (f) =>
      Number(f.store.id),
    ),
    [99, 42],
  );
});

test("AddToFavoriteBtn early press keeps the user loaded during the wait when the session read returns nothing or fails", async () => {
  for (const outcome of ["null", "throw"]) {
    const { storeMod, postCalls, toastErrors, setGetSessionImpl, mountInstance, makeUser } =
      createFavoriteHarness();
    storeMod.useStore.getState().setUser(null);
    setGetSessionImpl(async () => {
      storeMod.useStore.getState().setUser(makeUser({ id: 7, favorites: [] }));
      if (outcome === "throw") throw new Error("session endpoint failed");
      return null;
    });
    const btn = mountInstance({ storeId: 42, isFavoriteInitially: false });
    await btn.render().button.props.onPress();
    assert.equal(toastErrors.length, 0, outcome);
    assert.equal(postCalls.length, 1, outcome);
    assert.equal(postCalls[0].endpoint, "stores/add-to-favorite");
  }
});

test("AddToFavoriteBtn early press without a session (null, missing id, or thrown) shows login toast, sends nothing, and releases lock", async () => {
  const {
    arMessages,
    storeMod,
    getCalls,
    postCalls,
    toastErrors,
    cookieSetCalls,
    getGetSessionCalls,
    setGetSessionImpl,
    mountInstance,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(null);
  const btn = mountInstance({ storeId: 42, isFavoriteInitially: false });

  // Case 1: null session (anonymous visitor)
  setGetSessionImpl(async () => null);
  await btn.render().button.props.onPress();
  assert.equal(toastErrors.length, 1);
  assert.equal(toastErrors[0], arMessages.auth.please_login);
  assert.equal(btn.render().isLoading, false);

  // Case 2: session user without id
  setGetSessionImpl(async () => ({ user: { email: "anon@example.test" } }));
  await btn.render().button.props.onPress();
  assert.equal(toastErrors.length, 2);
  assert.equal(toastErrors[1], arMessages.auth.please_login);
  assert.equal(btn.render().isLoading, false);

  // Case 3: getSession throws
  setGetSessionImpl(async () => {
    throw new Error("session endpoint failed");
  });
  await btn.render().button.props.onPress();
  assert.equal(toastErrors.length, 3);
  assert.equal(toastErrors[2], arMessages.auth.please_login);
  assert.equal(btn.render().isLoading, false);

  assert.equal(getGetSessionCalls(), 3);
  assert.equal(getCalls.length, 0);
  assert.equal(postCalls.length, 0);
  assert.equal(cookieSetCalls.length, 0);
  assert.equal(storeMod.useStore.getState().user, null);
});

test("AddToFavoriteBtn lock and loading state cover the getSession wait and release after completion", async () => {
  const {
    storeMod,
    getGetSessionCalls,
    setGetSessionImpl,
    mountInstance,
  } = createFavoriteHarness();

  storeMod.useStore.getState().setUser(null);
  const pendingResolvers = [];
  setGetSessionImpl(
    () =>
      new Promise((resolve) => {
        pendingResolvers.push(resolve);
      }),
  );

  const headerBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  const cardBtn = mountInstance({ storeId: 42, isFavoriteInitially: false });
  const otherStoreBtn = mountInstance({
    storeId: 99,
    isFavoriteInitially: false,
  });

  const firstPress = headerBtn.render().button.props.onPress();
  assert.equal(headerBtn.render().isLoading, true);
  assert.equal(getGetSessionCalls(), 1);

  // Second presses for the same store during session wait must do nothing
  const dupSame = headerBtn.render().button.props.onPress();
  const dupSibling = cardBtn.render().button.props.onPress();
  assert.equal(getGetSessionCalls(), 1);

  // Different store id is not blocked
  const otherPress = otherStoreBtn.render().button.props.onPress();
  assert.equal(getGetSessionCalls(), 2);

  for (const resolve of pendingResolvers) resolve(null);
  await Promise.all([firstPress, dupSame, dupSibling, otherPress]);

  assert.equal(headerBtn.render().isLoading, false);
  assert.equal(otherStoreBtn.render().isLoading, false);

  // Lock was released so a subsequent press asks for the session again
  setGetSessionImpl(async () => null);
  await headerBtn.render().button.props.onPress();
  assert.equal(getGetSessionCalls(), 3);
  assert.equal(headerBtn.render().isLoading, false);
});

test("Stores page uses translated common.error_occurred toast on countriesError", () => {
  const arMessages = JSON.parse(
    fs.readFileSync(path.join(root, "messages/ar.json"), "utf8"),
  );
  const toastErrors = [];
  const createElement = (type, props, ...children) => ({
    type,
    props: props || {},
    children,
  });
  const react = {
    default: { createElement, Fragment: "fragment" },
    createElement,
    Fragment: "fragment",
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useCallback: (fn) => fn,
    useEffect: (fn) => {
      try {
        fn();
      } catch {
        // Ignore browser-only effects (window) in unit test
      }
    },
  };

  const Stores = loadTsModule("src/components/Pages/Stores/index.tsx", {
    reactMock: react,
    extraMocks: {
      "@/components/StorePageComponents/AddToFavoriteBtn": { default: "button" },
      "@/components/Empty": { default: "div" },
      "@/components/ui/custom-toast": {
        toast: { error: (msg) => toastErrors.push(msg) },
      },
      "@/components/ui/input": { Input: "input" },
      "@/components/ui/skeleton": { Skeleton: "div" },
      "@/hooks/useStoresData": {
        useCategoriesData: () => ({
          data: null,
          isLoading: false,
          isFetching: false,
        }),
        useStoresData: () => ({
          useStoresQuery: () => ({
            data: { stores: [], pagination: { current_page: 1, last_page: 1 } },
            isLoading: false,
            isFetching: false,
            isError: false,
            refetch: () => {},
          }),
        }),
      },
      "@/hooks/useCountriesData": {
        useCountriesData: () => ({
          data: [],
          error: new Error("countries failed"),
        }),
      },
      "@/lib/utils": { cn: (...parts) => parts.filter(Boolean).join(" ") },
      "@heroui/autocomplete": {
        Autocomplete: "div",
        AutocompleteItem: "div",
      },
      "@heroui/button": { Button: "button" },
      "@heroui/pagination": { Pagination: "nav" },
      "lucide-react": { LayoutGrid: "svg", XIcon: "svg" },
      "next-intl": {
        useTranslations: () => (key) => resolveMessage(arMessages, key) ?? key,
      },
      "next/image": { default: "img" },
      "next/link": { default: "a" },
      "next/navigation": {
        useSearchParams: () => new URLSearchParams(),
      },
      "./PageLinks": { default: "nav" },
      "@/lib/stores-list": {
        emptyStoreFilters: { search: "", category: "", country: "", page: 1 },
        hasStoreFilters: () => false,
        parseStoreFilters: () => ({
          search: "",
          category: "",
          country: "",
          page: 1,
        }),
        parseStorePage: () => 1,
        storeFilterHref: () => "/stores/",
      },
      "react-intersection-observer": {
        useInView: () => ({ ref: () => {}, inView: false }),
      },
    },
  }).default;

  Stores({ initialPage: 1 });
  assert.deepEqual(toastErrors, [arMessages.common.error_occurred]);
});
