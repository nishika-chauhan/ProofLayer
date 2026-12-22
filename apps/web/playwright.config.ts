import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3100",
    trace: "on-first-retry",
  },
  webServer: [
    {
      command: "pnpm --filter @prooflayer/api exec tsx tests/e2eServer.ts",
      url: "http://127.0.0.1:3101/healthz",
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        MOCK_API_PORT: "3101",
        PUBLIC_BASE_URL: "http://127.0.0.1:3100",
      },
    },
    {
      command:
        'node -e "const fs=require(\'fs\'),cp=require(\'child_process\');if(!fs.existsSync(\'.next\'))cp.execSync(\'pnpm exec next build\',{stdio:\'inherit\'});cp.execSync(\'pnpm exec next start -H 127.0.0.1 -p 3100\',{stdio:\'inherit\'});"',
      url: "http://127.0.0.1:3100",
      reuseExistingServer: false,
      timeout: 240_000,
      env: {
        NEXT_PUBLIC_SOLANA_CLUSTER: "devnet",
        NEXT_TELEMETRY_DISABLED: "1",
      },
    },
  ],
});
