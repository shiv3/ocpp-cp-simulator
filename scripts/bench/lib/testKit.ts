// Shared fixtures for the lib/*.bun.test.ts files.
import { parseArgv } from "../lib.ts";

export const BASE_ARGS = [
  "--csms-url",
  "ws://localhost:8887/ocpp",
  "--daemon-url",
  "http://127.0.0.1:9700",
];

export function argMap(extra: readonly string[] = []) {
  return parseArgv([...BASE_ARGS, ...extra]);
}
