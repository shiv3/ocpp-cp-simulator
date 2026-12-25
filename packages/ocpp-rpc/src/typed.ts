// Typed per-version clients over RpcEndpoint (#1074, decision 3 of #978).
//
// `RpcEndpoint` takes any action name and any payload. A `TypedRpcClient` is
// the same endpoint seen through one role of one OCPP version: `call` accepts
// only the CALLs that role sends, with their request type, and resolves to
// the matching response type; `handle` accepts only the CALLs the role
// answers, and types the handler's payload and return value the same way;
// `send` and `handleSend` do the same for the OCPP 2.1 SENDs. The role maps
// are generated from the OCA schemas by scripts/generate-ocpp.ts
// (packages/ocpp/src/<version>/actions.ts).
//
// Types only: every method forwards to the endpoint unchanged. The payloads
// are checked at run time by the endpoint's `validate` hook, as before; the
// casts below are what the type layer asserts, not what it verifies.

import type {
  ChargingStationRoleV16,
  CsmsRoleV16,
} from "@ocpp-cp-simulator/ocpp/v16/actions";
import type {
  ChargingStationRoleV201,
  CsmsRoleV201,
} from "@ocpp-cp-simulator/ocpp/v201/actions";
import type {
  ChargingStationRoleV21,
  CsmsRoleV21,
} from "@ocpp-cp-simulator/ocpp/v21/actions";
import type { RpcEndpoint } from "./RpcEndpoint";

/** One CALL action: the request type and the response type. */
export interface RpcCallShape {
  readonly request: unknown;
  readonly response: unknown;
}

/** One SEND action: the request type. */
export interface RpcSendShape {
  readonly request: unknown;
}

/** What one side of a connection sends and answers, per action. The
 *  generated `ChargingStationRoleV16`, `CsmsRoleV201`, ... have this shape. */
export interface RpcRole {
  readonly calls: object;
  readonly answers: object;
  readonly sends: object;
  readonly receives: object;
}

type Shape<Map, A extends keyof Map, S> = Map[A] extends S ? Map[A] : never;

/** The request type of `A` in an action map. */
export type RpcRequestOf<Map, A extends keyof Map> = Shape<
  Map,
  A,
  RpcSendShape
>["request"];

/** The response type of `A` in a CALL action map. */
export type RpcResponseOf<Map, A extends keyof Map> = Shape<
  Map,
  A,
  RpcCallShape
>["response"];

/** The context `RpcEndpoint` passes every handler. */
export interface RpcHandlerContext<A extends string = string> {
  readonly messageId: string;
  readonly action: A;
}

/** Answers one CALL action of `Role.answers`. Throw `RpcHandlerError` to
 *  answer with a CALLERROR, as with `RpcEndpoint.handle`. */
export type TypedRpcHandler<
  Role extends RpcRole,
  A extends keyof Role["answers"] & string,
> = (
  request: RpcRequestOf<Role["answers"], A>,
  context: RpcHandlerContext<A>,
) =>
  | RpcResponseOf<Role["answers"], A>
  | Promise<RpcResponseOf<Role["answers"], A>>;

/** Takes one SEND action of `Role.receives`. */
export type TypedRpcSendHandler<
  Role extends RpcRole,
  A extends keyof Role["receives"] & string,
> = (
  request: RpcRequestOf<Role["receives"], A>,
  context: RpcHandlerContext<A>,
) => void | Promise<void>;

/**
 * An `RpcEndpoint` typed by one role of one OCPP version. It adds no state
 * and no behaviour: the endpoint stays usable directly, and an untyped call
 * through it is not refused.
 *
 * TypeScript checks the action and the payload together when the action is a
 * literal. An argument typed as a union of action names is checked against
 * the union of their payloads, so a typed client cannot catch a mix-up there.
 */
export class TypedRpcClient<Role extends RpcRole> {
  constructor(readonly endpoint: RpcEndpoint) {}

  /** Send a CALL; resolves with the CALLRESULT payload. */
  call<A extends keyof Role["calls"] & string>(
    action: A,
    request: RpcRequestOf<Role["calls"], A>,
  ): Promise<RpcResponseOf<Role["calls"], A>> {
    return this.endpoint.call(action, request) as Promise<
      RpcResponseOf<Role["calls"], A>
    >;
  }

  /** Answer the peer's CALLs for `action`; replaces an earlier handler. */
  handle<A extends keyof Role["answers"] & string>(
    action: A,
    handler: TypedRpcHandler<Role, A>,
  ): void {
    this.endpoint.handle(action, (payload, context) =>
      handler(
        payload as RpcRequestOf<Role["answers"], A>,
        context as RpcHandlerContext<A>,
      ),
    );
  }

  /** Send an OCPP 2.1 SEND and return its message id. */
  send<A extends keyof Role["sends"] & string>(
    action: A,
    request: RpcRequestOf<Role["sends"], A>,
  ): string {
    return this.endpoint.send(action, request);
  }

  /** Take the peer's SENDs for `action` (OCPP 2.1). */
  handleSend<A extends keyof Role["receives"] & string>(
    action: A,
    handler: TypedRpcSendHandler<Role, A>,
  ): void {
    this.endpoint.handleSend(action, (payload, context) =>
      handler(
        payload as RpcRequestOf<Role["receives"], A>,
        context as RpcHandlerContext<A>,
      ),
    );
  }
}

export type ChargingStationClientV16 = TypedRpcClient<ChargingStationRoleV16>;
export type CsmsClientV16 = TypedRpcClient<CsmsRoleV16>;
export type ChargingStationClientV201 = TypedRpcClient<ChargingStationRoleV201>;
export type CsmsClientV201 = TypedRpcClient<CsmsRoleV201>;
export type ChargingStationClientV21 = TypedRpcClient<ChargingStationRoleV21>;
export type CsmsClientV21 = TypedRpcClient<CsmsRoleV21>;

/** The endpoint of a 1.6 Charge Point, typed. */
export function chargingStationClientV16(
  endpoint: RpcEndpoint,
): ChargingStationClientV16 {
  return new TypedRpcClient(endpoint);
}

/** The endpoint of a 1.6 Central System, typed. */
export function csmsClientV16(endpoint: RpcEndpoint): CsmsClientV16 {
  return new TypedRpcClient(endpoint);
}

/** The endpoint of a 2.0.1 Charging Station, typed. */
export function chargingStationClientV201(
  endpoint: RpcEndpoint,
): ChargingStationClientV201 {
  return new TypedRpcClient(endpoint);
}

/** The endpoint of a 2.0.1 CSMS, typed. */
export function csmsClientV201(endpoint: RpcEndpoint): CsmsClientV201 {
  return new TypedRpcClient(endpoint);
}

/** The endpoint of a 2.1 Charging Station, typed. */
export function chargingStationClientV21(
  endpoint: RpcEndpoint,
): ChargingStationClientV21 {
  return new TypedRpcClient(endpoint);
}

/** The endpoint of a 2.1 CSMS, typed. */
export function csmsClientV21(endpoint: RpcEndpoint): CsmsClientV21 {
  return new TypedRpcClient(endpoint);
}
