import {
  labelKeySchema,
  labelValueSchema,
} from "@ocpp-cp-simulator/contracts/labels";
import { isOcppVersion } from "@ocpp-cp-simulator/core/cp/domain/types/OcppVersion";
import {
  OCPP_VERSION_VALUES,
  requireFlagValue,
  requireSecretValue,
} from "../flagValues";
import { MAX_TIME_SCALE } from "../../timeScale";
import type { ParseState } from "./parseState";

/**
 * Charge point identity, fleet and pacing, labels, the mode selectors,
 * the WebSocket / HTTP Basic Auth credentials, vendor / model and OCPP version.
 * Returns false when `arg` is none of them (#877).
 */
export function parseCpFlag(
  s: ParseState,
  arg: string,
  next: string,
  cur: { i: number },
): boolean {
  switch (arg) {
    case "--ws-url":
      s.wsUrl = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--cp-id":
      s.cpId = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--connectors":
      s.connectors = parseInt(requireFlagValue(arg, next), 10);
      cur.i++;
      break;
    case "--cp-count":
      s.cpCount = parseInt(requireFlagValue(arg, next), 10);
      cur.i++;
      break;
    case "--blueprint":
      if (!next || next.startsWith("--")) {
        process.stderr.write("Error: --blueprint needs a file path\n");
        process.exit(1);
      }
      s.blueprintFiles.push(next);
      cur.i++;
      break;
    case "--fleet-template":
      if (!next || next.startsWith("--")) {
        process.stderr.write("Error: --fleet-template needs a file path\n");
        process.exit(1);
      }
      s.fleetTemplateFiles.push(next);
      cur.i++;
      break;
    case "--bootstrap-concurrency":
      s.bootstrapConcurrency = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--start-delay":
      s.startDelay = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--start-jitter":
      s.startJitter = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--start-seed":
      s.startSeed = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--cp-id-pattern":
      s.cpIdPattern = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--label": {
      if (!next || next.startsWith("--")) {
        process.stderr.write(
          "Error: --label requires KEY=VALUE (use multiple --label flags for several labels)\n",
        );
        process.exit(1);
      }
      // `=` cannot appear in a key, so the first one is the separator and
      // the value keeps any later `=` or `,` verbatim.
      const idx = next.indexOf("=");
      if (idx <= 0) {
        process.stderr.write(
          `Error: --label value must be KEY=VALUE, got '${next}'\n`,
        );
        process.exit(1);
      }
      const key = next.slice(0, idx);
      const value = next.slice(idx + 1);
      // Checked one by one rather than left to `labelsSchema` on the whole
      // map: the record schema drops a `__proto__` key without an issue, so
      // `--label __proto__=x` would vanish instead of being refused.
      if (!labelKeySchema.safeParse(key).success) {
        process.stderr.write(
          `Error: --label key '${key}' is invalid (${labelKeySchema.description})\n`,
        );
        process.exit(1);
      }
      if (!labelValueSchema.safeParse(value).success) {
        process.stderr.write(
          `Error: --label value for '${key}' is invalid (${labelValueSchema.description})\n`,
        );
        process.exit(1);
      }
      if (s.labelEntries.some(([k]) => k === key)) {
        // Last-wins would silently drop one of two values the operator
        // typed; refuse instead, like every other ambiguous startup flag.
        process.stderr.write(`Error: --label key '${key}' given twice\n`);
        process.exit(1);
      }
      s.labelEntries.push([key, value]);
      cur.i++;
      break;
    }
    case "--time-scale": {
      const value = Number(requireFlagValue("--time-scale", next));
      if (!Number.isFinite(value) || value <= 0 || value > MAX_TIME_SCALE) {
        process.stderr.write(
          `Error: --time-scale must be a number above 0 and at most ${MAX_TIME_SCALE}\n`,
        );
        process.exit(1);
      }
      s.timeScale = value;
      cur.i++;
      break;
    }
    case "--time-mode": {
      const value = requireFlagValue("--time-mode", next);
      if (value !== "stepped" && value !== "real") {
        process.stderr.write(
          'Error: --time-mode must be "stepped" (time moves only on clock.advance) or "real"\n',
        );
        process.exit(1);
      }
      s.timeMode = value;
      cur.i++;
      break;
    }
    case "--time-origin": {
      const text = requireFlagValue("--time-origin", next);
      // A zone is required: "2031-02-03T04:05:06" would be read in the local
      // zone of whoever starts the daemon.
      const value = /(Z|[+-]\d{2}:?\d{2})$/i.test(text)
        ? Date.parse(text)
        : Number.NaN;
      if (!Number.isFinite(value)) {
        process.stderr.write(
          "Error: --time-origin must be an ISO 8601 date-time with a zone, e.g. 2031-02-03T04:05:06Z\n",
        );
        process.exit(1);
      }
      s.timeOrigin = value;
      cur.i++;
      break;
    }
    case "--metrics":
      s.metrics = true;
      break;
    case "--metrics-no-auth":
      s.metrics = true;
      s.metricsNoAuth = true;
      break;
    case "--watch":
      s.watch = true;
      break;
    case "--json":
      s.jsonMode = true;
      break;
    case "--daemon":
      s.daemon = true;
      break;
    case "--send":
      s.send = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--station-values":
      s.stationValuesFile = next ?? "";
      cur.i++;
      break;
    case "--events":
      s.events = true;
      break;
    case "--stop":
      s.stop = true;
      break;
    case "--basic-auth-user":
      s.basicAuthUser = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--basic-auth-pass":
      s.basicAuthPass = requireSecretValue(arg, next);
      cur.i++;
      break;
    case "--web-console-basic-auth-user":
      s.webConsoleBasicAuthUser = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--web-console-basic-auth-pass":
      s.webConsoleBasicAuthPass = requireSecretValue(arg, next);
      cur.i++;
      break;
    case "--web-console-basic-auth-role":
      s.webConsoleBasicAuthRole = next ?? "";
      cur.i++;
      break;
    case "--web-console-basic-auth-users-file":
      s.webConsoleBasicAuthUsersFile = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--http-basic-auth-user":
      s.httpBasicAuthUser = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--http-basic-auth-pass":
      s.httpBasicAuthPass = requireSecretValue(arg, next);
      cur.i++;
      break;
    case "--vendor":
      s.vendor = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--model":
      s.model = requireFlagValue(arg, next);
      cur.i++;
      break;
    case "--ocpp-version":
      if (!next || next.startsWith("--") || !isOcppVersion(next)) {
        process.stderr.write(
          `Error: --ocpp-version must be one of ${OCPP_VERSION_VALUES}\n`,
        );
        process.exit(1);
      }
      s.ocppVersion = next;
      cur.i++;
      break;
    default:
      return false;
  }
  return true;
}
