/**
 * The lookup key of an identifier: OCPP compares identifiers without regard to
 * case (1.6 Part 2 §7.28 `IdToken` is a CiString20Type; 2.x `IdTokenType` says
 * the same), and only ASCII letters fold. The same function as
 * `idTokenKey` of the contracts package, which the kernel may not import;
 * `__tests__/idToken.test.ts` pins that they agree.
 */
export function foldIdToken(idToken: string): string {
  return idToken.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * The key of an identifier in a record. A record lists its keys with all-digit
 * ones first and ascending, whatever the order they were added in, and takes
 * `__proto__` for the prototype; the identifiers of the wire are often all
 * digits. The prefix makes a key that is neither, so the keys come back in the
 * order they were inserted, as the Map this replaced gave them. Part of what is
 * stored (`local_auth_list`), so it does not change.
 */
export function tokenKey(idToken: string): string {
  return `~${foldIdToken(idToken)}`;
}
