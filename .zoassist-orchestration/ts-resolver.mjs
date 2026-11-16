import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";

const mockPackageUrl = "data:text/javascript," + encodeURIComponent(`
const makeProxy = () => {
  const store = {};
  const fn = function() { return p; };
  const p = new Proxy(fn, {
    get: (target, prop) => {
      if (prop === 'then') return undefined;
      if (prop in store) return store[prop];
      return makeProxy();
    },
    set: (target, prop, value) => {
      store[prop] = value;
      return true;
    },
    apply: () => makeProxy(),
    construct: () => makeProxy()
  });
  return p;
};

export default makeProxy();
export const Router = () => {
  const routes = [];
  const r = {
    stack: routes,
    use(...args) { return r; },
    get(path, ...handlers) {
      routes.push({ route: { path, methods: { get: true }, stack: handlers.map(h => ({ handle: h })) } });
      return r;
    },
    post(path, ...handlers) {
      routes.push({ route: { path, methods: { post: true }, stack: handlers.map(h => ({ handle: h })) } });
      return r;
    },
    put(path, ...handlers) {
      routes.push({ route: { path, methods: { put: true }, stack: handlers.map(h => ({ handle: h })) } });
      return r;
    },
    patch(path, ...handlers) {
      routes.push({ route: { path, methods: { patch: true }, stack: handlers.map(h => ({ handle: h })) } });
      return r;
    },
    delete(path, ...handlers) {
      routes.push({ route: { path, methods: { delete: true }, stack: handlers.map(h => ({ handle: h })) } });
      return r;
    },
  };
  return r;
};
const makeZodProxy = () => {
  const p = new Proxy(function() { return p; }, {
    get: (target, prop) => {
      if (prop === 'then') return undefined;
      if (prop === 'safeParse') {
        return (data) => {
          if (globalThis.__mockZodSafeParse) {
            return globalThis.__mockZodSafeParse(data);
          }
          return {
            success: true,
            data,
            error: { flatten: () => ({ fieldErrors: {} }) }
          };
        };
      }
      return makeZodProxy();
    },
    apply: () => makeZodProxy(),
    construct: () => makeZodProxy()
  });
  return p;
};
export const z = makeZodProxy();
export const Schema = makeProxy();
export const model = () => makeProxy();
export const cert = () => ({});
export const getApps = () => [];
export const initializeApp = () => ({});
export const isInsideBoundingBox = () => true;
export const formatINR = (paise) => "₹" + (paise / 100).toFixed(2);
export const getAuth = () => ({
  verifyIdToken: (token) => {
    if (globalThis.__mockFirebaseVerifyIdToken) {
      return globalThis.__mockFirebaseVerifyIdToken(token);
    }
    return Promise.resolve({ uid: "mock-default-uid", phone_number: "+919876543210" });
  },
  revokeRefreshTokens: () => Promise.resolve(),
});
`);

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    if (specifier.endsWith(".js")) {
      const tsSpecifier = specifier.slice(0, -3) + ".ts";
      try {
        return await nextResolve(tsSpecifier, context);
      } catch {
        // Fall back to original error
      }
    }
    // If third-party package not found (node_modules absent)
    if (!specifier.startsWith(".") && !specifier.startsWith("/") && !specifier.startsWith("node:")) {
      return {
        url: mockPackageUrl,
        format: "module",
        shortCircuit: true,
      };
    }
    throw err;
  }
}
