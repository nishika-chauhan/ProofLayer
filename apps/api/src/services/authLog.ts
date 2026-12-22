import { PublicKey } from "@solana/web3.js";
import { desc } from "drizzle-orm";
import type { Signer } from "../chain/signer.js";
import { verifyEd25519Signature } from "../chain/signer.js";
import type { AppDb } from "../db/index.js";
import { authorizationLog } from "../db/schema.js";
import { canonicalJson, sha256Hex } from "./commitments.js";

export type AuthLogAction = "authorize" | "suspend" | "reactivate";

export const GENESIS_PREV_HASH = "0".repeat(64);

export interface AppendAuthLogInput {
  repoId: bigint;
  action: AuthLogAction;
  actorGithubId: bigint | null;
  installationId: bigint;
  payload: Record<string, unknown>;
}

export interface AuthLogEntryRecord {
  seq: number;
  repoId: bigint;
  action: AuthLogAction;
  actorGithubId: bigint | null;
  installationId: bigint;
  payloadJson: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  signature: string;
}

export function computeAuthLogEntryHash(
  prevHash: string,
  input: AppendAuthLogInput
): string {
  const canonical = canonicalJson({
    prevHash,
    repoId: input.repoId.toString(),
    action: input.action,
    actorGithubId: input.actorGithubId?.toString() ?? null,
    installationId: input.installationId.toString(),
    payload: input.payload,
  });
  return sha256Hex(`${prevHash}:${canonical}`);
}

export async function appendAuthorizationLog(
  db: AppDb,
  signer: Signer,
  input: AppendAuthLogInput
): Promise<AuthLogEntryRecord> {
  return db.transaction(async (tx) => {
    const latest = await tx
      .select({ entryHash: authorizationLog.entryHash })
      .from(authorizationLog)
      .orderBy(desc(authorizationLog.seq))
      .limit(1);

    const prevHash = latest[0]?.entryHash ?? GENESIS_PREV_HASH;
    const entryHash = computeAuthLogEntryHash(prevHash, input);
    const sigBytes = await signer.signMessage(Buffer.from(entryHash, "hex"));
    const signature = Buffer.from(sigBytes).toString("hex");

    const [inserted] = await tx
      .insert(authorizationLog)
      .values({
        repoId: input.repoId,
        action: input.action,
        actorGithubId: input.actorGithubId,
        installationId: input.installationId,
        payloadJson: input.payload,
        prevHash,
        entryHash,
        signature,
      })
      .returning();

    return {
      seq: inserted.seq,
      repoId: inserted.repoId,
      action: inserted.action,
      actorGithubId: inserted.actorGithubId,
      installationId: inserted.installationId,
      payloadJson: inserted.payloadJson,
      prevHash: inserted.prevHash,
      entryHash: inserted.entryHash,
      signature: inserted.signature,
    };
  });
}

export function verifyAuthorizationLogChain(
  entries: AuthLogEntryRecord[],
  signerPubkey: PublicKey
): { valid: boolean; brokenAtSeq?: number; reason?: string } {
  let expectedPrev = GENESIS_PREV_HASH;
  for (const entry of entries) {
    if (entry.prevHash !== expectedPrev) {
      return {
        valid: false,
        brokenAtSeq: entry.seq,
        reason: `prevHash mismatch: expected ${expectedPrev}, got ${entry.prevHash}`,
      };
    }
    const recomputed = computeAuthLogEntryHash(entry.prevHash, {
      repoId: entry.repoId,
      action: entry.action,
      actorGithubId: entry.actorGithubId,
      installationId: entry.installationId,
      payload: entry.payloadJson,
    });
    if (recomputed !== entry.entryHash) {
      return {
        valid: false,
        brokenAtSeq: entry.seq,
        reason: `entryHash mismatch at seq ${entry.seq}`,
      };
    }
    const sigOk = verifyEd25519Signature(
      Buffer.from(entry.entryHash, "hex"),
      Buffer.from(entry.signature, "hex"),
      signerPubkey
    );
    if (!sigOk) {
      return {
        valid: false,
        brokenAtSeq: entry.seq,
        reason: `invalid Ed25519 signature at seq ${entry.seq}`,
      };
    }
    expectedPrev = entry.entryHash;
  }
  return { valid: true };
}
