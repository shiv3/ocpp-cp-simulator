import type { createHttpHandlers } from "../httpServer";

/** The Bun `Server` argument of the handlers' `fetch`. */
export type FetchServer = Parameters<
  ReturnType<typeof createHttpHandlers>["fetch"]
>[1];

/**
 * An opaque stand-in for the Bun `Server` the fetch handler wants for socket.io
 * transport requests. The HTTP-only tests never reach socket.io, so a null
 * cast is enough.
 */
export const stubServer = null as unknown as FetchServer;
