import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  // NOTE (UI builder, 2026-12-02): `cacheComponents: true` was removed because
  // it is incompatible with the API routes' `export const dynamic =
  // "force-dynamic"` (12 routes under src/app/api/, owned by the API agent).
  // Either this flag stays off, or the API agent drops `dynamic` from the
  // routes (POST handlers are dynamic by default) and the flag can return.
  // `partialPrefetching` depends on the cache-components mode, so it went too.
  turbopack: {
    // `@anchor-lang/core`'s browser build has a Node-only `require("fs")`
    // inside `NodeWallet.local()`, which the browser never calls. Alias it
    // to an empty stub so the client bundle resolves (see src/polyfills/fs-stub.ts).
    resolveAlias: {
      fs: "./src/polyfills/fs-stub.ts",
    },
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
