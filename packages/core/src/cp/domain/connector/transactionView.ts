import type { Transaction } from "./Transaction";
import { patchOfFields, type TransactionPatch } from "./TransactionRecord";

/**
 * TRANSITIONAL (removed with #575): `target` as the live transaction of a
 * connector. Reads are plain property reads; an assignment to a field goes to
 * `write`. A view kept past the end of its transaction is detached: it writes
 * into its own record, never into the transaction that replaced it.
 */
export function transactionView(
  target: Transaction,
  isLive: () => boolean,
  write: (patch: TransactionPatch) => void,
): Transaction {
  return new Proxy(target, {
    set: (viewTarget, key, value) => {
      if (typeof key !== "string") return false;
      if (!isLive()) return Reflect.set(viewTarget, key, value);
      write(patchOfFields({ [key]: value }));
      return true;
    },
    deleteProperty: (viewTarget, key) => {
      if (typeof key !== "string") return false;
      if (!isLive()) return Reflect.deleteProperty(viewTarget, key);
      write(patchOfFields({ [key]: undefined }));
      return true;
    },
  });
}
