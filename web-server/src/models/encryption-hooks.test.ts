import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import Account from "./account";
import AppConfig from "./app-config";
import { decrypt } from "../lib/encryption";

/**
 * The account / app-config pre hooks encrypt broker credentials before they reach MongoDB.
 * They are exercised through Mongoose itself, without a database: with command buffering
 * off, save() / the query run their pre hooks and then fail fast at the (missing)
 * connection, so the document / update can be inspected afterwards.
 * Guards the Mongoose 9 migration, which removed `next()` from pre middleware.
 */
describe("credential encryption hooks", () => {
  let previousBuffering: boolean;

  beforeAll(() => {
    previousBuffering = mongoose.get("bufferCommands") as boolean;
    mongoose.set("bufferCommands", false);
  });
  afterAll(() => {
    mongoose.set("bufferCommands", previousBuffering);
  });

  // The only acceptable failure is the missing connection *after* the hooks ran. A hook
  // that breaks (e.g. calling a removed `next()` on Mongoose 9) fails differently.
  const NO_CONNECTION = /before initial connection/;

  const isCiphertext = (v: unknown) => typeof v === "string" && /^[0-9a-f]{32}:[0-9a-f]+$/.test(v);

  it("encrypts apiKey/apiSecret on save", async () => {
    const doc = new Account({
      userId: "u1", accountType: "binance", accountName: "Main", apiKey: "PLAIN-KEY", apiSecret: "PLAIN-SECRET",
    });
    await expect(doc.save()).rejects.toThrow(NO_CONNECTION); // fails *after* the pre hooks
    const raw = doc.toObject({ getters: false }) as { apiKey: string; apiSecret: string };
    expect(isCiphertext(raw.apiKey)).toBe(true);
    expect(isCiphertext(raw.apiSecret)).toBe(true);
    expect(decrypt(raw.apiKey)).toBe("PLAIN-KEY");
    expect(decrypt(raw.apiSecret)).toBe("PLAIN-SECRET");
  });

  it("encrypts credentials in findOneAndUpdate updates ($set and top-level)", async () => {
    const q1 = Account.findOneAndUpdate({ _id: new mongoose.Types.ObjectId() }, { $set: { apiKey: "K1" } });
    await expect(q1.exec()).rejects.toThrow(NO_CONNECTION);
    const u1 = q1.getUpdate() as { $set: { apiKey: string } };
    expect(decrypt(u1.$set.apiKey)).toBe("K1");

    const q2 = Account.findOneAndUpdate({ _id: new mongoose.Types.ObjectId() }, { apiSecret: "S2" });
    await expect(q2.exec()).rejects.toThrow(NO_CONNECTION);
    const u2 = q2.getUpdate() as Record<string, unknown>;
    const secret = (u2.apiSecret ?? (u2.$set as Record<string, unknown> | undefined)?.apiSecret) as string;
    expect(decrypt(secret)).toBe("S2");
  });

  it("encrypts sensitive app-config values on save", async () => {
    const doc = new AppConfig({ key: "k", sensitive: true, value: { apiKey: "A", note: "keep" } });
    await expect(doc.save()).rejects.toThrow(NO_CONNECTION);
    const value = (doc.toObject() as { value: { apiKey: string; note: string } }).value;
    expect(isCiphertext(value.apiKey)).toBe(true);
    expect(decrypt(value.apiKey)).toBe("A");
    expect(value.note).toBe("keep");
  });
});
