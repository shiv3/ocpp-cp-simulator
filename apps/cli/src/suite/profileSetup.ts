import { readFileSync } from "node:fs";
import {
  DEFAULT_HOOKS_TIMEOUT_SECONDS,
  parseProfile,
  type Profile,
} from "@ocpp-cp-simulator/suite/profile";
import { createShellHookRunner } from "@ocpp-cp-simulator/suite/hookRunner";
import type { HookRunner } from "@ocpp-cp-simulator/suite/hookRunner";
import type { CLIOptions } from "../types";
import type { SuiteArgs } from "./parseSuiteArgs";

export type LoadedProfile =
  | {
      readonly ok: true;
      readonly profile: Profile;
      readonly warnings: readonly string[];
    }
  | { readonly ok: false; readonly message: string };

/**
 * Reads a profile file. Every problem is one message that names the key and
 * what is wrong, never a value: the file may hold tokens and commands.
 */
export function loadProfileFile(file: string): LoadedProfile {
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "error";
    return { ok: false, message: `Error: cannot read the profile (${code})` };
  }
  const parsed = parseProfile(text);
  if (!parsed.ok) {
    return {
      ok: false,
      message: `Error: invalid profile:\n${parsed.errors.map((e) => `  ${e}`).join("\n")}`,
    };
  }
  return { ok: true, profile: parsed.profile, warnings: parsed.warnings };
}

export type AppliedProfile =
  | {
      readonly ok: true;
      readonly options: CLIOptions;
      readonly templateTimeoutMs: number;
    }
  | { readonly ok: false; readonly message: string };

/**
 * Precedence: a flag on the command line wins over the profile, the profile
 * wins over the defaults. Applies `station` (vendor, model, serial),
 * `connector_id` and `default_timeout`.
 */
export function applyProfile(
  args: SuiteArgs,
  profile: Profile,
): AppliedProfile {
  const { options, explicit } = args;
  const connectors = Math.max(options.connectors, profile.connector_id ?? 1);
  if (
    profile.connector_id !== undefined &&
    explicit.has("--connectors") &&
    profile.connector_id > options.connectors
  ) {
    return {
      ok: false,
      message:
        "Error: the profile's connector_id is above the number of connectors given with --connectors",
    };
  }
  return {
    ok: true,
    options: {
      ...options,
      connectors,
      vendor: explicit.has("--vendor")
        ? options.vendor
        : (profile.station?.vendor ?? options.vendor),
      model: explicit.has("--model")
        ? options.model
        : (profile.station?.model ?? options.model),
      ...(profile.station?.serial === undefined
        ? {}
        : {
            bootNotification: {
              ...options.bootNotification,
              chargePointSerialNumber: profile.station.serial,
            },
          }),
    },
    templateTimeoutMs:
      !explicit.has("--template-timeout") && profile.default_timeout
        ? profile.default_timeout * 1000
        : args.templateTimeoutMs,
  };
}

/** The runner for the profile's hooks; none when it has no hook. */
export function hookRunnerFor(profile: Profile): HookRunner | undefined {
  const commands = profile.hooks ?? {};
  if (Object.keys(commands).length === 0) return undefined;
  return createShellHookRunner({
    commands,
    timeoutMs: (profile.hooks_timeout ?? DEFAULT_HOOKS_TIMEOUT_SECONDS) * 1000,
    ...(profile.id_tokens?.valid === undefined
      ? {}
      : { fallbackIdToken: profile.id_tokens.valid }),
    ...(profile.evse_id === undefined ? {} : { evseId: profile.evse_id }),
  });
}
