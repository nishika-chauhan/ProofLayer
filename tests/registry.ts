import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { expect } from "chai";
import {
  ContributionKind,
  ContributionStatus,
  IssuerStatus,
  PROOFLAYER_SCHEMA_FIELDS,
  PROOFLAYER_SCHEMA_LAYOUT,
  REGISTRY_PROGRAM_ID,
  RevokeKind,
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
  deriveConfigPda,
  deriveContributionPda,
  deriveIssuerPda,
  deriveSasAttestationPda,
  deriveSasCredentialPda,
  deriveSasSchemaPda,
  sha256,
} from "./helpers";

async function expectRpcFail(fn: () => Promise<unknown>): Promise<void> {
  let failed = false;
  try {
    await fn();
  } catch {
    failed = true;
  }
  expect(failed, "Expected local-validator transaction to fail").to.be.true;
}

describe("ProofLayer Registry (Local Validator + SAS)", () => {
  const rpcUrl = process.env.ANCHOR_PROVIDER_URL || "http://127.0.0.1:8899";
  const connection = new Connection(rpcUrl, "confirmed");

  const admin = Keypair.generate();
  const relayer = Keypair.generate();
  const rotatedRelayer = Keypair.generate();
  const attacker = Keypair.generate();
  const sasAuthority = Keypair.generate();

  const [configPda] = deriveConfigPda();
  const credName = `prooflayer-val-${Date.now()}`;
  const [sasCredential] = deriveSasCredentialPda(sasAuthority.publicKey, credName);
  const [sasSchema] = deriveSasSchemaPda(sasCredential, "prooflayer_contribution");

  const repoId = 4242n;
  const [issuerPda] = deriveIssuerPda(repoId);
  const authLogHash = sha256("auth-log-4242");
  const contributor1 = sha256("10001|salt-1");
  const contributor2 = sha256("10002|salt-2");
  const endorser = sha256("90001|salt-m");
  const mergeSha = sha256("merge-sha-4242").subarray(0, 20);
  const evidenceHash = sha256("evidence-4242");
  const revokeNoteHash = sha256("revoke-note-4242");

  async function sendIxs(
    ixs: TransactionInstruction[],
    payer: Keypair,
    signers: Keypair[] = []
  ): Promise<string> {
    const allSigners = [
      payer,
      ...signers.filter((s) => !s.publicKey.equals(payer.publicKey)),
    ];
    return sendAndConfirmTransaction(
      connection,
      new Transaction().add(...ixs),
      allSigners
    );
  }

  before(async () => {
    for (const kp of [admin, relayer, rotatedRelayer, attacker, sasAuthority]) {
      const sig = await connection.requestAirdrop(
        kp.publicKey,
        5 * LAMPORTS_PER_SOL
      );
      await connection.confirmTransaction(sig, "confirmed");
    }

    const sasInfo = await connection.getAccountInfo(SAS_PROGRAM_ID);
    expect(sasInfo?.executable, "SAS program must be loaded").to.be.true;
    const regInfo = await connection.getAccountInfo(REGISTRY_PROGRAM_ID);
    expect(regInfo?.executable, "Registry program must be loaded").to.be.true;

    await sendIxs(
      [
        buildSasCreateCredentialIx({
          payer: sasAuthority.publicKey,
          authority: sasAuthority.publicKey,
          credential: sasCredential,
          name: credName,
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
      sasAuthority
    );

    await sendIxs(
      [
        buildInitializeIx({
          admin: admin.publicKey,
          config: configPda,
          relayer: relayer.publicKey,
          sasCredential,
          sasSchema,
        }),
        buildRegisterIssuerIx({
          admin: admin.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId,
          authLogHash,
        }),
      ],
      admin
    );
  });

  it("registers a contribution + SAS attestation, blocks duplicates, and allows same PR with different contributor", async () => {
    const pr = 12;
    const nonce1 = deriveAttestationNonce(repoId, pr, contributor1);
    const [att1] = deriveSasAttestationPda(sasCredential, sasSchema, nonce1);
    const [contrib1] = deriveContributionPda(repoId, pr, contributor1);

    await sendIxs(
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
          prNumber: pr,
          contributorCommitment: contributor1,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Code,
          evidenceHash,
        }),
      ],
      relayer
    );

    const contribInfo = await connection.getAccountInfo(contrib1);
    expect(contribInfo).to.not.be.null;
    const decoded = decodeContributionAccount(contribInfo!.data);
    expect(decoded.status).to.equal(ContributionStatus.Active);
    expect(decoded.sasAttestation.equals(att1)).to.be.true;

    const sasInfo = await connection.getAccountInfo(att1);
    expect(sasInfo).to.not.be.null;
    expect(sasInfo!.owner.equals(SAS_PROGRAM_ID)).to.be.true;

    // Duplicate fails
    await expectRpcFail(() =>
      sendIxs(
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
            prNumber: pr,
            contributorCommitment: contributor1,
            endorserCommitment: endorser,
            mergeSha,
            kind: ContributionKind.Code,
            evidenceHash,
          }),
        ],
        relayer
      )
    );

    // Different contributor on same PR succeeds
    const nonce2 = deriveAttestationNonce(repoId, pr, contributor2);
    const [att2] = deriveSasAttestationPda(sasCredential, sasSchema, nonce2);
    const [contrib2] = deriveContributionPda(repoId, pr, contributor2);
    await sendIxs(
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
          prNumber: pr,
          contributorCommitment: contributor2,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Test,
          evidenceHash,
        }),
      ],
      relayer
    );

    const issuer = decodeIssuerAccount((await connection.getAccountInfo(issuerPda))!.data);
    expect(issuer.issuedCount).to.equal(2);
  });

  it("enforces unauthorized signers, suspended issuer, paused config, and revoke semantics on validator", async () => {
    const pr = 12;
    const nonce1 = deriveAttestationNonce(repoId, pr, contributor1);
    const [att1] = deriveSasAttestationPda(sasCredential, sasSchema, nonce1);
    const [contrib1] = deriveContributionPda(repoId, pr, contributor1);

    // Unauthorized set_paused & set_relayer
    await expectRpcFail(() =>
      sendIxs(
        [buildSetPausedIx({ admin: attacker.publicKey, config: configPda, paused: true })],
        attacker
      )
    );
    await expectRpcFail(() =>
      sendIxs(
        [
          buildSetRelayerIx({
            admin: attacker.publicKey,
            config: configPda,
            newRelayer: attacker.publicKey,
          }),
        ],
        attacker
      )
    );

    // Suspend issuer blocks register
    await sendIxs(
      [
        buildSetIssuerStatusIx({
          admin: admin.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId,
          status: IssuerStatus.Suspended,
        }),
      ],
      admin
    );
    const prBlocked = 999;
    const nonceBlocked = deriveAttestationNonce(repoId, prBlocked, contributor1);
    const [attBlocked] = deriveSasAttestationPda(sasCredential, sasSchema, nonceBlocked);
    const [contribBlocked] = deriveContributionPda(repoId, prBlocked, contributor1);
    await expectRpcFail(() =>
      sendIxs(
        [
          buildRegisterContributionIx({
            relayer: relayer.publicKey,
            config: configPda,
            issuer: issuerPda,
            contribution: contribBlocked,
            sasCredential,
            sasSchema,
            sasAttestation: attBlocked,
            repoId,
            prNumber: prBlocked,
            contributorCommitment: contributor1,
            endorserCommitment: endorser,
            mergeSha,
            kind: ContributionKind.Docs,
            evidenceHash,
          }),
        ],
        relayer
      )
    );

    // Re-activate issuer, then pause Config
    await sendIxs(
      [
        buildSetIssuerStatusIx({
          admin: admin.publicKey,
          config: configPda,
          issuer: issuerPda,
          repoId,
          status: IssuerStatus.Active,
        }),
        buildSetPausedIx({
          admin: admin.publicKey,
          config: configPda,
          paused: true,
        }),
      ],
      admin
    );

    // Paused blocks register_contribution
    await expectRpcFail(() =>
      sendIxs(
        [
          buildRegisterContributionIx({
            relayer: relayer.publicKey,
            config: configPda,
            issuer: issuerPda,
            contribution: contribBlocked,
            sasCredential,
            sasSchema,
            sasAttestation: attBlocked,
            repoId,
            prNumber: prBlocked,
            contributorCommitment: contributor1,
            endorserCommitment: endorser,
            mergeSha,
            kind: ContributionKind.Docs,
            evidenceHash,
          }),
        ],
        relayer
      )
    );

    // Paused STILL allows revoke_contribution
    await sendIxs(
      [
        buildRevokeContributionIx({
          relayer: relayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contrib1,
          sasCredential,
          sasAttestation: att1,
          revokeKind: RevokeKind.Withdrawn,
          noteHash: revokeNoteHash,
        }),
      ],
      relayer
    );

    // Contribution still exists and reads as Revoked; SAS attestation is closed
    const postRevoke = decodeContributionAccount(
      (await connection.getAccountInfo(contrib1))!.data
    );
    expect(postRevoke.status).to.equal(ContributionStatus.Revoked);
    expect(postRevoke.revokeKind).to.equal(RevokeKind.Withdrawn);
    expect(await connection.getAccountInfo(att1)).to.be.null;

    // Revoke twice fails
    await expectRpcFail(() =>
      sendIxs(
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
        relayer
      )
    );

    // Rotate relayer & unpause
    await sendIxs(
      [
        buildSetRelayerIx({
          admin: admin.publicKey,
          config: configPda,
          newRelayer: rotatedRelayer.publicKey,
        }),
        buildSetPausedIx({
          admin: admin.publicKey,
          config: configPda,
          paused: false,
        }),
      ],
      admin
    );
    const cfg = decodeConfigAccount((await connection.getAccountInfo(configPda))!.data);
    expect(cfg.relayer.equals(rotatedRelayer.publicKey)).to.be.true;

    // New relayer registers prBlocked
    await sendIxs(
      [
        buildRegisterContributionIx({
          relayer: rotatedRelayer.publicKey,
          config: configPda,
          issuer: issuerPda,
          contribution: contribBlocked,
          sasCredential,
          sasSchema,
          sasAttestation: attBlocked,
          repoId,
          prNumber: prBlocked,
          contributorCommitment: contributor1,
          endorserCommitment: endorser,
          mergeSha,
          kind: ContributionKind.Docs,
          evidenceHash,
        }),
      ],
      rotatedRelayer
    );
  });
});
