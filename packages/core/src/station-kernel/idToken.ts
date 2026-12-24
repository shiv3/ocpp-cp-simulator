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
