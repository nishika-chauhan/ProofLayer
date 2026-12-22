# Verify a Record Yourself Using Only a Solana RPC

> **UNAUDITED — DEVNET / LOCALNET ONLY**

You do **not** have to trust ProofLayer's API or frontend (`apps/web`) to verify whether an endorsement is active or revoked on-chain. Verification is a pure read against any Solana Devnet (or localnet) RPC endpoint.

---

## Identifiers You Need

From a `/c/<id>` page (or PR comment link):
- **Registry Program ID** (Devnet/Localnet): `7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew`
- **SAS Program ID**: `22zoJMtdu4tQc2PzL74ZUT7FrwgB1Udec8DdW4yw4BdG`
- **`Contribution` PDA** (base58 address) — OR `(repo_id, pr_number, contributor_commitment)`

---

## Option 1: Raw JSON-RPC with `curl`

Fetch the raw account bytes directly from Solana Devnet RPC:

```bash
curl https://api.devnet.solana.com \
  -X POST \
  -H "Content-Type: application/json" \
  -d '{
    "jsonrpc": "2.0",
    "id": 1,
    "method": "getAccountInfo",
    "params": ["<CONTRIBUTION_PDA>", {"encoding": "base64"}]
  }'
```

Check:
1. `.result.value.owner` **must equal** `7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew`.
2. `.result.value.data[0]` (base64) decodes to the exact Anchor `Contribution` account layout (220 bytes total):

| Byte Offset | Length | Field | Values |
| :--- | :--- | :--- | :--- |
| `0` | 8 | Anchor discriminator | `sha256("account:Contribution")[0..8]` |
| `8` | 8 | `repo_id` | `u64` little-endian |
| `16` | 4 | `pr_number` | `u32` little-endian |
| `20` | 32 | `contributor_commitment` | `[u8; 32]` |
| `52` | 32 | `endorser_commitment` | `[u8; 32]` |
| `84` | 20 | `merge_sha` | Git commit SHA-1 hex |
| `104` | 1 | `kind` | `0=Code, 1=Docs, 2=Test, 3=Security, 4=Design, 5=Other` |
| `105` | 32 | `evidence_hash` | SHA-256 of off-chain evidence JSON |
| `137` | 32 | `sas_attestation` | Derived SAS `Attestation` PDA pubkey |
| `169` | 1 | `status` | **`0=Active`, `1=Revoked`** |
| `170` | 1 | `revoke_kind` | `0=None, 1=Correction, 2=Withdrawn, 3=Misconduct` |
| `171` | 32 | `revoke_note_hash` | SHA-256 of revocation payload (`0x00..` if active) |
| `203` | 8 | `issued_at` | Unix timestamp (`i64` LE) |
| `211` | 8 | `updated_at` | Unix timestamp (`i64` LE) |
| `219` | 1 | `bump` | PDA bump |

If `.result.value` is `null`, the contribution PDA has **never been issued** on that cluster.

---

## Option 2: Self-Contained Node.js Decoder Script

Save as `verify-rpc.mjs` (requires only `@solana/web3.js` and Node 20+, zero ProofLayer API calls):

```js
import { Connection, PublicKey } from "@solana/web3.js";
import { createHash } from "node:crypto";

const REGISTRY_ID = new PublicKey("7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew");
const RPC_URL = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const CONTRIBUTION_PDA = new PublicKey(process.argv[2]);

const KINDS = ["Code", "Docs", "Test", "Security", "Design", "Other"];
const STATUSES = ["Active", "Revoked"];
const REVOKE_KINDS = ["None", "Correction", "Withdrawn", "Misconduct"];

const conn = new Connection(RPC_URL, "confirmed");
const info = await conn.getAccountInfo(CONTRIBUTION_PDA);

if (!info) {
  console.log({ status: "NeverIssued", pda: CONTRIBUTION_PDA.toBase58() });
  process.exit(0);
}
if (!info.owner.equals(REGISTRY_ID)) {
  throw new Error(`Unexpected owner: ${info.owner.toBase58()}`);
}

const data = info.data;
const expectedDisc = createHash("sha256").update("account:Contribution").digest().subarray(0, 8);
if (!data.subarray(0, 8).equals(expectedDisc)) {
  throw new Error("Account discriminator mismatch (not a Contribution account)");
}

const repoId = data.readBigUInt64LE(8);
const prNumber = data.readUInt32LE(16);
const contributorCommitment = data.subarray(20, 52);
const mergeSha = data.subarray(84, 104).toString("hex");
const kind = KINDS[data[104]] ?? `Unknown(${data[104]})`;
const evidenceHash = data.subarray(105, 137).toString("hex");
const sasAttestation = new PublicKey(data.subarray(137, 169));
const status = STATUSES[data[169]] ?? `Unknown(${data[169]})`;
const revokeKind = REVOKE_KINDS[data[170]] ?? `Unknown(${data[170]})`;

// Cross-check PDA derivation matches decoded seeds
const repoLe = Buffer.alloc(8);
repoLe.writeBigUInt64LE(repoId);
const prLe = Buffer.alloc(4);
prLe.writeUInt32LE(prNumber);
const [derivedPda] = PublicKey.findProgramAddressSync(
  [Buffer.from("contribution"), repoLe, prLe, contributorCommitment],
  REGISTRY_ID
);
if (!derivedPda.equals(CONTRIBUTION_PDA)) {
  throw new Error("Seed mismatch on Contribution PDA");
}

// Also verify SAS Attestation existence (exists while Active, closed when Revoked)
const sasInfo = await conn.getAccountInfo(sasAttestation);

console.log({
  pda: CONTRIBUTION_PDA.toBase58(),
  repoId: repoId.toString(),
  prNumber,
  mergeSha,
  kind,
  evidenceHash,
  status,
  revokeKind,
  sasAttestation: sasAttestation.toBase58(),
  sasAccountExists: sasInfo !== null,
});
```

Run it:

```bash
node verify-rpc.mjs <CONTRIBUTION_PDA>
```

You can also inspect the repository's `Issuer` PDA (`seeds = ["issuer", repo_id_u64_le]`) using offset `16` (`status`: `0=Active, 1=Suspended`), `17..49` (`auth_log_hash`), `49..53` (`issued_count` `u32` LE), and `53..57` (`revoked_count` `u32` LE).
