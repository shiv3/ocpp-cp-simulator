import type {
  CallAction,
  RequestOf,
  ResponseOf,
} from "@open-ocpp-stack/ocpp-ts/model";
import type { OCPPErrorCode } from "../../../domain/types/OcppTypes";

// The payloads of the 1.6 message handler, from the SDK's model (lot 9d,
// #1750): they were the generated `ActionsV16` maps of packages/ocpp.

export type OcppMessagePayload =
  | OcppMessageRequestPayload
  | OcppMessageResponsePayload
  | OcppMessageErrorPayload;

type StationCallV16 = CallAction<"1.6", "station" | "local-controller">;
type CsmsCallV16 = CallAction<"1.6", "csms">;

/** A request the station sends on OCPP 1.6, any action. */
export type OcppMessageRequestPayload = {
  [A in StationCallV16]: RequestOf<"1.6", A>;
}[StationCallV16];

/** A response the station gives on OCPP 1.6, to any CSMS action. */
export type OcppMessageResponsePayload = {
  [A in CsmsCallV16]: ResponseOf<"1.6", A>;
}[CsmsCallV16];

export type OcppMessageErrorPayload = {
  readonly errorCode: OCPPErrorCode;
  readonly errorDescription: string;
  readonly errorDetails?: object;
};
