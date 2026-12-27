import { useTranslation } from "react-i18next";
import React, { useId, useState } from "react";
import { ChevronDown, ChevronUp } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  FAULT_ERROR_CODES,
  OCPPStatus,
} from "@ocpp-cp-simulator/core/cp/domain/types/OcppTypes";
import type { HeartbeatView } from "@/data/hooks/useChargePointView";
import { useGlobalTagIds } from "@/data/hooks/useGlobalTagIds";
import { useDataContext } from "@/data/providers/DataProvider";

import { FILTER_SELECT_CLASS } from "../../components/filterStyles";
import { formatRelativeTime } from "../../lib/formatRelativeTime";
import { useNow } from "../../lib/useNow";
import { Group, Hint, Row } from "./controlPrimitives";
import Figure from "./Figure";

/** The statuses connector 0 (the charge point itself) may report. */
const CP_STATUSES = [
  OCPPStatus.Available,
  OCPPStatus.Unavailable,
  OCPPStatus.Faulted,
] as const;

const SELECT_CLASS = cn(FILTER_SELECT_CLASS, "min-w-0 flex-1 text-xs");

type GroupId = "heartbeat" | "authorize" | "status";

export interface ChargePointControlsProps {
  cpId: string;
  connected: boolean;
  heartbeat: HeartbeatView;
}

/**
 * Charge-point-level calls of the classic charge point card, in the
 * connector card's shape: a header with the Heartbeat figure (interval, time
 * to the next one, a bar between heartbeats), Send Heartbeat and a Controls
 * toggle; behind the toggle the Heartbeat, Authorize and Status and faults
 * groups (StatusNotification for connector 0, with an error code when
 * Faulted, §7.6). Each group reports its own failure.
 */
const ChargePointControls: React.FC<ChargePointControlsProps> = ({
  cpId,
  connected,
  heartbeat,
}) => {
  const { t } = useTranslation();
  const { chargePointService } = useDataContext();
  const { tagIds } = useGlobalTagIds();
  // Re-render every second: the countdown and the bar follow the clock.
  const now = useNow(1_000);
  const controlsId = useId();
  const [open, setOpen] = useState(false);
  const [tagIdInput, setTagIdInput] = useState("");
  const [status, setStatus] = useState<OCPPStatus>(OCPPStatus.Available);
  const [errorCode, setErrorCode] = useState("InternalError");
  const [isPending, setIsPending] = useState(false);
  const [errors, setErrors] = useState<Record<GroupId, string | null>>({
    heartbeat: null,
    authorize: null,
    status: null,
  });

  const tagId = tagIds.includes(tagIdInput) ? tagIdInput : (tagIds[0] ?? "");

  const run = async (
    group: GroupId,
    label: string,
    call: () => Promise<void>,
  ) => {
    setIsPending(true);
    setErrors((prev) => ({ ...prev, [group]: null }));
    try {
      await call();
    } catch (err) {
      console.error(`${label} failed on ${cpId}`, err);
      setErrors((prev) => ({
        ...prev,
        [group]: t("cp.common.actionFailed", {
          action: label,
          message: err instanceof Error ? err.message : String(err),
        }),
      }));
    } finally {
      setIsPending(false);
    }
  };

  const sendHeartbeat = () =>
    run("heartbeat", "Heartbeat", () => chargePointService.sendHeartbeat(cpId));

  const sendStatus = () =>
    run("status", "StatusNotification", () =>
      status === OCPPStatus.Faulted
        ? chargePointService.sendStatusNotification(cpId, 0, status, {
            errorCode,
          })
        : chargePointService.sendStatusNotification(cpId, 0, status),
    );

  const disabled = !connected || isPending;

  const { intervalSeconds, lastSentAt } = heartbeat;
  const configured = intervalSeconds > 0;
  const elapsed =
    lastSentAt == null ? null : (now - lastSentAt.getTime()) / 1000;
  const lastSent =
    lastSentAt == null
      ? t("cp.cpControls.notSentYet")
      : t("cp.cpControls.lastSent", {
          time: formatRelativeTime(lastSentAt, now),
        });
  let note: string;
  if (!configured) note = t("cp.cpControls.notConfigured");
  else if (!connected || elapsed == null) note = lastSent;
  else
    note = t("cp.cpControls.nextIn", {
      seconds: Math.max(0, Math.ceil(intervalSeconds - elapsed)),
    });
  const pct =
    configured && elapsed != null ? (elapsed / intervalSeconds) * 100 : 0;

  return (
    <section
      data-testid="charge-point-controls"
      aria-label={t("cp.cpControls.title")}
      className="mb-4 rounded-[10px] border border-cx-border bg-cx-card px-[18px] py-4"
    >
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
        <div className="flex items-baseline gap-2 whitespace-nowrap">
          <b className="text-[15px] font-semibold text-cx-fg">
            {t("cp.cpControls.title")}
          </b>
          <span className="text-[12.5px] text-cx-muted">
            {t("cp.cpControls.connector0")}
          </span>
        </div>
        <dl
          className="m-0 min-w-[180px]"
          title={t("cp.cpControls.heartbeatTitle")}
        >
          <Figure
            label="Heartbeat"
            value={configured ? `${intervalSeconds} s` : "—"}
            note={note}
            bar={
              configured
                ? {
                    // One decimal, so the width is stable between renders.
                    pct: Number(Math.min(100, Math.max(0, pct)).toFixed(1)),
                    className: connected ? "bg-cx-accent" : "bg-cx-fg2",
                  }
                : undefined
            }
          />
        </dl>
        <span className="ml-auto flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={disabled}
            onClick={() => void sendHeartbeat()}
          >
            {t("cp.cpControls.sendHeartbeat")}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-expanded={open}
            aria-controls={controlsId}
            onClick={() => setOpen((v) => !v)}
            className={cn(open && "bg-cx-sub text-cx-fg")}
          >
            {t("cp.cpControls.controls")}
            {open ? (
              <ChevronUp className="h-3.5 w-3.5" />
            ) : (
              <ChevronDown className="h-3.5 w-3.5" />
            )}
          </Button>
        </span>
      </div>
      {/* A failed header Send Heartbeat must not hide in the folded block. */}
      {!open && errors.heartbeat && (
        <p role="alert" className="mt-2 text-xs text-cx-rose">
          {errors.heartbeat}
        </p>
      )}

      <div
        id={controlsId}
        hidden={!open}
        className="mt-3.5 grid grid-cols-[repeat(auto-fit,minmax(250px,1fr))] gap-2.5"
      >
        <Group title="Heartbeat" error={open ? errors.heartbeat : null}>
          <Hint>
            {configured
              ? t("cp.cpControls.every", { seconds: intervalSeconds })
              : t("cp.cpControls.notConfigured")}{" "}
            · {lastSent}
          </Hint>
          <Row>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void sendHeartbeat()}
            >
              {t("cp.cpControls.sendHeartbeat")}
            </Button>
          </Row>
        </Group>

        <Group title="Authorize" error={errors.authorize}>
          <Row>
            <select
              aria-label={t("cp.cpControls.tagToAuthorize")}
              value={tagId}
              onChange={(e) => setTagIdInput(e.target.value)}
              disabled={tagIds.length === 0}
              className={cn(SELECT_CLASS, "disabled:opacity-60")}
            >
              {tagIds.length === 0 ? (
                <option value="">{t("cp.cpControls.noTagIds")}</option>
              ) : (
                tagIds.map((tag) => (
                  <option key={tag} value={tag}>
                    {tag}
                  </option>
                ))
              )}
            </select>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled || !tagId}
              onClick={() =>
                void run("authorize", "Authorize", () =>
                  chargePointService.authorize(cpId, tagId),
                )
              }
            >
              Authorize
            </Button>
          </Row>
          {tagIds.length === 0 && (
            <Hint>{t("cp.cpControls.tagIdsFromSettings")}</Hint>
          )}
        </Group>

        <Group title={t("cp.cpControls.statusAndFaults")} error={errors.status}>
          <Row>
            <select
              aria-label={t("cp.cpControls.statusLabel")}
              value={status}
              onChange={(e) => setStatus(e.target.value as OCPPStatus)}
              className={SELECT_CLASS}
            >
              {CP_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              aria-label={t("cp.cpControls.errorCode")}
              value={errorCode}
              onChange={(e) => setErrorCode(e.target.value)}
              disabled={status !== OCPPStatus.Faulted}
              title={t("cp.cpControls.errorCodeTitle")}
              className={cn(SELECT_CLASS, "disabled:opacity-60")}
            >
              {FAULT_ERROR_CODES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={disabled}
              onClick={() => void sendStatus()}
            >
              {t("cp.cpControls.sendStatus")}
            </Button>
          </Row>
          <Hint>{t("cp.cpControls.statusHint")}</Hint>
        </Group>
      </div>
    </section>
  );
};

export default ChargePointControls;
