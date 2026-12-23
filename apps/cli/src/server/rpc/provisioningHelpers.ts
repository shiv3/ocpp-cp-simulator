import { SOAP_CHARGE_POINT_SERVICE_ROUTE } from "../../soapPath";

/**
 * Drop keys whose value is `undefined` so a spread cannot un-set a blueprint
 * field. `{ ...blueprint, ...requested }` with `requested.vendor === undefined`
 * would otherwise erase the blueprint's vendor.
 */
export function stripUndefined<T extends Record<string, unknown>>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) {
    if (v !== undefined) out[key] = v;
  }
  return out as T;
}

/**
 * The charge point id a callback URL's path would route to, or `null` if the
 * path is not a `ChargePointService` route at all. Uses the router's own
 * pattern and percent-decoding so this check and the router cannot disagree.
 */
export function soapCallbackRouteCpId(callbackUrl: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(callbackUrl).pathname;
  } catch {
    return null;
  }
  const match = SOAP_CHARGE_POINT_SERVICE_ROUTE.exec(pathname);
  if (!match?.[2]) return null;
  try {
    return decodeURIComponent(match[2]);
  } catch {
    return null;
  }
}
