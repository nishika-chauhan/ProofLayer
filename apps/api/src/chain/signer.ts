import { Keypair, PublicKey, Transaction } from "@solana/web3.js";
import { createPrivateKey, createPublicKey, sign as cryptoSign, verify as cryptoVerify } from "node:crypto";
import { readFileSync } from "node:fs";

/**
 * Abstraction over transaction and message signing so a KMS/HSM signer
 * can replace LocalKeypairSigner without changing application logic.
 */
export interface Signer {
  readonly publicKey: PublicKey;
  signTransaction(tx: Transaction): Promise<Transaction>;
  signMessage(message: Uint8Array): Promise<Uint8Array>;
}

const ED25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

export class LocalKeypairSigner implements Signer {
  public readonly publicKey: PublicKey;
  private readonly keypair: Keypair;

  constructor(keypair: Keypair) {
    this.keypair = keypair;
    this.publicKey = keypair.publicKey;
  }

  static fromSecretKeyBytes(secretKey: Uint8Array): LocalKeypairSigner {
    return new LocalKeypairSigner(Keypair.fromSecretKey(secretKey));
  }

  static fromJsonString(json: string): LocalKeypairSigner {
    const parsed = JSON.parse(json) as number[];
    return LocalKeypairSigner.fromSecretKeyBytes(Uint8Array.from(parsed));
  }

  static fromFile(filePath: string): LocalKeypairSigner {
    const raw = readFileSync(filePath, "utf8");
    return LocalKeypairSigner.fromJsonString(raw);
  }

  async signTransaction(tx: Transaction): Promise<Transaction> {
    tx.partialSign(this.keypair);
    return tx;
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    const seed = this.keypair.secretKey.subarray(0, 32);
    const keyObj = createPrivateKey({
      key: Buffer.concat([ED25519_PKCS8_PREFIX, Buffer.from(seed)]),
      format: "der",
      type: "pkcs8",
    });
    return new Uint8Array(cryptoSign(null, Buffer.from(message), keyObj));
  }
}

export interface KmsSignerConfig {
  backend: "local" | "kms";
  keypairJson?: string;
  keypairPath?: string;
  kmsKeyId?: string;
  allowEphemeralFallback?: boolean;
}

/**
 * Factory creating a Signer from config. Never silently falls back from KMS to local,
 * and rejects production startup without explicit persistent key material.
 */
export function createSignerFromConfig(cfg: KmsSignerConfig): {
  signer: Signer;
  ephemeral: boolean;
} {
  if (cfg.backend === "kms") {
    throw new Error(
      `RELAYER_SIGNER_BACKEND=kms selected (keyId=${cfg.kmsKeyId ?? "unset"}), ` +
        "but no KMS adapter is wired in this build. See docs/KMS_MIGRATION.md to bind an AWS/GCP Ed25519 KMS Signer."
    );
  }
  if (cfg.keypairJson) {
    return {
      signer: LocalKeypairSigner.fromJsonString(cfg.keypairJson),
      ephemeral: false,
    };
  }
  if (cfg.keypairPath) {
    return {
      signer: LocalKeypairSigner.fromFile(cfg.keypairPath),
      ephemeral: false,
    };
  }
  if (cfg.allowEphemeralFallback === false) {
    throw new Error(
      "RELAYER_KEYPAIR_JSON or RELAYER_KEYPAIR_PATH must be provided when ephemeral fallback is disabled"
    );
  }
  return {
    signer: new LocalKeypairSigner(Keypair.generate()),
    ephemeral: true,
  };
}

export function verifyEd25519Signature(
  message: Uint8Array,
  signature: Uint8Array,
  publicKey: PublicKey
): boolean {
  try {
    const keyObj = createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, publicKey.toBuffer()]),
      format: "der",
      type: "spki",
    });
    return cryptoVerify(null, Buffer.from(message), keyObj, Buffer.from(signature));
  } catch {
    return false;
  }
}
