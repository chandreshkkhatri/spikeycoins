#!/usr/bin/env node
/**
 * Re-encrypt broker credentials that are plaintext, legacy AES-256-CBC, or
 * encrypted under an old key (e.g. rotating off the committed fallback key).
 *
 * Reads the raw `accounts` collection (bypassing the model's decrypt-on-read hooks)
 * and writes AES-256-GCM ciphertexts using the application's encrypt() / decrypt().
 *
 * Usage (from web-server/, after `pnpm build` so dist/ is current):
 *   node scripts/reencrypt-account-credentials.cjs            # dry run: report only
 *   node scripts/reencrypt-account-credentials.cjs --apply    # write changes
 *
 * Environment:
 *   MONGODB_URI         Required
 *   ENCRYPTION_KEY      Target key (required for --apply)
 *   OLD_ENCRYPTION_KEY  Optional source key when rotating from a previous key
 *                       (e.g. "default-unsafe-key-change-in-production")
 */
require("dotenv").config();
const mongoose = require("mongoose");
const {
  encrypt,
  decrypt,
  isEncrypted,
  isGcmEncrypted,
} = require("../dist/lib/encryption");

const FIELDS = ["apiKey", "apiSecret"];

async function main() {
  const apply = process.argv.includes("--apply");
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set");
  if (!process.env.ENCRYPTION_KEY) {
    console.warn("WARNING: ENCRYPTION_KEY is not set; values would be encrypted with the built-in default key.");
    if (apply) throw new Error("Refusing to --apply without ENCRYPTION_KEY");
  }

  const oldKey = process.env.OLD_ENCRYPTION_KEY;
  const dbName = process.env.DATABASE_NAME;
  await mongoose.connect(uri, dbName ? { dbName } : {});
  const accounts = mongoose.connection.db.collection("accounts");
  const cursor = accounts.find(
    { $or: FIELDS.map((f) => ({ [f]: { $type: "string", $ne: "" } })) },
    { projection: { _id: 1, accountName: 1, apiKey: 1, apiSecret: 1 } },
  );

  let affected = 0;
  for await (const doc of cursor) {
    const set = {};
    const reasons = [];
    for (const f of FIELDS) {
      const val = doc[f];
      if (typeof val !== "string" || !val) continue;

      if (!isEncrypted(val)) {
        set[f] = encrypt(val);
        reasons.push(`${f}:plaintext->gcm`);
      } else if (!isGcmEncrypted(val) || oldKey) {
        const plaintext = oldKey ? decrypt(val, oldKey) : decrypt(val);
        set[f] = encrypt(plaintext);
        reasons.push(`${f}:${isGcmEncrypted(val) ? "rotate" : "cbc->gcm"}`);
      }
    }
    if (Object.keys(set).length === 0) continue;
    affected++;
    // Never log credential values
    console.log(
      `${apply ? "Re-encrypting" : "Would re-encrypt"} [${reasons.join(", ")}] for account ${doc._id} (${doc.accountName ?? "?"})`,
    );
    if (apply) await accounts.updateOne({ _id: doc._id }, { $set: set });
  }

  console.log(`${affected} account(s) ${apply ? "updated" : "need re-encryption (dry run; pass --apply to write)"}.`);
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message || err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
