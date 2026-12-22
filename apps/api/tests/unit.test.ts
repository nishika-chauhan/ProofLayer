import { Keypair, Transaction, SystemProgram } from "@solana/web3.js";
import { describe, expect, it } from "vitest";
import {
  buildRegisterContributionIx,
  deriveAttestationNonce,
  deriveContributionPda,
  deriveIssuerPda,
} from "../src/chain/registry.js";
import {
  LocalKeypairSigner,
  verifyEd25519Signature,
} from "../src/chain/signer.js";
import { parseBotCommand } from "../src/github/commands.js";
import { verifyWebhookSignature } from "../src/github/webhookVerify.js";
import {
  computeEvidenceHash,
  deriveUserCommitment,
  generateUserSalt,
} from "../src/services/commitments.js";
import {
  formatCrossRepoComment,
  rankRelevantContributions,
  type CrossRepoItem,
} from "../src/services/crossRepo.js";
import { signGitHubWebhook } from "./testHarness.js";

describe("apps/api unit tests", () => {
  it("parses /endorse and /revoke bot commands", () => {
    expect(parseBotCommand("/endorse")).toEqual({
      command: "endorse",
      kind: "Code",
      note: null,
    });
    expect(parseBotCommand("/endorse security audited CPI checks")).toEqual({
      command: "endorse",
      kind: "Security",
      note: "audited CPI checks",
    });
    expect(parseBotCommand("/endorse docs")).toEqual({
      command: "endorse",
      kind: "Docs",
      note: null,
    });
    expect(parseBotCommand("Looks good!\n/endorse test solid coverage")).toEqual({
      command: "endorse",
      kind: "Test",
      note: "solid coverage",
    });
    expect(parseBotCommand("/revoke correction wrong PR")).toEqual({
      command: "revoke",
      revokeKind: "Correction",
      note: "wrong PR",
    });
    expect(parseBotCommand("/revoke misconduct")).toEqual({
      command: "revoke",
      revokeKind: "Misconduct",
      note: null,
    });
    expect(parseBotCommand("/revoke bogus")?.command).toBe("revoke_invalid");
    expect(parseBotCommand("LGTM!")).toBeNull();
  });

  it("verifies HMAC-SHA256 webhook signatures in constant time", () => {
    const secret = "test-webhook-secret";
    const body = JSON.stringify({ hello: "world" });
    const sig = signGitHubWebhook(body, secret);

    expect(verifyWebhookSignature(body, sig, secret)).toBe(true);
    expect(verifyWebhookSignature(body, sig, "wrong-secret")).toBe(false);
    expect(verifyWebhookSignature(`${body} `, sig, secret)).toBe(false);
    expect(verifyWebhookSignature(body, undefined, secret)).toBe(false);
    expect(verifyWebhookSignature(body, "sha1=abc", secret)).toBe(false);
  });

  it("signs messages and transactions via LocalKeypairSigner and verifies Ed25519", async () => {
    const kp = Keypair.generate();
    const signer = new LocalKeypairSigner(kp);

    const msg = Buffer.from("prooflayer-auth-log-hash", "utf8");
    const sig = await signer.signMessage(msg);
    expect(verifyEd25519Signature(msg, sig, signer.publicKey)).toBe(true);
    expect(
      verifyEd25519Signature(Buffer.from("tampered"), sig, signer.publicKey)
    ).toBe(false);

    const tx = new Transaction({
      feePayer: signer.publicKey,
      recentBlockhash: Keypair.generate().publicKey.toBase58(),
    }).add(
      SystemProgram.transfer({
        fromPubkey: signer.publicKey,
        toPubkey: Keypair.generate().publicKey,
        lamports: 1000,
      })
    );
    const signedTx = await signer.signTransaction(tx);
    expect(signedTx.signatures[0].signature).toBeTruthy();
  });

  it("derives deterministic evidence hashes, salted commitments, and registry PDAs", () => {
    const h1 = computeEvidenceHash({ b: 2, a: 1, nested: { y: true, x: "hi" } });
    const h2 = computeEvidenceHash({ nested: { x: "hi", y: true }, a: 1, b: 2 });
    expect(h1).toBe(h2);
    expect(h1).toHaveLength(64);

    const salt = generateUserSalt();
    const c1 = deriveUserCommitment(123456n, salt);
    const c2 = deriveUserCommitment(123456n, salt);
    const c3 = deriveUserCommitment(999999n, salt);
    expect(c1.equals(c2)).toBe(true);
    expect(c1.equals(c3)).toBe(false);

    const [issuerPda] = deriveIssuerPda(42n);
    const [contribPda] = deriveContributionPda(42n, 7, c1);
    const nonce = deriveAttestationNonce(42n, 7, c1);
    expect(issuerPda.toBytes()).toHaveLength(32);
    expect(contribPda.toBytes()).toHaveLength(32);
    expect(contribPda.toBase58().length).toBeGreaterThanOrEqual(32);
    expect(contribPda.toBase58().length).toBeLessThanOrEqual(44);
    expect(nonce).toHaveLength(32);

    const built = buildRegisterContributionIx({
      relayer: Keypair.generate().publicKey,
      sasCredential: Keypair.generate().publicKey,
      sasSchema: Keypair.generate().publicKey,
      repoId: 42n,
      prNumber: 7,
      contributorCommitment: c1,
      endorserCommitment: c3,
      mergeSha: Buffer.alloc(20, 1),
      kind: "Code",
      evidenceHash: Buffer.from(h1, "hex"),
    });
    expect(built.contributionPda.equals(contribPda)).toBe(true);
  });

  it("ranks cross-repo records by language/path overlap and formats exact comment copy", () => {
    const candidates: CrossRepoItem[] = [
      {
        contributionId: "id-docs",
        repoId: 1n,
        repoFullName: "org/docs-site",
        prNumber: 4,
        prTitle: "Fix typo",
        prUrl: "https://github.com/org/docs-site/pull/4",
        kind: "Docs",
        prMergedAt: new Date("2026-12-01T00:00:00Z"),
        languages: ["Markdown"],
        touchedPaths: ["docs/intro.md"],
      },
      {
        contributionId: "id-rust",
        repoId: 2n,
        repoFullName: "solana-labs/anchor-utils",
        prNumber: 19,
        prTitle: "Harden PDA seed checks",
        prUrl: "https://github.com/solana-labs/anchor-utils/pull/19",
        kind: "Security",
        prMergedAt: new Date("2026-10-15T00:00:00Z"),
        languages: ["Rust", "TypeScript"],
        touchedPaths: ["programs/vault/src/lib.rs"],
      },
    ];

    const ranked = rankRelevantContributions(
      candidates,
      ["Rust"],
      ["programs/vault/src/state.rs"]
    );
    expect(ranked[0].contributionId).toBe("id-rust");

    const comment = formatCrossRepoComment({
      authorLogin: "alex",
      totalCount: 2,
      items: ranked,
      publicBaseUrl: "http://localhost:3000",
    });

    expect(comment).toContain("**ProofLayer** · @alex has 2 maintainer-endorsed contributions");
    expect(comment).toContain("- ✅ Harden PDA seed checks · `solana-labs/anchor-utils#19` · Security · Oct 2026");
    expect(comment).toContain("<details><summary>Details</summary>");
    expect(comment).toContain(
      "_Informational only. No history is not a negative signal. Endorsements are maintainer claims, not certifications._"
    );
  });
});
