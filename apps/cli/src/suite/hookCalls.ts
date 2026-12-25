import { fillIdTokenTypes } from "@ocpp-cp-simulator/contracts/transactionVocabulary";
import type {
  ScenarioHookContext,
  ScenarioHooks,
} from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioHooks";
import type { ScenarioDefinition } from "@ocpp-cp-simulator/core/cp/application/scenario/ScenarioTypes";
import { scenarioTemplates } from "@ocpp-cp-simulator/core/utils/scenarioTemplates";
import {
  DEFAULT_HOOKS_TIMEOUT_SECONDS,
  type Profile,
} from "@ocpp-cp-simulator/suite/profile";
import {
  resolveCall,
  tokenOfExample,
  type ExpectedCall,
} from "@ocpp-cp-simulator/suite/hookCall";
import type { HookRunner } from "@ocpp-cp-simulator/suite/hookRunner";
import {
  replaceTokens,
  tokenReplacements,
} from "@ocpp-cp-simulator/suite/tokens";

/** The template's `csmsExpectations.calls`, empty when it has none. */
function callsOf(templateId: string): readonly ExpectedCall[] {
  const template = scenarioTemplates.find((t) => t.id === templateId);
  return (template?.csmsExpectations?.calls ?? []) as readonly ExpectedCall[];
}

/** The tokens of a template and the real token the profile has for each. */
export function tokenMapOf(
  templateId: string,
  profile: Profile | undefined,
): Map<string, string> {
  const template = scenarioTemplates.find((t) => t.id === templateId);
  return tokenReplacements(
    template?.csmsExpectations?.tokens,
    profile?.id_tokens,
  );
}

/**
 * The scenario the suite runs: the template with its id tokens replaced by
 * the profile's, wherever they stand (nodes, assertions, call examples). No
 * profile, or no token for a role: the template as it is.
 */
export function transformFor(
  templateId: string,
  profile: Profile | undefined,
): ((definition: ScenarioDefinition) => ScenarioDefinition) | undefined {
  const map = tokenMapOf(templateId, profile);
  return map.size === 0 ? undefined : (d) => replaceTokens(d, map);
}

/**
 * The hook port of one template run: tells the runner which call the node
 * waits for (the template's own example, placeholders resolved, tokens
 * replaced) and gives the run's wait for a 1.6 transaction id a bound inside
 * `hooks_timeout`.
 */
export function createCallHooks(params: {
  readonly runner: HookRunner;
  readonly profile: Profile;
  readonly templateId: string;
  readonly ocppVersion: string;
  /** For tests. Default `Date.now`. */
  readonly now?: () => number;
}): ScenarioHooks {
  const { runner, profile, templateId, ocppVersion } = params;
  const calls = callsOf(templateId);
  const tokens = tokenMapOf(templateId, profile);
  const hooksMs =
    (profile.hooks_timeout ?? DEFAULT_HOOKS_TIMEOUT_SECONDS) * 1000;
  return {
    // The wait is counted in the hook's own limit; it takes at most half, so
    // the hook always has the other half.
    transactionIdWaitMs: Math.floor(hooksMs / 2),
    run(name: string, context: ScenarioHookContext, signal: AbortSignal) {
      const expected = calls.find((c) => c.node === context.nodeId);
      // A 1.6 transaction id is a whole number: it is the CSMS's answer, and
      // whatever else it sent must not reach a hook, which may put the
      // variable into a JSON body. A 2.x id is a free string; a hook uses
      // $OCPP_CALL_PAYLOAD or builds JSON with `jq --arg`.
      const is16 = /1\.6/.test(ocppVersion);
      const wholeNumber = /^-?\d{1,15}$/.test(context.transactionId);
      const refused = is16 && context.transactionId !== "" && !wholeNumber;
      const transactionId = refused ? "" : context.transactionId;
      const resolved = resolveCall({
        call: expected,
        nodeId: context.nodeId,
        ocppVersion,
        transactionId,
        ...(profile.upload_url === undefined
          ? {}
          : { uploadUrl: profile.upload_url }),
        ...(profile.firmware_url === undefined
          ? {}
          : { firmwareUrl: profile.firmware_url }),
        connectorId: context.connectorId,
        evseId: profile.evse_id ?? context.evseId,
        tokens,
        complete: fillIdTokenTypes,
        now: (params.now ?? Date.now)(),
      });
      const call = refused
        ? {
            ...resolved,
            error:
              "OCPP_TRANSACTION_ID is empty: the CSMS answered StartTransaction with a transaction id that is not a whole number",
          }
        : resolved;
      // OCPP_ID_TOKEN: the running transaction's token, else the one this
      // template's call uses (already the profile's), else the runner's
      // fallback.
      const idToken =
        context.idToken ||
        (expected
          ? tokenOfExample(replaceTokens(expected.example, tokens))
          : "");
      return runner.run(
        name,
        {
          ...context,
          transactionId,
          idToken,
          templateId,
          call,
        },
        signal,
      );
    },
  };
}
