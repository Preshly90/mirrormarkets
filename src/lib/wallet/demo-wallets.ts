/**
 * Demo wallet identities (canonical spec: THREE demo wallets).
 * Each is a Devnet burner wallet stored in localStorage under its own key,
 * funded via the PREDICT faucet (1,000 mUSDC; the faucet does not add SOL
 * for fees). Switching wallets
 * only changes the active signer — it never moves funds and never signs for
 * another wallet.
 */
export interface DemoWalletIdentity {
  id: "demo-a" | "demo-b" | "demo-c" | "burner" | "external";
  label: string;
  role: string;
  /**
   * localStorage key for the burner keypair. Empty for "external": a
   * connected adapter wallet has no burner key — never pass this to
   * loadOrCreateBurner.
   */
  storageKey: string;
  /**
   * Fixed Devnet address for this demo wallet. Set for the three rehearsal
   * wallets (A/B/C) so cards can load their real verified stats from
   * user_stats. The personal burner has no fixed address — it is provisioned
   * per browser.
   */
  address?: string;
}

export const DEMO_WALLETS: DemoWalletIdentity[] = [
  {
    id: "demo-a",
    label: "Trader A",
    role: "Established forecaster",
    storageKey: "mirror-demo-a",
    address: "2TLJmckmT2m47mZXVSMMkGpEy1fxFrKCYuGPkNzF4C1E",
  },
  {
    id: "demo-b",
    label: "Trader B",
    role: "Follower",
    storageKey: "mirror-demo-b",
    address: "77ePZVv9oK3qwbBpzjRZPVCNXnbVRmhuEVjHZ8D2Wj6U",
  },
  {
    id: "demo-c",
    label: "Trader C",
    role: "Second trader · comparison",
    storageKey: "mirror-demo-c",
    address: "8uqtbGySpcgDNYQEo3xAWWB2HpM1g5cpY1EacJhGy4Ez",
  },
];

export const PERSONAL_BURNER: DemoWalletIdentity = {
  id: "burner",
  label: "My burner wallet",
  role: "Your own demo wallet",
  storageKey: "mirror-burner",
};

export const ALL_WALLETS: DemoWalletIdentity[] = [...DEMO_WALLETS, PERSONAL_BURNER];

export const ACTIVE_WALLET_KEY = "mirror-active-wallet";
