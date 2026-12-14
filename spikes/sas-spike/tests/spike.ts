import {
  Connection,
  Keypair,
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
  TransactionInstruction,
  sendAndConfirmTransaction,
} from "@solana/web3.js";
import { createHash } from "node:crypto";
import { expect } from "chai";

const SAS_PROGRAM_ID = new PublicKey(
  "22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG"
);
const SAS_EVENT_AUTHORITY = new PublicKey(
  "DzSpKpST2TSyrxokMXchFz3G2yn5WEGoxzpGEUDjCX4g"
);
const SAS_SPIKE_PROGRAM_ID = new PublicKey(
  "HSvCHNxVJxzmC2rFy8BYBbNYH1Wrig4Kp2kkxyY7fc6f"
);

function anchorDiscriminator(name: string): Buffer {
  return createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);
}

function encodeU32String(s: string): Buffer {
  const bytes = Buffer.from(s, "utf8");
  const buf = Buffer.alloc(4 + bytes.length);
  buf.writeUInt32LE(bytes.length, 0);
  bytes.copy(buf, 4);
  return buf;
}

function encodeCreateCredentialData(name: string, signers: PublicKey[]): Buffer {
  const nameBuf = encodeU32String(name);
  const countBuf = Buffer.alloc(4);
  countBuf.writeUInt32LE(signers.length, 0);
  return Buffer.concat([
    Buffer.from([0]), // CreateCredential discriminator = 0
    nameBuf,
    countBuf,
    ...signers.map((s) => s.toBuffer()),
  ]);
}

function encodeCreateSchemaData(
  name: string,
  description: string,
  layout: number[],
  fieldNames: string[]
): Buffer {
  const nameBuf = encodeU32String(name);
  const descBuf = encodeU32String(description);
  const layoutBuf = Buffer.alloc(4 + layout.length);
  layoutBuf.writeUInt32LE(layout.length, 0);
  Buffer.from(layout).copy(layoutBuf, 4);
  const fieldCountBuf = Buffer.alloc(4);
  fieldCountBuf.writeUInt32LE(fieldNames.length, 0);
  return Buffer.concat([
    Buffer.from([1]), // CreateSchema discriminator = 1
    nameBuf,
    descBuf,
    layoutBuf,
    fieldCountBuf,
    ...fieldNames.map(encodeU32String),
  ]);
}

function encodeAttestationPayload(
  repoId: bigint,
  prNumber: number,
  contributorCommitment: Buffer
): Buffer {
  // Matches SAS layout [3 (U64), 2 (U32), 13 (VecU8)]
  const buf = Buffer.alloc(8 + 4 + 4 + contributorCommitment.length);
  buf.writeBigUInt64LE(repoId, 0);
  buf.writeUInt32LE(prNumber, 8);
  buf.writeUInt32LE(contributorCommitment.length, 12);
  contributorCommitment.copy(buf, 16);
  return buf;
}

function computeNonceHash(
  repoId: bigint,
  prNumber: number,
  contributorCommitment: Buffer
): Buffer {
  const repoBuf = Buffer.alloc(8);
  repoBuf.writeBigUInt64LE(repoId, 0);
  const prBuf = Buffer.alloc(4);
  prBuf.writeUInt32LE(prNumber, 0);
  return createHash("sha256")
    .update(Buffer.concat([repoBuf, prBuf, contributorCommitment]))
    .digest();
}

describe("Phase 0 SAS Spikes", () => {
  const rpcUrl = process.env.ANCHOR_PROVIDER_URL || "http://127.0.0.1:8899";
  const connection = new Connection(rpcUrl, "confirmed");

  const payer = Keypair.generate();
  const admin = Keypair.generate();

  const [authorityPda] = PublicKey.findProgramAddressSync(
    [Buffer.from("authority")],
    SAS_SPIKE_PROGRAM_ID
  );

  const credentialName = `prooflayer-spike-${Date.now()}`;
  const [credentialPda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("credential"),
      admin.publicKey.toBuffer(),
      Buffer.from(credentialName),
    ],
    SAS_PROGRAM_ID
  );

  const schemaName = "prooflayer_pr_endorsement";
  const [schemaPda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("schema"),
      credentialPda.toBuffer(),
      Buffer.from(schemaName),
      Buffer.from([1]),
    ],
    SAS_PROGRAM_ID
  );

  const repoId = 42n;
  const prNumber = 101;
  const contributorCommitment = createHash("sha256")
    .update("123456|salt-secret")
    .digest();
  const nonceHash = computeNonceHash(repoId, prNumber, contributorCommitment);

  const [attestationPda] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("attestation"),
      credentialPda.toBuffer(),
      schemaPda.toBuffer(),
      nonceHash,
    ],
    SAS_PROGRAM_ID
  );

  before(async () => {
    const sig1 = await connection.requestAirdrop(
      payer.publicKey,
      5 * LAMPORTS_PER_SOL
    );
    await connection.confirmTransaction(sig1, "confirmed");
    const sig2 = await connection.requestAirdrop(
      admin.publicKey,
      2 * LAMPORTS_PER_SOL
    );
    await connection.confirmTransaction(sig2, "confirmed");

    // Verify SAS binary is loaded in local validator
    const sasInfo = await connection.getAccountInfo(SAS_PROGRAM_ID);
    expect(sasInfo, "SAS program must be loaded in local validator").to.not.be.null;
    expect(sasInfo!.executable).to.be.true;

    // 1. Initialize program-owned PDA (`authorityPda`)
    const initIx = new TransactionInstruction({
      programId: SAS_SPIKE_PROGRAM_ID,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: authorityPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: anchorDiscriminator("init_authority"),
    });
    await sendAndConfirmTransaction(connection, new Transaction().add(initIx), [
      payer,
    ]);

    const pdaInfo = await connection.getAccountInfo(authorityPda);
    expect(pdaInfo).to.not.be.null;
    expect(pdaInfo!.owner.equals(SAS_SPIKE_PROGRAM_ID)).to.be.true;

    // 2. Create SAS Credential with `authorityPda` as the ONLY authorized signer
    const createCredIx = new TransactionInstruction({
      programId: SAS_PROGRAM_ID,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: credentialPda, isSigner: false, isWritable: true },
        { pubkey: admin.publicKey, isSigner: true, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeCreateCredentialData(credentialName, [authorityPda]),
    });
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(createCredIx),
      [payer, admin]
    );

    // 3. Create SAS Schema
    const createSchemaIx = new TransactionInstruction({
      programId: SAS_PROGRAM_ID,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: admin.publicKey, isSigner: true, isWritable: false },
        { pubkey: credentialPda, isSigner: false, isWritable: false },
        { pubkey: schemaPda, isSigner: false, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: encodeCreateSchemaData(
        schemaName,
        "ProofLayer spike schema",
        [3, 2, 13], // U64, U32, VecU8
        ["repo_id", "pr_number", "contributor_commitment"]
      ),
    });
    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(createSchemaIx),
      [payer, admin]
    );
  });

  function buildSpikeCreateIx(nonce: Buffer, payload: Buffer): TransactionInstruction {
    const dataLenBuf = Buffer.alloc(4);
    dataLenBuf.writeUInt32LE(payload.length, 0);
    const expiryBuf = Buffer.alloc(8);
    expiryBuf.writeBigInt64LE(0n, 0);

    const [attPda] = PublicKey.findProgramAddressSync(
      [
        Buffer.from("attestation"),
        credentialPda.toBuffer(),
        schemaPda.toBuffer(),
        nonce,
      ],
      SAS_PROGRAM_ID
    );

    return new TransactionInstruction({
      programId: SAS_SPIKE_PROGRAM_ID,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: authorityPda, isSigner: false, isWritable: false },
        { pubkey: credentialPda, isSigner: false, isWritable: false },
        { pubkey: schemaPda, isSigner: false, isWritable: false },
        { pubkey: attPda, isSigner: false, isWritable: true },
        { pubkey: SAS_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: Buffer.concat([
        anchorDiscriminator("spike_create_attestation"),
        nonce,
        dataLenBuf,
        payload,
        expiryBuf,
      ]),
    });
  }

  it("Spike 1 & 2: program-owned PDA creates SAS attestation via CPI using 32-byte hash nonce", async () => {
    const payload = encodeAttestationPayload(
      repoId,
      prNumber,
      contributorCommitment
    );
    const ix = buildSpikeCreateIx(nonceHash, payload);

    const sig = await sendAndConfirmTransaction(
      connection,
      new Transaction().add(ix),
      [payer]
    );
    expect(sig).to.be.a("string");

    const attAccount = await connection.getAccountInfo(attestationPda);
    expect(attAccount, "Attestation account should exist").to.not.be.null;
    expect(attAccount!.owner.equals(SAS_PROGRAM_ID)).to.be.true;

    // Parse SAS Attestation layout:
    // [0]: discriminator (2)
    // [1..33]: nonce
    // [33..65]: credential
    // [65..97]: schema
    // [97..101]: data_len (u32 LE)
    // [101..101+data_len]: data
    // [..+32]: signer
    const buf = attAccount!.data;
    expect(buf[0]).to.equal(2);
    expect(buf.subarray(1, 33)).to.deep.equal(nonceHash);
    expect(new PublicKey(buf.subarray(33, 65)).equals(credentialPda)).to.be.true;
    expect(new PublicKey(buf.subarray(65, 97)).equals(schemaPda)).to.be.true;
    const storedLen = buf.readUInt32LE(97);
    expect(buf.subarray(101, 101 + storedLen)).to.deep.equal(payload);
    const signerOffset = 101 + storedLen;
    expect(
      new PublicKey(buf.subarray(signerOffset, signerOffset + 32)).equals(
        authorityPda
      )
    ).to.be.true;
  });

  it("Spike 2: second attestation with the same 32-byte nonce fails", async () => {
    const payload = encodeAttestationPayload(
      repoId,
      prNumber,
      contributorCommitment
    );
    const ix = buildSpikeCreateIx(nonceHash, payload);

    let failed = false;
    try {
      await sendAndConfirmTransaction(
        connection,
        new Transaction().add(ix),
        [payer]
      );
    } catch (err) {
      failed = true;
    }
    expect(failed, "Duplicate nonce attestation must fail").to.be.true;
  });

  it("Bonus check: program-owned PDA closes SAS attestation via CPI (invoke_signed)", async () => {
    const closeIx = new TransactionInstruction({
      programId: SAS_SPIKE_PROGRAM_ID,
      keys: [
        { pubkey: payer.publicKey, isSigner: true, isWritable: true },
        { pubkey: authorityPda, isSigner: false, isWritable: false },
        { pubkey: credentialPda, isSigner: false, isWritable: false },
        { pubkey: attestationPda, isSigner: false, isWritable: true },
        { pubkey: SAS_EVENT_AUTHORITY, isSigner: false, isWritable: false },
        { pubkey: SAS_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: anchorDiscriminator("spike_close_attestation"),
    });

    await sendAndConfirmTransaction(
      connection,
      new Transaction().add(closeIx),
      [payer]
    );

    const closed = await connection.getAccountInfo(attestationPda);
    expect(closed).to.be.null;
  });
});
