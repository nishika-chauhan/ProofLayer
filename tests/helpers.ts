import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import { createHash } from "node:crypto";

export const REGISTRY_PROGRAM_ID = new PublicKey(
  "7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew"
);
export const SAS_PROGRAM_ID = new PublicKey(
  "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG"
);
export const SAS_EVENT_AUTHORITY = new PublicKey(
  "DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g"
);

export const PROOFLAYER_SCHEMA_LAYOUT = [3, 2, 13, 13, 0];
export const PROOFLAYER_SCHEMA_FIELDS = [
  "repo_id",
  "pr_number",
  "contributor_commitment",
  "evidence_hash",
  "kind",
];

export enum IssuerStatus {
  Active = 0,
  Suspended = 1,
}

export enum ContributionKind {
  Code = 0,
  Docs = 1,
  Test = 2,
  Security = 3,
  Design = 4,
  Other = 5,
}

export enum ContributionStatus {
  Active = 0,
  Revoked = 1,
}

export enum RevokeKind {
  None = 0,
  Correction = 1,
  Withdrawn = 2,
  Misconduct = 3,
}

export function anchorDiscriminator(
  prefix: "global" | "account" | "event",
  name: string
): Buffer {
  return createHash("sha256")
    .update(`${prefix}:${name}`)
    .digest()
    .subarray(0, 8);
}

export function sha256(input: Buffer | string): Buffer {
  return createHash("sha256").update(input).digest();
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
  programId: PublicKey = REGISTRY_PROGRAM_ID
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync([Buffer.from("config")], programId);
}

export function deriveIssuerPda(
  repoId: bigint,
  programId: PublicKey = REGISTRY_PROGRAM_ID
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
  programId: PublicKey = REGISTRY_PROGRAM_ID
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
  return sha256(
    Buffer.concat([u64Le(repoId), u32Le(prNumber), contributorCommitment])
  );
}

export function deriveSasCredentialPda(
  authority: PublicKey,
  name: string
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("credential"), authority.toBuffer(), Buffer.from(name)],
    SAS_PROGRAM_ID
  );
}

export function deriveSasSchemaPda(
  credential: PublicKey,
  name: string
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("schema"),
      credential.toBuffer(),
      Buffer.from(name),
      Buffer.from([1]),
    ],
    SAS_PROGRAM_ID
  );
}

export function deriveSasAttestationPda(
  credential: PublicKey,
  schema: PublicKey,
  nonce: Buffer
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [
      Buffer.from("attestation"),
      credential.toBuffer(),
      schema.toBuffer(),
      nonce,
    ],
    SAS_PROGRAM_ID
  );
}

function encodeU32String(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  return Buffer.concat([u32Le(bytes.length), bytes]);
}

export function buildSasCreateCredentialIx(params: {
  payer: PublicKey;
  authority: PublicKey;
  credential: PublicKey;
  name: string;
  signers: PublicKey[];
}): TransactionInstruction {
  const data = Buffer.concat([
    Buffer.from([0]),
    encodeU32String(params.name),
    u32Le(params.signers.length),
    ...params.signers.map((s) => s.toBuffer()),
  ]);
  return new TransactionInstruction({
    programId: SAS_PROGRAM_ID,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.credential, isSigner: false, isWritable: true },
      { pubkey: params.authority, isSigner: true, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function buildSasCreateSchemaIx(params: {
  payer: PublicKey;
  authority: PublicKey;
  credential: PublicKey;
  schema: PublicKey;
  name: string;
  description: string;
  layout: number[];
  fieldNames: string[];
}): TransactionInstruction {
  const data = Buffer.concat([
    Buffer.from([1]),
    encodeU32String(params.name),
    encodeU32String(params.description),
    u32Le(params.layout.length),
    Buffer.from(params.layout),
    u32Le(params.fieldNames.length),
    ...params.fieldNames.map(encodeU32String),
  ]);
  return new TransactionInstruction({
    programId: SAS_PROGRAM_ID,
    keys: [
      { pubkey: params.payer, isSigner: true, isWritable: true },
      { pubkey: params.authority, isSigner: true, isWritable: false },
      { pubkey: params.credential, isSigner: false, isWritable: false },
      { pubkey: params.schema, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data,
  });
}

export function buildInitializeIx(params: {
  admin: PublicKey;
  config: PublicKey;
  relayer: PublicKey;
  sasCredential: PublicKey;
  sasSchema: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: true },
      { pubkey: params.config, isSigner: false, isWritable: true },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "initialize"),
      params.relayer.toBuffer(),
      params.sasCredential.toBuffer(),
      params.sasSchema.toBuffer(),
    ]),
  });
}

export function buildSetPausedIx(params: {
  admin: PublicKey;
  config: PublicKey;
  paused: boolean;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: false },
      { pubkey: params.config, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "set_paused"),
      Buffer.from([params.paused ? 1 : 0]),
    ]),
  });
}

export function buildSetRelayerIx(params: {
  admin: PublicKey;
  config: PublicKey;
  newRelayer: PublicKey;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: false },
      { pubkey: params.config, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "set_relayer"),
      params.newRelayer.toBuffer(),
    ]),
  });
}

export function buildRegisterIssuerIx(params: {
  admin: PublicKey;
  config: PublicKey;
  issuer: PublicKey;
  repoId: bigint;
  authLogHash: Buffer;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: true },
      { pubkey: params.config, isSigner: false, isWritable: false },
      { pubkey: params.issuer, isSigner: false, isWritable: true },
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
  admin: PublicKey;
  config: PublicKey;
  issuer: PublicKey;
  repoId: bigint;
  status: IssuerStatus;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.admin, isSigner: true, isWritable: false },
      { pubkey: params.config, isSigner: false, isWritable: false },
      { pubkey: params.issuer, isSigner: false, isWritable: true },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "set_issuer_status"),
      u64Le(params.repoId),
      Buffer.from([params.status]),
    ]),
  });
}

export function buildRegisterContributionIx(params: {
  relayer: PublicKey;
  config: PublicKey;
  issuer: PublicKey;
  contribution: PublicKey;
  sasCredential: PublicKey;
  sasSchema: PublicKey;
  sasAttestation: PublicKey;
  sasProgram?: PublicKey;
  repoId: bigint;
  prNumber: number;
  contributorCommitment: Buffer;
  endorserCommitment: Buffer;
  mergeSha: Buffer;
  kind: ContributionKind;
  evidenceHash: Buffer;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.relayer, isSigner: true, isWritable: true },
      { pubkey: params.config, isSigner: false, isWritable: false },
      { pubkey: params.issuer, isSigner: false, isWritable: true },
      { pubkey: params.contribution, isSigner: false, isWritable: true },
      { pubkey: params.sasCredential, isSigner: false, isWritable: false },
      { pubkey: params.sasSchema, isSigner: false, isWritable: false },
      { pubkey: params.sasAttestation, isSigner: false, isWritable: true },
      {
        pubkey: params.sasProgram ?? SAS_PROGRAM_ID,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "register_contribution"),
      u64Le(params.repoId),
      u32Le(params.prNumber),
      params.contributorCommitment,
      params.endorserCommitment,
      params.mergeSha,
      Buffer.from([params.kind]),
      params.evidenceHash,
    ]),
  });
}

export function buildRevokeContributionIx(params: {
  relayer: PublicKey;
  config: PublicKey;
  issuer: PublicKey;
  contribution: PublicKey;
  sasCredential: PublicKey;
  sasAttestation: PublicKey;
  sasEventAuthority?: PublicKey;
  sasProgram?: PublicKey;
  revokeKind: RevokeKind;
  noteHash: Buffer;
}): TransactionInstruction {
  return new TransactionInstruction({
    programId: REGISTRY_PROGRAM_ID,
    keys: [
      { pubkey: params.relayer, isSigner: true, isWritable: true },
      { pubkey: params.config, isSigner: false, isWritable: false },
      { pubkey: params.issuer, isSigner: false, isWritable: true },
      { pubkey: params.contribution, isSigner: false, isWritable: true },
      { pubkey: params.sasCredential, isSigner: false, isWritable: false },
      { pubkey: params.sasAttestation, isSigner: false, isWritable: true },
      {
        pubkey: params.sasEventAuthority ?? SAS_EVENT_AUTHORITY,
        isSigner: false,
        isWritable: false,
      },
      {
        pubkey: params.sasProgram ?? SAS_PROGRAM_ID,
        isSigner: false,
        isWritable: false,
      },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
    data: Buffer.concat([
      anchorDiscriminator("global", "revoke_contribution"),
      Buffer.from([params.revokeKind]),
      params.noteHash,
    ]),
  });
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
  status: IssuerStatus;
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
    status: data[16] as IssuerStatus,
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
  kind: ContributionKind;
  evidenceHash: Buffer;
  sasAttestation: PublicKey;
  status: ContributionStatus;
  revokeKind: RevokeKind;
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
    kind: data[104] as ContributionKind,
    evidenceHash: Buffer.from(data.subarray(105, 137)),
    sasAttestation: new PublicKey(data.subarray(137, 169)),
    status: data[169] as ContributionStatus,
    revokeKind: data[170] as RevokeKind,
    revokeNoteHash: Buffer.from(data.subarray(171, 203)),
    issuedAt: data.readBigInt64LE(203),
    updatedAt: data.readBigInt64LE(211),
    bump: data[219],
  };
}

export function hasAnchorEvent(logs: string[], eventName: string): boolean {
  const expected = anchorDiscriminator("event", eventName);
  for (const line of logs) {
    const prefix = "Program data: ";
    if (!line.startsWith(prefix)) continue;
    const raw = Buffer.from(line.slice(prefix.length).trim(), "base64");
    if (raw.length >= 8 && raw.subarray(0, 8).equals(expected)) {
      return true;
    }
  }
  return false;
}
