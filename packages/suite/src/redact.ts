/**
 * Removes the credentials of URLs (`wss://user:password@host`) from text that
 * is about to be printed. Connection errors echo the URL they used, and the
 * Basic Auth password can be in it.
 */
export function scrubUrlCredentials(text: string): string {
  return text.replace(
    /([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s@]*@/g,
    "$1[redacted]@",
  );
}
