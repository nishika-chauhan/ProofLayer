# Relayer Key Handling & KMS Migration Path

> **UNAUDITED — DEVNET / LOCALNET ONLY**

---

## 1. Current Architecture (`Signer` Abstraction)

All relayer signing in `apps/api` — both Solana transactions (`register_contribution`, `revoke_contribution`) and Ed25519 signatures on the append-only `authorization_log` — goes through the `Signer` interface in [`apps/api/src/chain/signer.ts`](../apps/api/src/chain/signer.ts):

```ts
export interface Signer {
  readonly publicKey: PublicKey;
  signTransaction(tx: Transaction): Promise<Transaction>;
  signMessage(message: Uint8Array): Promise<Uint8Array>;
}
```

Currently:
- `LocalKeypairSigner` loads a devnet/localnet keypair from `RELAYER_KEYPAIR_JSON` or `RELAYER_KEYPAIR_PATH` (or generates an ephemeral dev keypair when `NODE_ENV !== "production"`).
- `RELAYER_SIGNER_BACKEND=kms` fails fast on startup (`createSignerFromConfig`) rather than silently falling back to an in-memory keypair.
- On-chain separation of concerns: `Config.admin` (cold key / Squads multisig) controls `set_paused`, `set_relayer`, `register_issuer`, and `set_issuer_status`; `Config.relayer` only signs `register_contribution` and `revoke_contribution`.

---

## 2. Implementing an Ed25519 KMS `Signer`

Because Solana transactions and `authorization_log` signatures both use **Ed25519 (PureEdDSA)**, choose a KMS backend that supports raw Ed25519 signing:

- **Google Cloud KMS**: `EC_SIGN_ED25519` (`CryptoKeyVersion` with `AsymmetricSign`) — signs arbitrary raw message bytes (`signMessage`) and `tx.serializeMessage()` directly via Cloud KMS `asymmetricSign`.
- **HashiCorp Vault Transit**: `ed25519` key type (`/v1/transit/sign/<key>`).
- *(Note: Verify raw Ed25519 / PureEdDSA support on your target AWS KMS region/SDK before enabling; historically AWS KMS supported ECDSA/RSA rather than Ed25519, whereas GCP Cloud KMS and Vault Transit support native Ed25519.)*

### Reference `KmsSigner` Adapter

```ts
import { PublicKey, Transaction } from "@solana/web3.js";
import type { Signer } from "../apps/api/src/chain/signer.js";

export class KmsSigner implements Signer {
  public readonly publicKey: PublicKey;

  constructor(publicKey: PublicKey, private readonly keyName: string) {
    this.publicKey = publicKey;
  }

  async signTransaction(tx: Transaction): Promise<Transaction> {
    const serializedMessage = tx.serializeMessage();
    const sig = await this.signMessage(serializedMessage);
    tx.addSignature(this.publicKey, Buffer.from(sig));
    return tx;
  }

  async signMessage(message: Uint8Array): Promise<Uint8Array> {
    // Call KMS asymmetricSign / Vault transit sign over raw Ed25519 bytes
    // Example (GCP KMS):
    //   const [res] = await kmsClient.asymmetricSign({
    //     name: this.keyName,
    //     data: Buffer.from(message),
    //   });
    //   return new Uint8Array(res.signature as Uint8Array);
    throw new Error(`Implement KMS call for ${this.keyName}`);
  }
}
```

### IAM Least-Privilege Rules
- **API Worker Identity**: Grant `cloudkms.signer` (`roles/cloudkms.signerVerifier`) **only** on the specific relayer `CryptoKey`. Do **not** grant key export, key destruction, or `Config.admin` access to the API runtime.
- **Admin Key Separation**: Keep `Config.admin` completely outside the API server (hardware wallet / Squads multisig). The API server only pays fees and signs as `Config.relayer`.

---

## 3. Zero-Downtime Relayer Key Rotation

1. Provision the new Ed25519 key in KMS and extract its 32-byte raw public key (`new_relayer_pubkey`).
2. Fund `new_relayer_pubkey` with devnet SOL for transaction fees.
3. With **`Config.admin`**, submit `set_relayer(new_relayer_pubkey)` to `7MHaBvsqpUX8GnVpBqPJHxdPZxrfqpgxWWRbjTDwyNew`.
   - Emits `RelayerUpdated { old_relayer, new_relayer }`.
   - Note: Historical `authorization_log` entries were signed with the previous `Signer.publicKey`; retain the previous `signerPubkey` in public issuer snapshots or append a rotation marker before switching `GET /v1/issuers/:repoId` verification key, or rotate between pilot epochs.
4. Deploy the API with `RELAYER_SIGNER_BACKEND=kms` and `RELAYER_KMS_KEY_ID=<new_key>`.
5. At startup, `apps/api/src/index.ts` checks `Config.relayer` against `signer.publicKey` and logs a warning if they diverge.
