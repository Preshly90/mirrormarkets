/**
 * Empty stub for Node's `fs` module in the browser bundle.
 *
 * `@anchor-lang/core`'s browser build contains a Node-only code path
 * (`NodeWallet.local()`) that does `require("fs")`. That path is never
 * called in the browser — the app signs with burner Keypairs, not with a
 * wallet file — but Turbopack still needs `fs` to resolve at build time.
 * This stub satisfies the resolver; it is never executed.
 */
export {};
