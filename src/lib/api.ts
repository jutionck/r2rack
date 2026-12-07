import { invoke } from "@tauri-apps/api/core";

export interface Account {
  id: string;
  name: string;
  accountId: string;
  accessKeyId: string;
  color: string;
  buckets: string[];
  createdAt: number;
  updatedAt: number;
}

export interface AccountInput {
  name: string;
  accountId: string;
  accessKeyId: string;
  /** Required on create; empty on update keeps the stored secret. */
  secretAccessKey?: string;
  color: string;
  buckets: string[];
}

export interface TestResult {
  ok: boolean;
  mode: "all" | "scoped" | null;
  buckets: string[];
  message: string;
}

export const api = {
  listAccounts: () => invoke<Account[]>("list_accounts"),
  createAccount: (input: AccountInput) => invoke<Account>("create_account", { input }),
  updateAccount: (id: string, input: AccountInput) =>
    invoke<Account>("update_account", { id, input }),
  deleteAccount: (id: string) => invoke<void>("delete_account", { id }),
  testConnection: (input: AccountInput, id?: string) =>
    invoke<TestResult>("test_connection", { input, id: id ?? null }),
  testAccount: (id: string) => invoke<TestResult>("test_account", { id }),
};

/** Tauri rejects with the serialized AppError (a string). */
export function errorMessage(e: unknown): string {
  if (typeof e === "string") return e;
  if (e instanceof Error) return e.message;
  return String(e);
}
