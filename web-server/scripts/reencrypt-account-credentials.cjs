#!/usr/bin/env node
/**
 * Re-encrypt broker credentials that were stored in plaintext.
 *
 * Before the fix in "encrypt account credentials on every update path", editing an account's
 * apiKey/apiSecret via PUT/PATCH /api/accounts/:id stored them unencrypted. This script finds
 * those rows by reading the raw collection (bypassing the model's decrypt-on-read hooks) and
 * encrypts only plaintext values with the application's own encrypt().
 *
 * Usage (from web-server/, after `pnpm build` so dist/ is current):
 *   node scripts/reencrypt-account-credentials.cjs            # dry run: report only
 *   node scripts/reencrypt-account-credentials.cjs --apply    # write changes
 *
 * Requires the same MONGODB_URI and ENCRYPTION_KEY as the server (read from .env).
 */
require("dotenv").config();
const mongoose = require("mongoose");
const { encrypt } = require("../dist/lib/encryption");

const FIELDS = ["apiKey", "apiSecret"];
// encrypt() output: 32-hex IV, colon, hex ciphertext
const isEncrypted = (v) => typeof v === "string" && /^[0-9a-f]{32}:[0-9a-f]+$/.test(v);

async function main() {
  const apply = process.argv.includes("--apply");
  const uri = process.env.MONGODB_URI;
  if (!uri) throw new Error("MONGODB_URI is not set");
  if (!process.env.ENCRYPTION_KEY) {
    console.warn("WARNING: ENCRYPTION_KEY is not set; values would be encrypted with the built-in default key.");
    if (apply) throw new Error("Refusing to --apply without ENCRYPTION_KEY");
  }

  // Same database selection as the server (DatabaseConnection): optional DATABASE_NAME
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
    for (const f of FIELDS) {
      if (typeof doc[f] === "string" && doc[f] && !isEncrypted(doc[f])) set[f] = encrypt(doc[f]);
    }
    const fields = Object.keys(set);
    if (fields.length === 0) continue;
    affected++;
    // Never log credential values
    console.log(`${apply ? "Encrypting" : "Would encrypt"} ${fields.join(", ")} for account ${doc._id} (${doc.accountName ?? "?"})`);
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
