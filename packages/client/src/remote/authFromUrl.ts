export function authFromUrl(
  serverUrl: string,
): { username: string; password: string } | undefined {
  try {
    const url = new URL(serverUrl);
    if (url.username || url.password) {
      return {
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
      };
    }
  } catch {
    // Ignore malformed credentials here; socket.io will surface connection
    // errors through the normal connect_error path.
  }
  return undefined;
}
