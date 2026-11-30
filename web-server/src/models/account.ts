import connectDB from "../lib/mongodb";
import { encrypt, decrypt, isEncrypted } from "../lib/encryption";
import mongoose from "mongoose";

export interface IAccount {
  _id?: string;
  userId: string;
  accountType: "upstox" | "binance";
  accountName: string;
  apiKey: string;
  apiSecret: string;
  accessToken?: string;
  refreshToken?: string;
  isActive: boolean;
  lastSyncAt?: Date;
  metadata?: {
    clientId?: string;
    redirectUri?: string;
    scope?: string;
    testnet?: boolean;
    sandbox?: boolean;
    tradingSegment?: "spot" | "usdm"; // Binance: spot or USD(S)-M Futures
    [key: string]: any;
  };
  createdAt?: Date;
  updatedAt?: Date;
}

const accountSchema = new mongoose.Schema<IAccount>(
  {
    userId: {
      type: String,
      required: true,
      index: true,
    },
    accountType: {
      type: String,
      required: true,
      enum: ["upstox", "binance"],
    },
    accountName: {
      type: String,
      required: true,
      trim: true,
    },
    apiKey: {
      type: String,
      required: true,
    },
    apiSecret: {
      type: String,
      required: true,
    },
    accessToken: {
      type: String,
      default: null,
    },
    refreshToken: {
      type: String,
      default: null,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
    lastSyncAt: {
      type: Date,
      default: null,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
  }
);

// Compound index to ensure unique account per user and type
accountSchema.index(
  { userId: 1, accountType: 1, accountName: 1 },
  { unique: true }
);

// Pre-save middleware: encrypt apiKey and apiSecret before saving.
// (No `next` parameter: Mongoose 9 removed callback-style pre middleware.)
accountSchema.pre('save', function () {
  if (this.isModified('apiKey') && this.apiKey && !isEncrypted(this.apiKey)) {
    this.apiKey = encrypt(this.apiKey);
  }
  if (this.isModified('apiSecret') && this.apiSecret && !isEncrypted(this.apiSecret)) {
    this.apiSecret = encrypt(this.apiSecret);
  }
});

const CREDENTIAL_FIELDS = ['apiKey', 'apiSecret'] as const;

/** Encrypt plaintext credential fields of an update object in place. */
function encryptCredentialFields(target: Record<string, unknown> | undefined): void {
  if (!target) return;
  for (const field of CREDENTIAL_FIELDS) {
    const value = target[field];
    if (typeof value === 'string' && value && !isEncrypted(value)) {
      target[field] = encrypt(value);
    }
  }
}

// Pre-update middleware: encrypt apiKey and apiSecret in updates.
// Both top-level fields and `$set` are handled. The old hook took the `$set` branch whenever
// `$set` existed, and the timestamps plugin always adds `$set: { updatedAt }` first, so a
// top-level `{ apiSecret }` update (as sent by updateAccount) was stored in PLAINTEXT.
accountSchema.pre(['findOneAndUpdate', 'updateOne', 'updateMany'], function () {
  const update = this.getUpdate() as Record<string, unknown> | null;
  if (!update) return;
  encryptCredentialFields(update);
  encryptCredentialFields(update.$set as Record<string, unknown> | undefined);
});

// Post-retrieval middleware: decrypt apiKey and apiSecret after finding
accountSchema.post('find', function (docs: any[]) {
  docs.forEach((doc: any) => {
    if (doc && doc.apiKey && isEncrypted(doc.apiKey)) {
      try {
        doc.apiKey = decrypt(doc.apiKey);
      } catch (error) {
        console.error('Failed to decrypt apiKey:', error);
      }
    }
    if (doc && doc.apiSecret && isEncrypted(doc.apiSecret)) {
      try {
        doc.apiSecret = decrypt(doc.apiSecret);
      } catch (error) {
        console.error('Failed to decrypt apiSecret:', error);
      }
    }
  });
});

// Post-retrieval middleware: decrypt apiKey and apiSecret after findOne
accountSchema.post('findOne', function (doc: any) {
  if (doc) {
    if (doc.apiKey && isEncrypted(doc.apiKey)) {
      try {
        doc.apiKey = decrypt(doc.apiKey);
      } catch (error) {
        console.error('Failed to decrypt apiKey:', error);
      }
    }
    if (doc.apiSecret && isEncrypted(doc.apiSecret)) {
      try {
        doc.apiSecret = decrypt(doc.apiSecret);
      } catch (error) {
        console.error('Failed to decrypt apiSecret:', error);
      }
    }
  }
});

// Post-retrieval middleware: decrypt apiKey and apiSecret after findOneAndUpdate
accountSchema.post('findOneAndUpdate', function (doc: any) {
  if (doc) {
    if (doc.apiKey && isEncrypted(doc.apiKey)) {
      try {
        doc.apiKey = decrypt(doc.apiKey);
      } catch (error) {
        console.error('Failed to decrypt apiKey:', error);
      }
    }
    if (doc.apiSecret && isEncrypted(doc.apiSecret)) {
      try {
        doc.apiSecret = decrypt(doc.apiSecret);
      } catch (error) {
        console.error('Failed to decrypt apiSecret:', error);
      }
    }
  }
});

const Account =
  mongoose.models.Account || mongoose.model<IAccount>("Account", accountSchema);

// Account management functions
export const createAccount = async (
  accountData: Omit<IAccount, "_id" | "createdAt" | "updatedAt">
): Promise<IAccount> => {
  try {
    await connectDB();
    const account = new Account(accountData);
    const savedAccount = await account.save();
    return savedAccount.toObject();
  } catch (error) {
    console.error("Error creating account:", error);
    throw error;
  }
};

export const getAccountsByUserId = async (
  userId: string
): Promise<IAccount[]> => {
  try {
    await connectDB();
    const accounts = await Account.find({ userId, isActive: true });
    return accounts.map((account) => account.toObject());
  } catch (error) {
    console.error("Error fetching accounts:", error);
    return [];
  }
};

export const getAccountById = async (
  accountId: string
): Promise<IAccount | null> => {
  try {
    await connectDB();

    // Validate ObjectId format before querying
    if (!mongoose.Types.ObjectId.isValid(accountId)) {
      return null;
    }

    const account = await Account.findById(accountId);
    return account ? account.toObject() : null;
  } catch (error) {
    console.error("Error fetching account:", error);
    return null;
  }
};

export const updateAccount = async (
  accountId: string,
  updates: Partial<IAccount>
): Promise<IAccount | null> => {
  try {
    await connectDB();
    const account = await Account.findByIdAndUpdate(
      accountId,
      { ...updates, updatedAt: new Date() },
      { returnDocument: "after" }
    );
    return account ? account.toObject() : null;
  } catch (error) {
    console.error("Error updating account:", error);
    throw error;
  }
};

export const deleteAccount = async (accountId: string): Promise<boolean> => {
  try {
    await connectDB();
    const result = await Account.findByIdAndUpdate(
      accountId,
      { isActive: false, updatedAt: new Date() },
      { returnDocument: "after" }
    );
    return !!result;
  } catch (error) {
    console.error("Error deleting account:", error);
    return false;
  }
};

export const getAccountByType = async (
  userId: string,
  accountType: string
): Promise<IAccount | null> => {
  try {
    await connectDB();
    const account = await Account.findOne({
      userId,
      accountType,
      isActive: true,
    });
    return account ? account.toObject() : null;
  } catch (error) {
    console.error("Error fetching account by type:", error);
    return null;
  }
};

export default Account;
