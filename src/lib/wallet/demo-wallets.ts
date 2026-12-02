/**
 * Demo wallet identities (canonical spec: THREE demo wallets).
 * Each is a Devnet burner wallet stored in localStorage under its own key,
 * funded via the PREDICT faucet (1,000 mUSDC; the faucet does not add SOL
 * for fees). Switching wallets
 * only changes the active signer — it never moves funds and never signs for
 * another wallet.
 */
export interface DemoWalletIdentity {
  id: "demo-a" | "demo-b" | "demo-c" | "burner";
  label: string;
  role: string;
  storageKey: string;
}

export const DEMO_WALLETS: DemoWalletIdentity[] = [
  {
    id: "demo-a",
    label: "Trader A",
    role: "Established forecaster",
    storageKey: "mirror-demo-a",
  },
  {
    id: "demo-b",
    label: "Trader B",
    role: "Follower",
    storageKey: "mirror-demo-b",
  },
  {
    id: "demo-c",
    label: "Trader C",
    role: "Second trader · comparison",
    storageKey: "mirror-demo-c",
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
