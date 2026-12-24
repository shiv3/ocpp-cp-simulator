import {
  RpcFailure,
  STR_64K_MAX,
  StationValueError,
  expandStationTemplate,
} from "@ocpp-cp-simulator/contracts/index";

/**
 * Per-station expansion of the `cp.create` fields that identify one station to
 * the CSMS (NEED-26): the id pattern's own `{n}` / `{n:0W}` syntax, plus
 * `{v:key}` from the station's row of `stationValues`.
 *
 * Secrets: an error names the field and the key, never the expanded text.
 */
export interface StationExpansion {
  /** Only expand when asked for; otherwise the fields pass through. */
  readonly enabled: boolean;
  readonly rows?: ReadonlyArray<Readonly<Record<string, string>>>;
}

/** The expansion a batch or fleet member asks for; rows must cover `count`. */
export function stationExpansion(
  flag: boolean | undefined,
  rows: StationExpansion["rows"],
  count: number,
  where?: string,
): StationExpansion {
  try {
    checkStationRows(count, rows);
  } catch (err) {
    if (!where || !(err instanceof RpcFailure)) throw err;
    throw new RpcFailure("invalid_params", `${where}: ${err.message}`);
  }
  return { enabled: flag === true || rows !== undefined, rows };
}

/** A SOAP callback URL for station `position`: `{n}` always, `{v:..}` if rows. */
export function expandSoapUrl(
  mode: StationExpansion,
  url: string,
  index: number,
  position: number,
): string {
  return expandStationField(
    "soapCallbackUrl",
    url,
    index,
    mode.rows?.[position],
  );
}

/** `rows` must cover `count` stations; checked before anything is created. */
export function checkStationRows(
  count: number,
  rows: StationExpansion["rows"],
  where = "stationValues",
): void {
  if (rows !== undefined && count > rows.length) {
    throw new RpcFailure(
      "invalid_params",
      `${where} has ${rows.length} row(s) but ${count} charge points are requested`,
    );
  }
}

export function expandStationField(
  field: string,
  template: string,
  index: number,
  row: Readonly<Record<string, string>> | undefined,
): string {
  let out: string;
  try {
    out = expandStationTemplate(template, index, row);
  } catch (err) {
    if (err instanceof StationValueError) {
      throw new RpcFailure("invalid_params", `${field}: ${err.message}`);
    }
    throw err;
  }
  if (out.length > STR_64K_MAX) {
    throw new RpcFailure(
      "invalid_params",
      `${field} expands to more than ${STR_64K_MAX} characters`,
    );
  }
  return out;
}

const STRING_FIELDS = ["wsUrl", "authorizationKey", "vendor", "model"] as const;

/**
 * A copy of `params` with the expandable fields expanded for station `index`
 * (`position` = its 0-based place in the batch, which picks the row).
 * `soapCallbackUrl` is left to the callers, which already expand and
 * route-check it.
 */
export function expandStationParams<T extends Record<string, unknown>>(
  params: T,
  index: number,
  position: number,
  mode: StationExpansion,
): T {
  if (!mode.enabled) return params;
  const row = mode.rows?.[position];
  const out: Record<string, unknown> = { ...params };
  for (const key of STRING_FIELDS) {
    const v = out[key];
    if (typeof v === "string")
      out[key] = expandStationField(key, v, index, row);
  }
  const auth = out.basicAuth;
  if (auth && typeof auth === "object") {
    const a = auth as { username: string; password: string };
    out.basicAuth = {
      ...a,
      username: expandStationField(
        "basicAuth.username",
        a.username,
        index,
        row,
      ),
      password: expandStationField(
        "basicAuth.password",
        a.password,
        index,
        row,
      ),
    };
  }
  const boot = out.bootNotification;
  if (boot && typeof boot === "object") {
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(boot)) {
      next[k] =
        typeof v === "string"
          ? expandStationField(`bootNotification.${k}`, v, index, row)
          : v;
    }
    out.bootNotification = next;
  }
  return out as T;
}

/** One station of a `cp.create_many` plan, resolved before anything is made. */
export interface BatchPlanRow<T> {
  cpId: string;
  soapCallbackUrl?: string;
  fields: T;
}
