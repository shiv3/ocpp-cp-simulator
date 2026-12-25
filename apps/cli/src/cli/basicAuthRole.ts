import {
  ROLE_PRESETS,
  type RolePreset,
} from "@ocpp-cp-simulator/contracts/controlPlaneAccess";

/**
 * `--web-console-basic-auth-role` (#979): the role preset the shared Basic
 * Auth credential acts as. Absent → null, which keeps every permission
 * (admin), as before the flag existed. Exits on an unknown role, or when the
 * flag is given without Basic Auth, where it would silently do nothing.
 */
export function parseBasicAuthRole(
  raw: string,
  basicAuthConfigured: boolean,
): RolePreset | null {
  if (raw === "") return null;
  const roles = Object.keys(ROLE_PRESETS);
  if (!roles.includes(raw)) {
    process.stderr.write(
      `Error: --web-console-basic-auth-role must be one of ${roles.join(", ")}\n`,
    );
    process.exit(1);
  }
  if (!basicAuthConfigured) {
    process.stderr.write(
      "Error: --web-console-basic-auth-role needs --web-console-basic-auth-user and --web-console-basic-auth-pass\n",
    );
    process.exit(1);
  }
  return raw as RolePreset;
}
