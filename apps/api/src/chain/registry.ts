import {
  Connection,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash } from "node:crypto";
import type { Signer } from "./signer.js";

export const DEFAULT_REGISTRY_PROGRAM_ID = new PublicKey(
  "7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew"
);
export const SAS_PROGRAM_ID = new PublicKey(
  "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG"
);
export const SAS_EVENT_AUTHORITY = new PublicKey(
  "DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g"
);

export type IssuerStatusName = "Active" | "Suspended";
export type ContributionKindName =
  | "Code"
  | "Docs"
  | "Test"
  | "Security"
  | "Design"
  | "Other";
export type ContributionStatusName = "Active" | "Revoked";
export type RevokeKindName = "None" | "Correction" | "Withdrawn" | "Misconduct";

const ISSUER_STATUS_TO_NUM: Record<IssuerStatusName, number> = {
  Active: 0,
  Suspended: 1,
};

const NUM_TO_ISSUER_STATUS: Record<number, IssuerStatusName> = {
  0: "Active",
  1: "Suspended",
};

const KIND_TO_NUM: Record<ContributionKindName, number> = {
  Code: 0,
  Docs: 1,
  Test: 2,
  Security: 3,
  Design: 4,
  Other: 5,
};

const NUM_TO_KIND: Record<number, ContributionKindName> = {
  0: "Code",
  1: "Docs",
  2: "Test",
  3: "Security",
  4: "Design",
  5: "Other",
};

const NUM_TO_CONTRIB_STATUS: Record<number, ContributionStatusName> = {
  0: "Active",
  1: "Revoked",
};

const REVOKE_KIND_TO_NUM: Record<RevokeKindName, number> = {
  None: 0,
  Correction: 1,
  Withdrawn: 2,
  Misconduct: 3,
};

const NUM_TO_REVOKE_KIND: Record<number, RevokeKindName> = {
  0: "None",
  1: "Correction",
  2: "Withdrawn",
  3: "Misconduct",
};

export function anchorDiscriminator(
  prefix: "global" | "account" | "event",
  name: string
): Buffer {
  return createHash("sha256")
    .update(`${prefix}:${name}`)
    .digest()
    .subarray(0, 8);
}

export function u64Le(value: bigint): Buffer {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(value, 0);
  return buf;
}

export function u32Le(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32LE(value, 0);
  return buf;
}

export function deriveConfigPda(
  programId: PublicKey = DEFAULT_REGISTRY_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], programId);
}

export function deriveIssuerPda(
  repoId: bigint,
  programId: PublicKey = DEFAULT_REGISTRY_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("issuer"), u64Le(repoId)],
    programId
  );
}

export function deriveContributionPda(
  repoId: bigint,
  prNumber: number,
  contributorCommitment: Buffer,
  programId: PublicKey = DEFAULT_REGISTRY_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("contribution"),
      u64Le(repoId),
      u32Le(prNumber),
      contributorCommitment,
    ],
    programId
  );
}

export function deriveAttestationNonce(
  repoId: bigint,
  prNumber: number,
  contributorCommitment: Buffer
): Buffer {
  return createHash("sha256")
    .update(Buffer.concat([u64Le(repoId), u32Le(prNumber), contributorCommitment]))
    .digest();
}

export function deriveSasAttestationPda(
  credential: PublicKey,
  schema: PublicKey,
  nonce: Buffer
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("attestation"), credential.toBuffer(), schema.toBuffer(), nonce],
    SAS_PROGRAM_ID
  );
}

export interface DecodedConfig {
  admin: PublicKey;
  relayer: PublicKey;
  sasCredential: PublicKey;
  sasSchema: PublicKey;
  paused: boolean;
  bump: number;
}

export function decodeConfigAccount(data: Buffer): DecodedConfig {
  const disc = anchorDiscriminator("account", "Config");
  if (!data.subarray(0, 8).equals(disc)) {
    throw new Error("Invalid Config discriminator");
  }
  return {
    admin: new PublicKey(data.subarray(8, 40)),
    relayer: new PublicKey(data.subarray(40, 72)),
    sasCredential: new PublicKey(data.subarray(72, 104)),
    sasSchema: new PublicKey(data.subarray(104, 136)),
    paused: data[136] === 1,
    bump: data[137],
  };
}

export interface DecodedIssuer {
  repoId: bigint;
  status: IssuerStatusName;
  authLogHash: Buffer;
  issuedCount: number;
  revokedCount: number;
  createdAt: bigint;
  bump: number;
}

export function decodeIssuerAccount(data: Buffer): DecodedIssuer {
  const disc = anchorDiscriminator("account", "Issuer");
  if (!data.subarray(0, 8).equals(disc)) {
    throw new Error("Invalid Issuer discriminator");
  }
  return {
    repoId: data.readBigUInt64LE(8),
    status: NUM_TO_ISSUER_STATUS[data[16]] ?? "Suspended",
    authLogHash: Buffer.from(data.subarray(17, 49)),
    issuedCount: data.readUInt32LE(49),
    revokedCount: data.readUInt32LE(53),
    createdAt: data.readBigInt64LE(57),
    bump: data[65],
  };
}

export interface DecodedContribution {
  repoId: bigint;
  prNumber: number;
  contributorCommitment: Buffer;
  endorserCommitment: Buffer;
  mergeSha: Buffer;
  kind: ContributionKindName;
  evidenceHash: Buffer;
  sasAttestation: PublicKey;
  status: ContributionStatusName;
  revokeKind: RevokeKindName;
  revokeNoteHash: Buffer;
  issuedAt: bigint;
  updatedAt: bigint;
  bump: number;
}

export function decodeContributionAccount(data: Buffer): DecodedContribution {
  const disc = anchorDiscriminator("account", "Contribution");
  if (!data.subarray(0, 8).equals(disc)) {
    throw new Error("Invalid Contribution discriminator");
  }
  return {
    repoId: data.readBigUInt64LE(8),
    prNumber: data.readUInt32LE(16),
    contributorCommitment: Buffer.from(data.subarray(20, 52)),
    endorserCommitment: Buffer.from(data.subarray(52, 84)),
    mergeSha: Buffer.from(data.subarray(84, 104)),
    kind: NUM_TO_KIND[data[104]] ?? "Other",
    evidenceHash: Buffer.from(data.subarray(105, 137)),
    sasAttestation: new PublicKey(data.subarray(137, 169)),
    status: NUM_TO_CONTRIB_STATUS[data[169]] ?? "Revoked",
    revokeKind: NUM_TO_REVOKE_KIND[data[170]] ?? "None",
    revokeNoteHash: Buffer.from(data.subarray(171, 203)),
    issuedAt: data.readBigInt64LE(203),
    updatedAt: data.readBigInt64LE(211),
    bump: data[219],
  };
}

export function buildRegisterIssuerIx(params: {
  programId?: PublicKey;
  admin: PublicKey;
  repoId: bigint;
  authLogHash: Buffer;
}): TransactionInstruction {
  const programId = params.programId ?? DEFAULT_REGISTRY_PROGRAM_ID;
  const [config] = deriveConfigPda(programId);
  const [issuer] = deriveIssuerPda(params.repoId, programId);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: issuer, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "register_issuer"),
      u64Le(params.repoId),
      params.authLogHash,
    ]),
  });
}

export function buildSetIssuerStatusIx(params: {
  programId?: PublicKey;
  admin: PublicKey;
  repoId: bigint;
  status: IssuerStatusName;
}): TransactionInstruction {
  const programId = params.programId ?? DEFAULT_REGISTRY_PROGRAM_ID;
  const [config] = deriveConfigPda(programId);
  const [issuer] = deriveIssuerPda(params.repoId, programId);
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: false },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: issuer, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "set_issuer_status"),
      u64Le(params.repoId),
      Buffer.from([ISSUER_STATUS_TO_NUM[params.status]]),
    ]),
  });
}

export function buildRegisterContributionIx(params: {
  programId?: PublicKey;
  relayer: PublicKey;
  sasCredential: PublicKey;
  sasSchema: PublicKey;
  repoId: bigint;
  prNumber: number;
  contributorCommitment: Buffer;
  endorserCommitment: Buffer;
  mergeSha: Buffer;
  kind: ContributionKindName;
  evidenceHash: Buffer;
}): {
  ix: TransactionInstruction;
  contributionPda: PublicKey;
  sasAttestationPda: PublicKey;
} {
  const programId = params.programId ?? DEFAULT_REGISTRY_PROGRAM_ID;
  const [config] = deriveConfigPda(programId);
  const [issuer] = deriveIssuerPda(params.repoId, programId);
  const [contributionPda] = deriveContributionPda(
    params.repoId,
    params.prNumber,
    params.contributorCommitment,
    programId
  );
  const nonce = deriveAttestationNonce(
    params.repoId,
    params.prNumber,
    params.contributorCommitment
  );
  const [sasAttestationPda] = deriveSasAttestationPda(
    params.sasCredential,
    params.sasSchema,
    nonce
  );

  const ix = new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.relayer, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: issuer, isSigner: false, isWritable: true },
      { pubkey: contributionPda, isSigner: false, isWritable: true },
      { pubkey: params.sasCredential, isSigner: false, isWritable: false },
      { pubkey: params.sasSchema, isSigner: false, isWritable: false },
      { pubkey: sasAttestationPda, isSigner: false, isWritable: true },
      { pubkey: SAS_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "register_contribution"),
      u64Le(params.repoId),
      u32Le(params.prNumber),
      params.contributorCommitment,
      params.endorserCommitment,
      params.mergeSha,
      Buffer.from([KIND_TO_NUM[params.kind]]),
      params.evidenceHash,
    ]),
  });

  return { ix, contributionPda, sasAttestationPda };
}

export function buildRevokeContributionIx(params: {
  programId?: PublicKey;
  relayer: PublicKey;
  sasCredential: PublicKey;
  repoId: bigint;
  prNumber: number;
  contributorCommitment: Buffer;
  sasAttestation: PublicKey;
  revokeKind: Exclude<RevokeKindName, "None">;
  noteHash: Buffer;
}): TransactionInstruction {
  const programId = params.programId ?? DEFAULT_REGISTRY_PROGRAM_ID;
  const [config] = deriveConfigPda(programId);
  const [issuer] = deriveIssuerPda(params.repoId, programId);
  const [contribution] = deriveContributionPda(
    params.repoId,
    params.prNumber,
    params.contributorCommitment,
    programId
  );
  return new TransactionInstruction({
    programId,
    keys: [
      { pubkey: params.relayer, isSigner: true, isWritable: true },
      { pubkey: config, isSigner: false, isWritable: false },
      { pubkey: issuer, isSigner: false, isWritable: true },
      { pubkey: contribution, isSigner: false, isWritable: true },
      { pubkey: params.sasCredential, isSigner: false, isWritable: false },
      { pubkey: params.sasAttestation, isSigner: false, isWritable: true },
      { pubkey: SAS_EVENT_AUTHORITY, isSigner: false, isWritable: false },
      { pubkey: SAS_PROGRAM_ID, isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "revoke_contribution"),
      Buffer.from([REVOKE_KIND_TO_NUM[params.revokeKind]]),
      params.noteHash,
    ]),
  });
}

export interface RegisterContributionChainParams {
  repoId: bigint;
  prNumber: number;
  contributorCommitment: Buffer;
  endorserCommitment: Buffer;
  mergeSha: Buffer;
  kind: ContributionKindName;
  evidenceHash: Buffer;
}

export interface RevokeContributionChainParams {
  repoId: bigint;
  prNumber: number;
  contributorCommitment: Buffer;
  sasAttestation: PublicKey;
  revokeKind: Exclude<RevokeKindName, "None">;
  noteHash: Buffer;
}

export interface RegistryChainClient {
  registerIssuer(repoId: bigint, authLogHash: Buffer): Promise<string>;
  setIssuerStatus(repoId: bigint, status: IssuerStatusName): Promise<string>;
  registerContribution(params: RegisterContributionChainParams): Promise<{
    txSignature: string;
    contributionPda: string;
    sasAttestationPda: string;
  }>;
  revokeContribution(params: RevokeContributionChainParams): Promise<string>;
  fetchConfig(): Promise<DecodedConfig | null>;
  fetchIssuer(repoId: bigint): Promise<DecodedIssuer | null>;
  fetchContribution(contributionPda: PublicKey): Promise<DecodedContribution | null>;
}

export class SolanaRegistryClient implements RegistryChainClient {
  private readonly connection: Connection;
  private readonly signer: Signer;
  private readonly programId: PublicKey;

  constructor(
    connection: Connection,
    signer: Signer,
    programId: PublicKey = DEFAULT_REGISTRY_PROGRAM_ID
  ) {
    this.connection = connection;
    this.signer = signer;
    this.programId = programId;
  }

  private async sendIx(ix: TransactionInstruction): Promise<string> {
    const { blockhash, lastValidBlockHeight } =
      await this.connection.getLatestBlockhash("confirmed");
    const tx = new Transaction({
      feePayer: this.signer.publicKey,
      blockhash,
      lastValidBlockHeight,
    }).add(ix);
    const signed = await this.signer.signTransaction(tx);
    const sig = await this.connection.sendRawTransaction(signed.serialize());
    await this.connection.confirmTransaction(
      { signature: sig, blockhash, lastValidBlockHeight },
      "confirmed"
    );
    return sig;
  }

  async fetchConfig(): Promise<DecodedConfig | null> {
    const [configPda] = deriveConfigPda(this.programId);
    const info = await this.connection.getAccountInfo(configPda, "confirmed");
    if (!info) return null;
    return decodeConfigAccount(Buffer.from(info.data));
  }

  async fetchIssuer(repoId: bigint): Promise<DecodedIssuer | null> {
    const [issuerPda] = deriveIssuerPda(repoId, this.programId);
    const info = await this.connection.getAccountInfo(issuerPda, "confirmed");
    if (!info) return null;
    return decodeIssuerAccount(Buffer.from(info.data));
  }

  async fetchContribution(
    contributionPda: PublicKey
  ): Promise<DecodedContribution | null> {
    const info = await this.connection.getAccountInfo(contributionPda, "confirmed");
    if (!info) return null;
    return decodeContributionAccount(Buffer.from(info.data));
  }

  async registerIssuer(repoId: bigint, authLogHash: Buffer): Promise<string> {
    const ix = buildRegisterIssuerIx({
      programId: this.programId,
      admin: this.signer.publicKey,
      repoId,
      authLogHash,
    });
    return this.sendIx(ix);
  }

  async setIssuerStatus(
    repoId: bigint,
    status: IssuerStatusName
  ): Promise<string> {
    const ix = buildSetIssuerStatusIx({
      programId: this.programId,
      admin: this.signer.publicKey,
      repoId,
      status,
    });
    return this.sendIx(ix);
  }

  async registerContribution(params: RegisterContributionChainParams): Promise<{
    txSignature: string;
    contributionPda: string;
    sasAttestationPda: string;
  }> {
    const cfg = await this.fetchConfig();
    if (!cfg) {
      throw new Error("On-chain Config account is not initialized");
    }
    const { ix, contributionPda, sasAttestationPda } =
      buildRegisterContributionIx({
        programId: this.programId,
        relayer: this.signer.publicKey,
        sasCredential: cfg.sasCredential,
        sasSchema: cfg.sasSchema,
        ...params,
      });
    const txSignature = await this.sendIx(ix);
    return {
      txSignature,
      contributionPda: contributionPda.toBase58(),
      sasAttestationPda: sasAttestationPda.toBase58(),
    };
  }

  async revokeContribution(
    params: RevokeContributionChainParams
  ): Promise<string> {
    const cfg = await this.fetchConfig();
    if (!cfg) {
      throw new Error("On-chain Config account is not initialized");
    }
    const ix = buildRevokeContributionIx({
      programId: this.programId,
      relayer: this.signer.publicKey,
      sasCredential: cfg.sasCredential,
      ...params,
    });
    return this.sendIx(ix);
  }
}
