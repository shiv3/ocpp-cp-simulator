import {
  METHODS,
  RpcFailure,
  type Params,
  type RpcMethod,
} from "@ocpp-cp-simulator/contracts/index";
import { strictParams } from "@ocpp-cp-simulator/contracts/unknownParams";

/** {@link parseRpcCall} for a caller that already knows its method. */
export function parseRpcParams<M extends RpcMethod>(
  method: M,
  rawParams: unknown,
): Params<M> {
  const schema = METHODS[method].params;
  const strict = strictParams(schema, rawParams);
  const params = schema.safeParse(strict.params);
  if (!params.success) throw new RpcFailure("invalid_params", "");
  if (strict.refusal) throw new RpcFailure("invalid_params", strict.refusal);
  return params.data as Params<M>;
}
