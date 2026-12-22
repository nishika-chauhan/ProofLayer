import { expect, test, type Page } from "@playwright/test";
import { Keypair } from "@solana/web3.js";
import { createPrivateKey, sign as cryptoSign } from "node:crypto";

const API_URL = "http://127.0.0.1:3101";

interface Fixtures {
  repo1Id: string;
  repo2Id: string;
  alexPr12Id: string;
  alexPr18Id: string;
  alexPr9RevokedId: string;
  benPr21Id: string;
  neverIssuedId: string;
}

function keypairToPkcs8PrivateKey(kp: Keypair) {
  const seed = kp.secretKey.slice(0, 32);
  const pkcs8Prefix = Buffer.from("302e020100300506032b657004220420", "hex");
  return createPrivateKey({
    key: Buffer.concat([pkcs8Prefix, seed]),
    format: "der",
    type: "pkcs8",
  });
}

async function resetFixtures(page: Page): Promise<Fixtures> {
  const res = await page.request.post(`${API_URL}/test/reset`);
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { fixtures: Fixtures };
  return body.fixtures;
}

async function loginAs(
  page: Page,
  userId: string,
  login: string,
  redirect = "/dashboard"
): Promise<void> {
  await page.goto(
    `${API_URL}/test/login?userId=${encodeURIComponent(userId)}&login=${encodeURIComponent(
      login
    )}&redirect=${encodeURIComponent(redirect)}`
  );
  await page.waitForURL((url) => url.pathname === redirect);
}

async function installMockSolanaWallet(page: Page, kp: Keypair): Promise<void> {
  const privKey = keypairToPkcs8PrivateKey(kp);
  await page.exposeFunction(
    "__e2eSignSolanaBytes",
    (messageBytes: number[]): number[] => {
      const sig = cryptoSign(null, Buffer.from(messageBytes), privKey);
      return Array.from(sig);
    }
  );

  const pubkeyBase58 = kp.publicKey.toBase58();
  const pubkeyBytes = Array.from(kp.publicKey.toBytes());

  await page.addInitScript(
    ({ address, rawPubkey }: { address: string; rawPubkey: number[] }) => {
      const listeners = new Map<string, Set<(arg: unknown) => void>>();
      const account = {
        address,
        publicKey: new Uint8Array(rawPubkey),
        chains: ["solana:devnet"],
        features: ["solana:signAndSendTransaction", "solana:signMessage"],
      };

      const emit = (event: string, data: unknown) => {
        const set = listeners.get(event);
        if (!set) return;
        for (const fn of set) fn(data);
      };

      const wallet = {
        version: "1.0.0",
        name: "Test Solana Wallet",
        icon: "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxNiIgaGVpZ2h0PSIxNiI+PC9zdmc+",
        chains: ["solana:devnet", "solana:testnet"],
        accounts: [] as typeof account[],
        features: {
          "standard:connect": {
            version: "1.0.0",
            connect: async () => {
              wallet.accounts = [account];
              emit("change", { accounts: wallet.accounts });
              return { accounts: wallet.accounts };
            },
          },
          "standard:disconnect": {
            version: "1.0.0",
            disconnect: async () => {
              wallet.accounts = [];
              emit("change", { accounts: wallet.accounts });
            },
          },
          "standard:events": {
            version: "1.0.0",
            on: (event: string, listener: (arg: unknown) => void) => {
              if (!listeners.has(event)) listeners.set(event, new Set());
              listeners.get(event)!.add(listener);
              return () => listeners.get(event)?.delete(listener);
            },
          },
          "solana:signAndSendTransaction": {
            version: "1.0.0",
            supportedTransactionVersions: ["legacy", 0],
            signAndSendTransaction: async () => [],
          },
          "solana:signMessage": {
            version: "1.0.0",
            signMessage: async (
              ...inputs: Array<{ message: Uint8Array }>
            ) => {
              const out: Array<{
                signedMessage: Uint8Array;
                signature: Uint8Array;
              }> = [];
              const signer = (
                window as unknown as {
                  __e2eSignSolanaBytes: (bytes: number[]) => Promise<number[]>;
                }
              ).__e2eSignSolanaBytes;
              for (const input of inputs) {
                const sigArr = await signer(Array.from(input.message));
                out.push({
                  signedMessage: input.message,
                  signature: new Uint8Array(sigArr),
                });
              }
              return out;
            },
          },
        },
      };

      const register = (api: { register: (w: unknown) => void }) => {
        api.register(wallet);
      };

      window.addEventListener("wallet-standard:app-ready", (event: Event) => {
        const ce = event as CustomEvent<{ register: (w: unknown) => void }>;
        if (ce.detail?.register) register(ce.detail);
      });

      window.dispatchEvent(
        new CustomEvent("wallet-standard:register-wallet", {
          detail: register,
        })
      );
    },
    { address: pubkeyBase58, rawPubkey: pubkeyBytes }
  );
}

test.describe("ProofLayer Web E2E", () => {
  test("landing page has single h1, primary nav, responsive popover menu, no scoring language", async ({
    page,
  }) => {
    await page.goto("/");

    await expect(page.locator("h1#main-content")).toHaveCount(1);
    await expect(page.locator('nav[aria-label="Primary"]')).toHaveCount(1);
    await expect(
      page.getByRole("link", { name: "Install GitHub App" })
    ).toBeVisible();

    const bodyText = await page.locator("main").innerText();
    expect(bodyText).not.toMatch(/trust score|leaderboard|ranking/i);
    expect(bodyText).toContain("No history is not a negative signal");

    // Mobile narrow viewport checks popover menu and zero horizontal overflow
    await page.setViewportSize({ width: 375, height: 812 });
    const menuBtn = page.getByRole("button", { name: "Menu" });
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
    await expect(menuBtn).toHaveAttribute("aria-expanded", "true");
    await expect(
      page
        .locator('nav[aria-label="Primary"]')
        .getByRole("link", { name: "Contributor Dashboard" })
    ).toBeVisible();

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1
    );
    expect(overflow).toBe(false);
  });

  test("contributor claim flow, public profile toggle, hide, and permanent removal", async ({
    page,
  }) => {
    await resetFixtures(page);

    // Public profile before claiming is empty / unavailable
    await page.goto("/u/alex");
    await expect(page.getByText("No public profile available")).toBeVisible();

    // Sign in as contributor @alex
    await loginAs(page, "7001", "alex", "/dashboard");

    const pr12Row = page.locator("tr", {
      hasText: "Add verifiable attestation parser",
    });
    const pr18Row = page.locator("tr", { hasText: "Add API documentation" });
    await expect(pr12Row).toBeVisible();
    await expect(pr18Row).toBeVisible();
    await expect(pr12Row.getByText("Unclaimed", { exact: true })).toBeVisible();

    // Claim both records
    await pr12Row.getByRole("button", { name: "Claim", exact: true }).click();
    await expect(pr12Row.getByText("Claimed", { exact: true })).toBeVisible();

    await pr18Row.getByRole("button", { name: "Claim", exact: true }).click();
    await expect(pr18Row.getByText("Claimed", { exact: true })).toBeVisible();

    // Still private while toggle is off
    await page.goto("/u/alex");
    await expect(page.getByText("No public profile available")).toBeVisible();

    // Enable public profile switch
    await page.goto("/dashboard");
    const profileSwitch = page.locator("#public-profile-switch");
    await profileSwitch.click();
    await expect(
      page.locator("label[for='public-profile-switch']")
    ).toHaveText("Public profile enabled");

    // Public profile shows only claimed Active records (not revoked PR 9)
    await page.goto("/u/alex");
    await expect(
      page.getByText("Add verifiable attestation parser")
    ).toBeVisible();
    await expect(page.getByText("Add API documentation")).toBeVisible();
    await expect(
      page.getByText("Experimental cache prototype")
    ).toHaveCount(0);

    // Hide PR 18 -> vanishes from /u/alex
    await page.goto("/dashboard");
    await pr18Row.getByRole("button", { name: "Hide", exact: true }).click();
    await expect(pr18Row.getByText("Hidden", { exact: true })).toBeVisible();

    await page.goto("/u/alex");
    await expect(
      page.getByText("Add verifiable attestation parser")
    ).toBeVisible();
    await expect(page.getByText("Add API documentation")).toHaveCount(0);

    // Remove PR 18 via native <dialog> -> disappears from dashboard
    await page.goto("/dashboard");
    await pr18Row.getByRole("button", { name: "Remove" }).click();
    const removeDialog = page.locator("dialog.pl-dialog");
    await expect(removeDialog).toBeVisible();
    await removeDialog
      .getByRole("button", { name: "Confirm removal" })
      .click();
    await expect(pr18Row).toHaveCount(0);
    await expect(pr12Row).toBeVisible();
  });

  test("optional Sign-In With Solana wallet link flow", async ({ page }) => {
    await resetFixtures(page);
    const kp = Keypair.generate();
    await installMockSolanaWallet(page, kp);

    await loginAs(page, "7001", "alex", "/dashboard");

    // Claim + enable public profile so linked wallet is inspectable on /u/alex too
    const pr12Row = page.locator("tr", {
      hasText: "Add verifiable attestation parser",
    });
    await pr12Row.getByRole("button", { name: "Claim" }).click();
    await page.locator("#public-profile-switch").click();

    await expect(page.locator("#wallet-adapter-select")).toHaveValue(
      "Test Solana Wallet"
    );
    await page.getByRole("button", { name: "Connect wallet" }).click();
    await page.getByRole("button", { name: /Sign & link wallet/i }).click();

    const pubkeyStr = kp.publicKey.toBase58();
    await expect(page.locator("main ul").getByText(pubkeyStr)).toBeVisible();

    // Public profile displays verified wallet
    await page.goto("/u/alex");
    await expect(page.locator("main ul").getByText(pubkeyStr)).toBeVisible();

    // Unlink wallet removes it
    await page.goto("/dashboard");
    await page.getByRole("button", { name: "Unlink wallet" }).click();
    await expect(page.getByText("No Solana wallet linked yet.")).toBeVisible();
  });

  test("public record page renders Active, Revoked, and Never issued states + issuer page", async ({
    page,
  }) => {
    const fixtures = await resetFixtures(page);

    // 1. Active state
    await page.goto(`/c/${fixtures.alexPr12Id}`);
    await expect(page.getByText("Active", { exact: true }).first()).toBeVisible();
    await expect(
      page.getByRole("link", { name: "acme/repo-alpha", exact: true })
    ).toBeVisible();
    await expect(page.getByText("Clean parser implementation")).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "Informational disclaimer" })
    ).toContainText("No history is not a negative signal.");

    // 2. Revoked state
    await page.goto(`/c/${fixtures.alexPr9RevokedId}`);
    await expect(
      page.getByRole("heading", { name: /Revoked endorsement \(Withdrawn\)/i })
    ).toBeVisible();
    await expect(page.getByText("Reverted prototype in follow-up")).toBeVisible();

    // 3. Never issued state
    await page.goto(`/c/${fixtures.neverIssuedId}`);
    await expect(page.getByText("Never issued", { exact: true })).toBeVisible();
    await expect(
      page.getByRole("complementary", { name: "Informational disclaimer" })
    ).toContainText("No history is not a negative signal.");

    // Issuer transparency page /i/:repoId
    await page.goto(`/i/${fixtures.repo1Id}`);
    await expect(
      page.getByRole("heading", { name: "acme/repo-alpha" })
    ).toBeVisible();
    await expect(page.getByText("@maria")).toBeVisible();
    await expect(
      page.getByText("Verified sequential hash chain")
    ).toBeVisible();
  });

  test("maintainer view lists repos and revokes an endorsement via dialog", async ({
    page,
  }) => {
    const fixtures = await resetFixtures(page);
    await loginAs(page, "8001", "maria", "/maintainer");

    await expect(
      page.getByRole("rowheader", { name: "acme/repo-alpha", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("rowheader", { name: "other/repo-beta", exact: true })
    ).toBeVisible();

    const benRow = page.locator("tr", { hasText: "Improve benchmark harness" });
    await expect(benRow).toBeVisible();
    await benRow.getByRole("button", { name: "Revoke" }).click();

    const revokeDialog = page.locator("dialog.pl-dialog");
    await expect(revokeDialog).toBeVisible();
    await revokeDialog.locator("#revoke-kind-select").selectOption("Correction");
    await revokeDialog
      .locator("#revoke-note-input")
      .fill("Superseded by follow-up PR");
    await revokeDialog.getByRole("button", { name: "Confirm revoke" }).click();

    await expect(benRow.getByText("Revoked (Correction)")).toBeVisible();

    await page.goto(`/c/${fixtures.benPr21Id}`);
    await expect(
      page.getByRole("heading", { name: /Revoked endorsement \(Correction\)/i })
    ).toBeVisible();
    await expect(page.getByText("Superseded by follow-up PR")).toBeVisible();
  });
});
