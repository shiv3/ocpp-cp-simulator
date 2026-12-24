import * as fs from "fs";

import {
  ID_TOKEN_TYPE_VALUES,
  type IdTokenTypeName,
} from "@ocpp-cp-simulator/contracts/transactionVocabulary";
import {
  splitIdTagEntries,
  type IdTagEntry,
  type IdTagTypes,
} from "@ocpp-cp-simulator/core/cp/domain/auth/IdTagPool";

/**
 * How many idTags one pool may hold. Bounded because the list is persisted as
 * JSON on the charge point row and drawn from on a hot path; a tag file is an
 * operator-supplied input like any other.
 */
export const MAX_ID_TAGS = 1_000;

/** Matches the inline form's `STR_256`, so `file` is not a way around it. */
export const MAX_ID_TAG_LENGTH = 256;

/** A validated pool: the tags in draw order and the declared types. */
export interface IdTagPoolContent {
  tags: string[];
  types?: IdTagTypes;
}

/**
 * Validate pool entries (NEED-34): each is a non-empty string, or an object
 * `{ idToken, type? }` whose `type` is a standard `IdToken.type`. Returns
 * `null` message-free; the caller words the error with its own label.
 * `groupIdToken` is not accepted: nothing outbound carries it (it arrives in
 * the CSMS's idTokenInfo), so an entry naming one is refused rather than
 * ignored.
 */
export function normalizeIdTagEntries(
  raw: readonly unknown[],
  label: string,
): IdTagPoolContent {
  const entries: IdTagEntry[] = [];
  for (const item of raw) {
    if (typeof item === "string" && item.length > 0) {
      entries.push(item);
      continue;
    }
    if (typeof item === "object" && item !== null && !Array.isArray(item)) {
      const { idToken, type, ...rest } = item as Record<string, unknown>;
      if (typeof idToken !== "string" || idToken.length === 0) {
        throw new Error(`${label} entry objects need a non-empty idToken`);
      }
      if (Object.keys(rest).length > 0) {
        throw new Error(
          `${label} entry objects take only idToken and type, not ${Object.keys(rest).join(", ")}`,
        );
      }
      if (type !== undefined) {
        if (
          typeof type !== "string" ||
          !(ID_TOKEN_TYPE_VALUES as readonly string[]).includes(type)
        ) {
          throw new Error(
            `${label} entry type must be one of ${ID_TOKEN_TYPE_VALUES.join(", ")}`,
          );
        }
        entries.push({ idToken, type: type as IdTokenTypeName });
      } else {
        entries.push(idToken);
      }
      continue;
    }
    throw new Error(
      `${label} must hold a JSON array of non-empty strings or { "idToken", "type"? } objects`,
    );
  }
  const content = splitIdTagEntries(entries);
  // One token, one type: the pool looks the type up by token.
  const seen = new Map<string, IdTokenTypeName | undefined>();
  for (const entry of entries) {
    const token = typeof entry === "string" ? entry : entry.idToken;
    const type = typeof entry === "string" ? undefined : entry.type;
    if (seen.has(token) && seen.get(token) !== type) {
      throw new Error(`${label} names the token "${token}" with two types`);
    }
    seen.set(token, type);
  }
  return content;
}

/**
 * Read an idTag file: a JSON array of non-empty strings, or of
 * `{ idToken, type? }` objects (NEED-34), mixed freely.
 *
 * Lives in its own module rather than beside `parseCreateBody` because two
 * callers need the *identical* rules: the create path, where a bad file must
 * fail the create, and the `--watch` reload path (#314), where a bad file must
 * be rejected and leave the running pool untouched. A reload that validated
 * more loosely than creation would be a way to install a pool that
 * `cp.create` would have refused.
 */
export function readIdTagsFile(filePath: string): string[] {
  return readIdTagPoolFile(filePath).tags;
}

/** {@link readIdTagsFile} with the declared types. */
export function readIdTagPoolFile(filePath: string): IdTagPoolContent {
  let raw: string;
  try {
    raw = fs.readFileSync(filePath, "utf-8");
  } catch (err) {
    throw new Error(
      `idTagPool.file "${filePath}" could not be read: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  return parseIdTagPoolFile(filePath, raw);
}

/** The validation half of {@link readIdTagsFile}, for a caller that already
 *  has the file's text in hand (the watcher reads once and compares). */
export function parseIdTagsFile(filePath: string, raw: string): string[] {
  return parseIdTagPoolFile(filePath, raw).tags;
}

/** {@link parseIdTagsFile} with the declared types. */
export function parseIdTagPoolFile(
  filePath: string,
  raw: string,
): IdTagPoolContent {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`idTagPool.file "${filePath}" is not valid JSON`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error(
      `idTagPool.file "${filePath}" must hold a JSON array of non-empty strings or { "idToken", "type"? } objects`,
    );
  }
  const content = normalizeIdTagEntries(parsed, `idTagPool.file "${filePath}"`);
  // The same per-tag bound the inline form gets from `STR_256`. Without it the
  // file was a way around the identifier cap, persisting and presenting
  // arbitrarily long tags.
  const tooLong = content.tags.find((t) => t.length > MAX_ID_TAG_LENGTH);
  if (tooLong !== undefined) {
    throw new Error(
      `idTagPool.file "${filePath}" holds a tag longer than ${MAX_ID_TAG_LENGTH} characters`,
    );
  }
  if (content.tags.length > MAX_ID_TAGS) {
    throw new Error(
      `idTagPool.file "${filePath}" holds more than ${MAX_ID_TAGS} tags`,
    );
  }
  if (content.tags.length === 0) {
    throw new Error(`idTagPool.file "${filePath}" holds no tags`);
  }
  return content;
}
