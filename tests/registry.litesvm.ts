import {
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { LiteSVM, FailedTransactionMetadata } from "litesvm";
import { expect } from "chai";
import path from "node:path";
import {
  ContributionKind,
  ContributionStatus,
  IssuerStatus,
  REGISTRY_PROGRAM_ID,
  RevokeKind,
  SAS_EVENT_AUTHORITY,
  SAS_PROGRAM_ID,
  buildInitializeIx,
  buildRegisterContributionIx,
  buildRegisterIssuerIx,
  buildRevokeContributionIx,
  buildSasCreateCredentialIx,
  buildSasCreateSchemaIx,
  buildSetIssuerStatusIx,
  buildSetPausedIx,
  buildSetRelayerIx,
  decodeConfigAccount,
  decodeContributionAccount,
  decodeIssuerAccount,
  deriveAttestationNonce,
  deriveContributionPda,
  deriveIssuerPda,
  deriveConfigPda,
  deriveSasAttestationPda,
  deriveSasCredentialPda,
  deriveSasSchemaPda,
  hasAnchorEvent,
  sha256,
  PROOFLAYER_SCHEMA_LAYOUT,
  PROOFLAYER_SCHEMA_FIELDS,
} from "./helpers";

function sendSvm(
  svm: LiteSVM,
  ixs: TransactionInstruction[],
  payer: Keypair,
  signers: Keypair[]
): string[] {
  svm.expireBlockhash();
  const tx = new Transaction();
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = payer.publicKey;
  tx.add(...ixs);
  tx.sign(payer, ...signers.filter((s) => !s.publicKey.equals(payer.publicKey)));
  const res = svm.sendTransaction(tx);
  if (res instanceof FailedTransactionMetadata) {
    throw new Error(`LiteSVM tx failed: ${res.err().toString()}\n${res.meta().logs().join("\n")}`);
  }
  return res.logs();
}

function expectSvmFail(
  svm: LiteSVM,
  ixs: TransactionInstruction[],
  payer: Keypair,
  signers: Keypair[],
  expectedSubstring?: string
): void {
  svm.expireBlockhash();
  const tx = new Transaction();
  tx.recentBlockhash = svm.latestBlockhash();
  tx.feePayer = payer.publicKey;
  tx.add(...ixs);
  tx.sign(payer, ...signers.filter((s) => !s.publicKey.equals(payer.publicKey)));
  const res = svm.sendTransaction(tx);
  expect(res instanceof FailedTransactionMetadata, "Expected transaction to fail").to.be.true;
  if (expectedSubstring && res instanceof FailedTransactionMetadata) {
    const combined = `${res.err().toString()}\n${res.meta().logs().join("\n")}`;
    expect(combined).to.include(expectedSubstring);
  }
}

describe("ProofLayer Registry (LiteSVM)", () => {
  const rootDir = path.resolve(__dirname, "..");
  const registrySo = path.join(rootDir, "target", "deploy", "registry.so");
  const sasSo = path.join(rootDir, "tests", "fixtures", "sas.so");

  let svm: LiteSVM;
  let admin: Keypair;
  let relayer: Keypair;
  let newRelayer: Keypair;
  let attacker: Keypair;
  let sasAuthority: Keypair;

  let configPda: PublicKey;
  let sasCredential: PublicKey;
  let sasSchema: PublicKey;

  const repoId = 1001n;
  const secondRepoId = 2002n;
  const authLogHash = sha256("github-app-install-log-1001");
  const contributorA = sha256("111111|salt-a");
  const contributorB = sha256("222222|salt-b");
  const endorser = sha256("999999|salt-maintainer");
  const mergeSha = sha256("merge-commit-1").subarray(0, 20);
  const evidenceHash = sha256("evidence-json-1");
  const revokeNoteHash = sha256("revoke-note-correction");

  beforeEach(() => {
    svm = new LiteSVM();
    svm.addProgramFromFile(REGISTRY_PROGRAM_ID, registrySo);
    svm.addProgramFromFile(SAS_PROGRAM_ID, sasSo);

    admin = Keypair.generate();
    relayer = Keypair.generate();
    newRelayer = Keypair.generate();
    attacker = Keypair.generate();
    sasAuthority = Keypair.generate();

    for (const kp of [admin, relayer, newRelayer, attacker, sasAuthority]) {
      svm.airdrop(kp.publicKey, BigInt(10 * LAMPORTS_PER_SOL));
    }

    [configPda] = deriveConfigPda();
    [sasCredential] = deriveSasCredentialPda(sasAuthority.publicKey, "prooflayer-cred");
    [sasSchema] = deriveSasSchemaPda(sasCredential, "prooflayer_contribution");

    // Set up SAS Credential (authorizing Config PDA!) and SAS Schema
    sendSvm(
      svm,
      [
        buildSasCreateCredentialIx({
          payer: sasAuthority.publicKey,
          authority: sasAuthority.publicKey,
          credential: sasCredential,
          name: "prooflayer-cred",
          signers: [configPda],
        }),
        buildSasCreateSchemaIx({
          payer: sasAuthority.publicKey,
          authority: sasAuthority.publicKey,
          credential: sasCredential,
          schema: sasSchema,
          name: "prooflayer_contribution",
          description: "ProofLayer contribution endorsement",
          layout: PROOFLAYER_SCHEMA_LAYOUT,
          fieldNames: PROOFLAYER_SCHEMA_FIELDS,
        }),
      ],
      sasAuthority,
      [sasAuthority]
    );
  });

  function initAndRegisterIssuer(repo: bigint = repoId): PublicKey {
    const initLogs = sendSvm(
      svm,
      [
        buildInitializeIx({
          admin: admin.publicKey,
          config: configPda,
          relayer: relayer.publicKey,
          sasCredential,
          sasSchema,
        }),
      ],
      admin,
      [admin]
    );
    expect(hasAnchorEvent(initLogs, "ConfigInitialized")).to.be.true;

    const [issuerPda] = deriveIssuerPda(repo);
    const issuerLogs = sendSvm(
      svm,
      [
        buildRegisterIssuerIx({
          admin: admin.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId: repo,
          authLogHash,
        }),
      ],
      admin,
      [admin]
    );
    expect(hasAnchorEvent(issuerLogs, "IssuerRegistered")).to.be.true;
    return issuerPda;
  }

  it("initializes Config, validates zero pubkeys, and rejects re-initialization", () => {
    expectSvmFail(
      svm,
      [
        buildInitializeIx({
          admin: admin.publicKey,
          config: configPda,
          relayer: PublicKey.default,
          sasCredential,
          sasSchema,
        }),
      ],
      admin,
      [admin],
      "InvalidPubkey"
    );

    const logs = sendSvm(
      svm,
      [
        buildInitializeIx({
          admin: admin.publicKey,
          config: configPda,
          relayer: relayer.publicKey,
          sasCredential,
          sasSchema,
        }),
      ],
      admin,
      [admin]
    );
    expect(hasAnchorEvent(logs, "ConfigInitialized")).to.be.true;

    const cfg = decodeConfigAccount(Buffer.from(svm.getAccount(configPda)!.data));
    expect(cfg.admin.equals(admin.publicKey)).to.be.true;
    expect(cfg.relayer.equals(relayer.publicKey)).to.be.true;
    expect(cfg.sasCredential.equals(sasCredential)).to.be.true;
    expect(cfg.sasSchema.equals(sasSchema)).to.be.true;
    expect(cfg.paused).to.be.false;

    // Unauthorized/duplicate re-initialize fails
    expectSvmFail(
      svm,
      [
        buildInitializeIx({
          admin: attacker.publicKey,
          config: configPda,
          relayer: attacker.publicKey,
          sasCredential,
          sasSchema,
        }),
      ],
      attacker,
      [attacker]
    );
  });

  it("enforces unauthorized signer on every instruction", () => {
    const issuerPda = initAndRegisterIssuer(repoId);
    const prNumber = 55;
    const nonce = deriveAttestationNonce(repoId, prNumber, contributorA);
    const [sasAttestation] = deriveSasAttestationPda(sasCredential, sasSchema, nonce);
    const [contributionPda] = deriveContributionPda(repoId, prNumber, contributorA);
    const [otherIssuerPda] = deriveIssuerPda(secondRepoId);

    // 1. set_paused unauthorized
    expectSvmFail(
      svm,
      [buildSetPausedIx({ admin: attacker.publicKey, config: configPda, paused: true })],
      attacker,
      [attacker],
      "UnauthorizedAdmin"
    );

    // 2. set_relayer unauthorized
    expectSvmFail(
      svm,
      [
        buildSetRelayerIx({
          admin: attacker.publicKey,
          config: configPda,
          newRelayer: attacker.publicKey,
        }),
      ],
      attacker,
      [attacker],
      "UnauthorizedAdmin"
    );

    // 3. register_issuer unauthorized
    expectSvmFail(
      svm,
      [
        buildRegisterIssuerIx({
          admin: attacker.publicKey,
          config: configPda,
          issuer: otherIssuerPda,
          repoId: secondRepoId,
          authLogHash,
        }),
      ],
      attacker,
      [attacker],
      "UnauthorizedAdmin"
    );

    // 4. set_issuer_status unauthorized
    expectSvmFail(
      svm,
      [
        buildSetIssuerStatusIx({
          admin: attacker.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId,
          status: IssuerStatus.Suspended,
        }),
      ],
      attacker,
      [attacker],
      "UnauthorizedAdmin"
    );

    // 5. register_contribution unauthorized (admin cannot sign as relayer, nor attacker)
    for (const badSigner of [attacker, admin]) {
      expectSvmFail(
        svm,
        [
          buildRegisterContributionIx({
            relayer: badSigner.publicKey,
            config: configPda,
            issuer: issuerPda,
            contribution: contributionPda,
            sasCredential,
            sasSchema,
            sasAttestation,
            repoId,
            prNumber,
            contributorCommitment: contributorA,
            endorserCommitment: endorser,
            mergeSha,
            kind: ContributionKind.Code,
            evidenceHash,
          }),
        ],
        badSigner,
        [badSigner],
        "UnauthorizedRelayer"
      );
    }

    // Legitimate registration so we can test unauthorized revoke_contribution
    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // 6. revoke_contribution unauthorized
    for (const badSigner of [attacker, admin]) {
      expectSvmFail(
        svm,
        [
          buildRevokeContributionIx({
            relayer: badSigner.publicKey,
            config: configPda,
            issuer: issuerPda,
            contribution: contributionPda,
            sasCredential,
            sasAttestation,
            revokeKind: RevokeKind.Correction,
            noteHash: revokeNoteHash,
          }),
        ],
        badSigner,
        [badSigner],
        "UnauthorizedRelayer"
      );
    }
  });

  it("blocks duplicate issuance and allows same PR with a different contributor", () => {
    const issuerPda = initAndRegisterIssuer(repoId);
    const prNumber = 77;

    const nonceA = deriveAttestationNonce(repoId, prNumber, contributorA);
    const [sasAttA] = deriveSasAttestationPda(sasCredential, sasSchema, nonceA);
    const [contribA] = deriveContributionPda(repoId, prNumber, contributorA);

    const regLogsA = sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contribA,
          sasCredential,
          sasSchema,
          sasAttestation: sasAttA,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Security,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );
    expect(hasAnchorEvent(regLogsA, "ContributionRegistered")).to.be.true;

    // Duplicate issuance fails
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contribA,
          sasCredential,
          sasSchema,
          sasAttestation: sasAttA,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Security,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // Same PR with a different contributor succeeds
    const nonceB = deriveAttestationNonce(repoId, prNumber, contributorB);
    const [sasAttB] = deriveSasAttestationPda(sasCredential, sasSchema, nonceB);
    const [contribB] = deriveContributionPda(repoId, prNumber, contributorB);

    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contribB,
          sasCredential,
          sasSchema,
          sasAttestation: sasAttB,
          repoId,
          prNumber,
          contributorCommitment: contributorB,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Docs,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    const issuer = decodeIssuerAccount(Buffer.from(svm.getAccount(issuerPda)!.data));
    expect(issuer.issuedCount).to.equal(2);
    expect(issuer.revokedCount).to.equal(0);
  });

  it("revokes cleanly, keeps Contribution as Revoked, and rejects double-revoke or non-existent revoke", () => {
    const issuerPda = initAndRegisterIssuer(repoId);
    const prNumber = 88;
    const nonce = deriveAttestationNonce(repoId, prNumber, contributorA);
    const [sasAttestation] = deriveSasAttestationPda(sasCredential, sasSchema, nonce);
    const [contributionPda] = deriveContributionPda(repoId, prNumber, contributorA);

    // Revoking non-existent record fails
    expectSvmFail(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasAttestation,
          revokeKind: RevokeKind.Withdrawn,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer]
    );

    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Test,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // RevokeKind::None is rejected
    expectSvmFail(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasAttestation,
          revokeKind: RevokeKind.None,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidRevokeKind"
    );

    const revLogs = sendSvm(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasAttestation,
          revokeKind: RevokeKind.Misconduct,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer]
    );
    expect(hasAnchorEvent(revLogs, "ContributionRevoked")).to.be.true;

    // Registry Contribution account MUST NOT be closed; status is Revoked
    const contribAcct = svm.getAccount(contributionPda);
    expect(contribAcct, "Contribution account must remain on-chain after revoke").to.not.be.null;
    expect(new PublicKey(contribAcct!.owner).equals(REGISTRY_PROGRAM_ID)).to.be.true;

    const decoded = decodeContributionAccount(Buffer.from(contribAcct!.data));
    expect(decoded.status).to.equal(ContributionStatus.Revoked);
    expect(decoded.revokeKind).to.equal(RevokeKind.Misconduct);
    expect(decoded.revokeNoteHash).to.deep.equal(revokeNoteHash);

    // SAS Attestation account IS closed
    const sasAcct = svm.getAccount(sasAttestation);
    expect(sasAcct === null || sasAcct.lamports === 0).to.be.true;

    const issuer = decodeIssuerAccount(Buffer.from(svm.getAccount(issuerPda)!.data));
    expect(issuer.issuedCount).to.equal(1);
    expect(issuer.revokedCount).to.equal(1);

    // Revoke twice fails
    expectSvmFail(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasAttestation,
          revokeKind: RevokeKind.Correction,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer],
      "ContributionAlreadyRevoked"
    );
  });

  it("blocks register when issuer is suspended, and allows again when re-activated", () => {
    const issuerPda = initAndRegisterIssuer(repoId);
    const statusLogs = sendSvm(
      svm,
      [
        buildSetIssuerStatusIx({
          admin: admin.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId,
          status: IssuerStatus.Suspended,
        }),
      ],
      admin,
      [admin]
    );
    expect(hasAnchorEvent(statusLogs, "IssuerStatusUpdated")).to.be.true;

    const prNumber = 99;
    const nonce = deriveAttestationNonce(repoId, prNumber, contributorA);
    const [sasAttestation] = deriveSasAttestationPda(sasCredential, sasSchema, nonce);
    const [contributionPda] = deriveContributionPda(repoId, prNumber, contributorA);

    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Design,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "IssuerSuspended"
    );

    sendSvm(
      svm,
      [
        buildSetIssuerStatusIx({
          admin: admin.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId,
          status: IssuerStatus.Active,
        }),
      ],
      admin,
      [admin]
    );

    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Design,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );
  });

  it("paused config blocks register_contribution while revoke_contribution stays allowed", () => {
    const issuerPda = initAndRegisterIssuer(repoId);

    // Register contribution #1 while unpaused
    const pr1 = 10;
    const nonce1 = deriveAttestationNonce(repoId, pr1, contributorA);
    const [att1] = deriveSasAttestationPda(sasCredential, sasSchema, nonce1);
    const [contrib1] = deriveContributionPda(repoId, pr1, contributorA);
    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contrib1,
          sasCredential,
          sasSchema,
          sasAttestation: att1,
          repoId,
          prNumber: pr1,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // Pause registry
    const pauseLogs = sendSvm(
      svm,
      [buildSetPausedIx({ admin: admin.publicKey, config: configPda, paused: true })],
      admin,
      [admin]
    );
    expect(hasAnchorEvent(pauseLogs, "ConfigPausedUpdated")).to.be.true;

    // Register contribution #2 blocked by pause
    const pr2 = 11;
    const nonce2 = deriveAttestationNonce(repoId, pr2, contributorA);
    const [att2] = deriveSasAttestationPda(sasCredential, sasSchema, nonce2);
    const [contrib2] = deriveContributionPda(repoId, pr2, contributorA);
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contrib2,
          sasCredential,
          sasSchema,
          sasAttestation: att2,
          repoId,
          prNumber: pr2,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "ProgramPaused"
    );

    // Revoking contribution #1 MUST still succeed while paused!
    sendSvm(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contrib1,
          sasCredential,
          sasAttestation: att1,
          revokeKind: RevokeKind.Correction,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer]
    );
    const decoded1 = decodeContributionAccount(Buffer.from(svm.getAccount(contrib1)!.data));
    expect(decoded1.status).to.equal(ContributionStatus.Revoked);
  });

  it("rotates relayer via set_relayer and rejects zero pubkey", () => {
    const issuerPda = initAndRegisterIssuer(repoId);

    expectSvmFail(
      svm,
      [
        buildSetRelayerIx({
          admin: admin.publicKey,
          config: configPda,
          newRelayer: PublicKey.default,
        }),
      ],
      admin,
      [admin],
      "InvalidPubkey"
    );

    const rotLogs = sendSvm(
      svm,
      [
        buildSetRelayerIx({
          admin: admin.publicKey,
          config: configPda,
          newRelayer: newRelayer.publicKey,
        }),
      ],
      admin,
      [admin]
    );
    expect(hasAnchorEvent(rotLogs, "RelayerUpdated")).to.be.true;

    const prNumber = 200;
    const nonce = deriveAttestationNonce(repoId, prNumber, contributorA);
    const [att] = deriveSasAttestationPda(sasCredential, sasSchema, nonce);
    const [contrib] = deriveContributionPda(repoId, prNumber, contributorA);

    // Old relayer rejected
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contrib,
          sasCredential,
          sasSchema,
          sasAttestation: att,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Other,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "UnauthorizedRelayer"
    );

    // New relayer succeeds
    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: newRelayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contrib,
          sasCredential,
          sasSchema,
          sasAttestation: att,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Other,
          evidenceHash,
        }),
      ],
      newRelayer,
      [newRelayer]
    );
  });

  it("rejects wrong PDA seeds and wrong SAS accounts", () => {
    const issuerPda = initAndRegisterIssuer(repoId);
    const secondIssuerPda = (() => {
      const [p] = deriveIssuerPda(secondRepoId);
      sendSvm(
        svm,
        [
          buildRegisterIssuerIx({
            admin: admin.publicKey,
            config: configPda,
            issuer: p,
            repoId: secondRepoId,
            authLogHash,
          }),
        ],
        admin,
        [admin]
      );
      return p;
    })();

    const prNumber = 300;
    const nonce = deriveAttestationNonce(repoId, prNumber, contributorA);
    const [sasAttestation] = deriveSasAttestationPda(sasCredential, sasSchema, nonce);
    const [contributionPda] = deriveContributionPda(repoId, prNumber, contributorA);

    // Wrong issuer PDA (issuer for secondRepoId passed with repoId)
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: secondIssuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // Wrong contribution PDA (derived with different prNumber)
    const [wrongContribPda] = deriveContributionPda(repoId, prNumber + 1, contributorA);
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: wrongContribPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // Wrong config PDA
    const [wrongConfigPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("wrong-config")],
      REGISTRY_PROGRAM_ID
    );
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: wrongConfigPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // Wrong SAS attestation PDA
    const [wrongAttPda] = deriveSasAttestationPda(
      sasCredential,
      sasSchema,
      deriveAttestationNonce(repoId, prNumber, contributorB)
    );
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation: wrongAttPda,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasAttestation"
    );

    // Create a second real SAS Credential + Schema to test wrong SAS credential/schema accounts
    const [otherCred] = deriveSasCredentialPda(sasAuthority.publicKey, "other-cred");
    const [otherSchema] = deriveSasSchemaPda(sasCredential, "other_schema");
    sendSvm(
      svm,
      [
        buildSasCreateCredentialIx({
          payer: sasAuthority.publicKey,
          authority: sasAuthority.publicKey,
          credential: otherCred,
          name: "other-cred",
          signers: [configPda],
        }),
        buildSasCreateSchemaIx({
          payer: sasAuthority.publicKey,
          authority: sasAuthority.publicKey,
          credential: sasCredential,
          schema: otherSchema,
          name: "other_schema",
          description: "Other schema",
          layout: PROOFLAYER_SCHEMA_LAYOUT,
          fieldNames: PROOFLAYER_SCHEMA_FIELDS,
        }),
      ],
      sasAuthority,
      [sasAuthority]
    );

    // Wrong SAS credential
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential: otherCred,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasCredential"
    );

    // Wrong SAS schema
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema: otherSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasSchema"
    );

    // Wrong SAS program ID
    expectSvmFail(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          sasProgram: attacker.publicKey,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasProgram"
    );

    // Register valid contribution, then test wrong SAS accounts on revoke
    sendSvm(
      svm,
      [
        buildRegisterContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasSchema,
          sasAttestation,
          repoId,
          prNumber,
          contributorCommitment: contributorA,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer,
      [relayer]
    );

    // Wrong SAS event authority on revoke
    expectSvmFail(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasAttestation,
          sasEventAuthority: attacker.publicKey,
          revokeKind: RevokeKind.Correction,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasEventAuthority"
    );

    // Wrong SAS credential on revoke
    expectSvmFail(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential: otherCred,
          sasAttestation,
          sasEventAuthority: SAS_EVENT_AUTHORITY,
          revokeKind: RevokeKind.Correction,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasCredential"
    );

    // Wrong SAS attestation on revoke
    expectSvmFail(
      svm,
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contributionPda,
          sasCredential,
          sasAttestation: wrongAttPda,
          revokeKind: RevokeKind.Correction,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer,
      [relayer],
      "InvalidSasAttestation"
    );
  });
});
