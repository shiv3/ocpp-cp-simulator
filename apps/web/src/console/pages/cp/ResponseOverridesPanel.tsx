import React, { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useDataContext } from "@/data/providers/DataProvider";
import {
  getInboundAnswerCatalog,
  type InboundAnswerCatalog,
} from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/inboundAnswerCatalog";
import EmptyState from "../../components/EmptyState";
import ArmedOverridesList, {
  type ArmedOverrideRow,
} from "./ArmedOverridesList";
import ResponseOverrideFormFields from "./ResponseOverrideFormFields";
import { useArmedOverrides, armedOverrides } from "./armedOverridesStore";
import {
  ANSWER_KINDS,
  buildOverrideRequest,
  describeAnswer,
  type OverrideFormState,
} from "./responseOverrides";

export interface ResponseOverridesPanelProps {
  cpId: string;
  /** The CP's OCPP version; undefined while it is not known yet. */
  ocppVersion: string | undefined;
}

const pretty = (value: unknown) => JSON.stringify(value, null, 2);

/** The form for `action` with its own status list and default CALLRESULT;
 *  the answer kind, delay and repeat carry over from `previous`. */
function formFor(
  catalog: InboundAnswerCatalog,
  action: string,
  previous?: OverrideFormState,
): OverrideFormState {
  const statuses = catalog.statuses(action);
  const keepStatus =
    previous !== undefined && statuses.includes(previous.status);
  const kind =
    previous === undefined
      ? statuses.length > 0
        ? "status"
        : "callResult"
      : previous.kind === "status" && statuses.length === 0
        ? "callResult"
        : previous.kind;
  return {
    action,
    kind,
    status: keepStatus ? previous.status : (statuses[0] ?? ""),
    payloadText: pretty(catalog.defaultAnswer(action)),
    errorCode: previous?.errorCode ?? "NotSupported",
    errorDescription: previous?.errorDescription ?? "",
    delayText: previous?.delayText ?? "",
    repeat: previous?.repeat ?? "once",
    timesText: previous?.timesText ?? "2",
  };
}

/**
 * Inbound answers (NEED-02): arm what the station answers the next
 * CSMS-initiated CALL of an action with, see what this console armed, remove
 * one or clear them all. Uses `chargePointService.setResponseOverride` and
 * `clearResponseOverrides`, the `set_response_override` /
 * `clear_response_overrides` control-plane methods in Remote mode and the
 * local charge point in Local mode.
 */
const ResponseOverridesPanel: React.FC<ResponseOverridesPanelProps> = ({
  cpId,
  ocppVersion,
}) => {
  const { t } = useTranslation();
  const catalog = ocppVersion ? getInboundAnswerCatalog(ocppVersion) : null;
  if (!ocppVersion) {
    return (
      <EmptyState
        title={t("cpPanels.expert.versionUnknown")}
        hint={t("cpPanels.expert.versionUnknownHint")}
      />
    );
  }
  if (!catalog) {
    return (
      <EmptyState
        title={t("cpPanels.overrides.soapTitle")}
        hint={t("cpPanels.overrides.soapHint", { version: ocppVersion })}
      />
    );
  }
  return (
    <OverridesBody
      key={ocppVersion}
      cpId={cpId}
      ocppVersion={ocppVersion}
      catalog={catalog}
    />
  );
};

const OverridesBody: React.FC<{
  cpId: string;
  ocppVersion: string;
  catalog: InboundAnswerCatalog;
}> = ({ cpId, ocppVersion, catalog }) => {
  const { t } = useTranslation();
  const { chargePointService } = useDataContext();
  const armed = useArmedOverrides(chargePointService, cpId);
  const [form, setForm] = useState<OverrideFormState>(() =>
    formFor(
      catalog,
      catalog.actions.find((a) => catalog.statuses(a).length > 0) ??
        catalog.actions[0] ??
        "",
    ),
  );
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const built = useMemo(() => buildOverrideRequest(form), [form]);
  const problem =
    "problemKey" in built ? t(built.problemKey, built.values ?? {}) : null;

  const run = async (work: () => Promise<string>) => {
    setBusy(true);
    setFailure(null);
    setNotice(null);
    try {
      setNotice(await work());
    } catch (err) {
      setFailure(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleArm = () => {
    if (!("request" in built)) return;
    const { request } = built;
    void run(async () => {
      await chargePointService.setResponseOverride(cpId, request);
      armedOverrides.armed(chargePointService, cpId, request);
      return t("cpPanels.overrides.armedNotice", { action: request.action });
    });
  };

  const handleRemove = (action: string) =>
    void run(async () => {
      await chargePointService.clearResponseOverrides(cpId, action);
      armedOverrides.removed(chargePointService, cpId, action);
      return t("cpPanels.overrides.removedNotice", { action });
    });

  const handleClearAll = () =>
    void run(async () => {
      const count = await chargePointService.clearResponseOverrides(cpId);
      armedOverrides.cleared(chargePointService, cpId);
      return t("cpPanels.overrides.clearedNotice", { count: count ?? 0 });
    });

  const kindLabel = (mode: string | undefined): string => {
    const known = ANSWER_KINDS.find((k) => k.value === (mode ?? "status"));
    return known ? t(known.labelKey) : (mode ?? "");
  };
  const rows: ArmedOverrideRow[] = armed.map((entry) => ({
    action: entry.action,
    kindLabel: kindLabel(entry.request.mode),
    details: describeAnswer(entry.request),
    remaining: entry.remaining,
  }));

  return (
    <div
      data-testid="overrides-panel"
      className="space-y-6 rounded-[10px] border border-cx-border bg-cx-card shadow-[0_1px_2px_rgba(20,20,30,0.05)] dark:shadow-none p-6 text-sm"
    >
      <p className="text-cx-fg2">
        {t("cpPanels.overrides.intro", { version: ocppVersion })}
      </p>

      <form
        aria-label={t("cpPanels.overrides.formTitle")}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          handleArm();
        }}
      >
        <ResponseOverrideFormFields
          value={form}
          onChange={setForm}
          actions={catalog.actions}
          statuses={catalog.statuses(form.action)}
          onActionChange={(action) => setForm(formFor(catalog, action, form))}
          onResetPayload={() =>
            setForm({
              ...form,
              payloadText: pretty(catalog.defaultAnswer(form.action)),
            })
          }
        />
        {problem && (
          <p role="alert" className="text-xs text-cx-amber">
            {problem}
          </p>
        )}
        <Button type="submit" disabled={busy || problem !== null}>
          {t("cpPanels.overrides.arm")}
        </Button>
      </form>

      {failure && (
        <p role="alert" className="text-xs text-cx-rose">
          {failure}
        </p>
      )}
      <p role="status" className="text-xs text-cx-fg2">
        {notice ?? ""}
      </p>

      <ArmedOverridesList
        rows={rows}
        busy={busy}
        onRemove={handleRemove}
        onClearAll={handleClearAll}
      />
    </div>
  );
};

export default ResponseOverridesPanel;
