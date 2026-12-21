import { useTranslation } from "react-i18next";
import React, { useEffect, useId, useState } from "react";

import { type MessageKey } from "../../../i18n";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { defaultPayloadFromSchema } from "@ocpp-cp-simulator/core/cp/infrastructure/transport/codec/defaultPayload";
import {
  defaultFor,
  describeField,
  displayPath,
  errorsByPointer,
  getAt,
  hasAt,
  removeAt,
  setAt,
  toPointer,
  undeclaredKeys,
  unrepresentable,
  type FieldMeta,
  type JsonPath,
  type JsonSchemaNode,
} from "../../lib/expertForm";

/**
 * Form mode of the Expert CALL panel (#1084). A view over the payload JSON:
 * every control edits ONE path of the parsed payload (`setAt` / `removeAt`),
 * so fields the schema does not know, `customData` and deliberately invalid
 * values stay exactly as they are. What a control cannot show is printed
 * read-only with the reason; it is never coerced or dropped.
 */
export interface ExpertPayloadFormProps {
  /** The action's request schema (the root: it owns the definitions). */
  schema: JsonSchemaNode;
  payload: Record<string, unknown>;
  /** The codec's warning for this payload, null when it is schema-valid. */
  warning: string | null;
  onChange: (next: Record<string, unknown>) => void;
}

interface Ctx {
  root: JsonSchemaNode;
  payload: Record<string, unknown>;
  errors: Map<string, string[]>;
  baseId: string;
  set: (path: JsonPath, next: unknown) => void;
  remove: (path: JsonPath) => void;
}

const selectClass =
  "h-9 w-full rounded-[7px] border border-cx-border bg-cx-card px-2 text-[13px] text-cx-fg hover:border-cx-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cx-accent";

const idFor = (ctx: Ctx, path: JsonPath) =>
  `${ctx.baseId}-${toPointer(path).replace(/[^A-Za-z0-9_-]/g, "_") || "root"}`;

const ExpertPayloadForm: React.FC<ExpertPayloadFormProps> = ({
  schema,
  payload,
  warning,
  onChange,
}) => {
  const baseId = useId();
  const errors = React.useMemo(() => errorsByPointer(warning), [warning]);
  const ctx: Ctx = {
    root: schema,
    payload,
    errors,
    baseId,
    set: (path, next) =>
      onChange(setAt(payload, path, next) as Record<string, unknown>),
    remove: (path) =>
      onChange(removeAt(payload, path) as Record<string, unknown>),
  };
  return (
    <div className="space-y-3" data-testid="expert-form">
      <ObjectBody ctx={ctx} schema={schema} path={[]} />
    </div>
  );
};

// ----------------------------------------------------------------- objects

const ObjectBody: React.FC<{
  ctx: Ctx;
  schema: JsonSchemaNode;
  path: JsonPath;
}> = ({ ctx, schema, path }) => {
  const { t } = useTranslation();
  const meta = describeField(ctx.root, schema);
  const value = getAt(ctx.payload, path);
  const record =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const extra = undeclaredKeys(meta, record);
  const own = ctx.errors.get(toPointer(path));
  // Optional fields that are not in the payload collapse into one row of
  // "+ name" buttons, so a 2.x message does not become a wall of empty rows.
  const props = meta.properties ?? [];
  const shownProps = props.filter(
    (p) => p.required || hasAt(ctx.payload, [...path, p.name]),
  );
  const absentOptional = props.filter((p) => !shownProps.includes(p));
  return (
    <div className="space-y-2">
      <Messages messages={own} />
      {props.length === 0 && extra.length === 0 && (
        <p className="text-xs text-cx-muted">
          {t("cpPanels.expert.form.noFields")}
        </p>
      )}
      {shownProps.map((prop) => (
        <Row
          key={prop.name}
          ctx={ctx}
          path={[...path, prop.name]}
          label={prop.name}
          required={prop.required}
          schema={prop.schema}
        />
      ))}
      {absentOptional.length > 0 && (
        <div
          role="group"
          aria-label={t("cpPanels.expert.form.optionalFields")}
          className="flex flex-wrap items-center gap-1.5 pt-1"
        >
          <span className="text-[11px] text-cx-muted">
            {t("cpPanels.expert.form.optionalFields")}
          </span>
          {absentOptional.map((prop) => {
            const propPath = [...path, prop.name];
            const desc = describeField(ctx.root, prop.schema).description;
            return (
              <Button
                key={prop.name}
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 font-mono text-[11px]"
                title={desc}
                aria-label={t("cpPanels.expert.form.add", {
                  name: displayPath(propPath),
                })}
                onClick={() =>
                  ctx.set(
                    propPath,
                    defaultFor(ctx.root, prop.schema, defaultPayloadFromSchema),
                  )
                }
              >
                + {prop.name}
              </Button>
            );
          })}
        </div>
      )}
      {extra.map((key) => (
        <UndeclaredRow
          key={key}
          ctx={ctx}
          path={[...path, key]}
          value={record[key]}
        />
      ))}
    </div>
  );
};

// ------------------------------------------------------------ one property

const Row: React.FC<{
  ctx: Ctx;
  path: JsonPath;
  label: string;
  required: boolean;
  schema: JsonSchemaNode;
}> = ({ ctx, path, label, required, schema }) => {
  const { t } = useTranslation();
  const meta = describeField(ctx.root, schema);
  const present = hasAt(ctx.payload, path);
  const value = getAt(ctx.payload, path);
  const id = idFor(ctx, path);
  const shown = displayPath(path);
  const nested = present && (meta.kind === "object" || meta.kind === "array");
  const bad = present ? unrepresentable(meta, value) : null;
  const hint = constraintHint(meta, (k, o) => t(k as MessageKey, o ?? {}));

  const header = (
    <div className="min-w-0">
      <label htmlFor={id} className="text-xs font-semibold text-cx-fg">
        {label}
        {required && (
          <span
            className="text-cx-rose"
            title={t("cpPanels.expert.form.required")}
          >
            {" "}
            *
            <span className="sr-only">
              {t("cpPanels.expert.form.required")}
            </span>
          </span>
        )}
      </label>
      {path.length > 1 && (
        <div className="font-mono text-[11px] text-cx-faint">{shown}</div>
      )}
      {meta.description && (
        <p
          className="line-clamp-2 text-[11px] text-cx-muted"
          title={meta.description}
        >
          {meta.description}
        </p>
      )}
      {hint && <p className="text-[11px] text-cx-muted">{hint}</p>}
    </div>
  );

  const action = present ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={t("cpPanels.expert.form.remove", { name: shown })}
      onClick={() => ctx.remove(path)}
    >
      {t("cpPanels.expert.form.removeShort")}
    </Button>
  ) : (
    <Button
      type="button"
      variant="outline"
      size="sm"
      aria-label={t("cpPanels.expert.form.add", { name: shown })}
      onClick={() =>
        ctx.set(path, defaultFor(ctx.root, schema, defaultPayloadFromSchema))
      }
    >
      {t("cpPanels.expert.form.addShort")}
    </Button>
  );

  const own = ctx.errors.get(toPointer(path));
  return (
    <div
      data-path={shown}
      role={nested ? "group" : undefined}
      aria-label={nested ? shown : undefined}
      className={
        nested
          ? "space-y-2 rounded-md border border-cx-border p-3"
          : "grid grid-cols-[minmax(0,16rem)_minmax(0,1fr)_auto] items-start gap-3"
      }
    >
      {nested ? (
        <div className="flex items-start justify-between gap-3">
          {header}
          {action}
        </div>
      ) : (
        <>
          {header}
          <div className="min-w-0">
            {present ? (
              bad ? (
                <ReadOnlyValue value={value} reason={bad} />
              ) : (
                <Control
                  ctx={ctx}
                  id={id}
                  schema={schema}
                  meta={meta}
                  path={path}
                  value={value}
                />
              )
            ) : (
              <p className="py-1.5 text-xs text-cx-muted">
                {t("cpPanels.expert.form.missingRequired")}
              </p>
            )}
            <Messages messages={own} />
          </div>
          {action}
        </>
      )}
      {nested &&
        (bad ? (
          <ReadOnlyValue value={value} reason={bad} />
        ) : (
          <Control
            ctx={ctx}
            id={id}
            schema={schema}
            meta={meta}
            path={path}
            value={value}
          />
        ))}
      {nested && <Messages messages={own} />}
    </div>
  );
};

const UndeclaredRow: React.FC<{
  ctx: Ctx;
  path: JsonPath;
  value: unknown;
}> = ({ ctx, path, value }) => {
  const { t } = useTranslation();
  const shown = displayPath(path);
  return (
    <div
      data-path={shown}
      className="grid grid-cols-[minmax(0,16rem)_minmax(0,1fr)_auto] items-start gap-3"
    >
      <div className="min-w-0">
        <div className="text-xs font-semibold text-cx-fg">
          {path[path.length - 1]}
        </div>
        <div className="font-mono text-[11px] text-cx-faint">{shown}</div>
      </div>
      <ReadOnlyValue value={value} reason={{ reason: "undeclared" }} />
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label={t("cpPanels.expert.form.remove", { name: shown })}
        onClick={() => ctx.remove(path)}
      >
        {t("cpPanels.expert.form.removeShort")}
      </Button>
    </div>
  );
};

// ---------------------------------------------------------------- controls

const Control: React.FC<{
  ctx: Ctx;
  id: string;
  schema: JsonSchemaNode;
  meta: FieldMeta;
  path: JsonPath;
  value: unknown;
}> = ({ ctx, id, schema, meta, path, value }) => {
  const { t } = useTranslation();
  const shown = displayPath(path);
  switch (meta.kind) {
    case "object":
      return <ObjectBody ctx={ctx} schema={schema} path={path} />;
    case "array":
      return <ArrayBody ctx={ctx} meta={meta} path={path} />;
    case "enum": {
      const values = meta.enumValues ?? [];
      return (
        <select
          id={id}
          className={selectClass}
          value={String(values.findIndex((v) => Object.is(v, value)))}
          onChange={(e) => ctx.set(path, values[Number(e.target.value)])}
        >
          {values.map((v, i) => (
            <option key={i} value={i}>
              {String(v)}
            </option>
          ))}
        </select>
      );
    }
    case "boolean":
      return (
        <input
          id={id}
          type="checkbox"
          className="mt-2"
          checked={value === true}
          onChange={(e) => ctx.set(path, e.target.checked)}
        />
      );
    case "integer":
    case "number":
      return (
        <NumberControl
          id={id}
          value={value as number}
          onCommit={(n) => ctx.set(path, n)}
        />
      );
    case "date-time":
      return (
        <div className="flex gap-2">
          <Input
            id={id}
            value={value as string}
            spellCheck={false}
            className="font-mono text-xs"
            onChange={(e) => ctx.set(path, e.target.value)}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={t("cpPanels.expert.form.nowFor", { name: shown })}
            onClick={() => ctx.set(path, new Date().toISOString())}
          >
            {t("cpPanels.expert.form.now")}
          </Button>
        </div>
      );
    case "string":
      return (
        <Input
          id={id}
          value={value as string}
          spellCheck={false}
          onChange={(e) => ctx.set(path, e.target.value)}
        />
      );
    default:
      return null;
  }
};

/** A number field keeps what you type; the payload changes only while the
 *  text is a number, so a half-typed "-" or "1e" never rewrites it. */
const NumberControl: React.FC<{
  id: string;
  value: number;
  onCommit: (n: number) => void;
}> = ({ id, value, onCommit }) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(String(value));
  useEffect(() => {
    setDraft((d) =>
      d.trim() !== "" && Number(d) === value ? d : String(value),
    );
  }, [value]);
  const n = Number(draft);
  const valid = draft.trim() !== "" && Number.isFinite(n);
  return (
    <div>
      <Input
        id={id}
        inputMode="decimal"
        value={draft}
        aria-invalid={!valid}
        aria-describedby={valid ? undefined : `${id}-nan`}
        className="font-mono text-xs"
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          const parsed = Number(text);
          if (text.trim() !== "" && Number.isFinite(parsed)) onCommit(parsed);
        }}
      />
      {!valid && (
        <p id={`${id}-nan`} className="mt-1 text-xs text-cx-amber">
          {t("cpPanels.expert.form.notANumber")}
        </p>
      )}
    </div>
  );
};

const ArrayBody: React.FC<{
  ctx: Ctx;
  meta: FieldMeta;
  path: JsonPath;
}> = ({ ctx, meta, path }) => {
  const { t } = useTranslation();
  const list = getAt(ctx.payload, path) as unknown[];
  const items = meta.items;
  const shown = displayPath(path);
  return (
    <div className="space-y-2">
      {list.length === 0 && (
        <p className="text-xs text-cx-muted">
          {t("cpPanels.expert.form.noItems")}
        </p>
      )}
      {list.map((_, index) => (
        <Row
          key={index}
          ctx={ctx}
          path={[...path, index]}
          label={`#${index + 1}`}
          required={false}
          schema={items ?? {}}
        />
      ))}
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={!items}
        aria-label={t("cpPanels.expert.form.addItem", { name: shown })}
        onClick={() =>
          items &&
          ctx.set(
            [...path, list.length],
            defaultFor(ctx.root, items, defaultPayloadFromSchema),
          )
        }
      >
        {t("cpPanels.expert.form.addItemShort")}
      </Button>
    </div>
  );
};

// ----------------------------------------------------------------- helpers

type Reason = ReturnType<typeof unrepresentable> | { reason: "undeclared" };

const ReadOnlyValue: React.FC<{
  value: unknown;
  reason: NonNullable<Reason>;
}> = ({ value, reason }) => {
  const { t } = useTranslation();
  const why =
    reason.reason === "wrongType"
      ? t("cpPanels.expert.form.reason.wrongType", {
          expected: reason.expected,
          actual: reason.actual,
        })
      : t(`cpPanels.expert.form.reason.${reason.reason}` as MessageKey);
  return (
    <div className="min-w-0">
      <pre className="overflow-x-auto rounded bg-cx-sub p-2 font-mono text-xs">
        {JSON.stringify(value, null, 2)}
      </pre>
      <p className="mt-1 text-[11px] text-cx-muted">{why}</p>
    </div>
  );
};

const Messages: React.FC<{ messages: string[] | undefined }> = ({
  messages,
}) =>
  messages && messages.length > 0 ? (
    <ul className="mt-1 space-y-0.5 text-xs text-cx-amber">
      {messages.map((m, i) => (
        <li key={i}>{m}</li>
      ))}
    </ul>
  ) : null;

/** "0 to 36 characters", "at least 1 item", ...: only what the schema says. */
function constraintHint(
  meta: FieldMeta,
  tt: (key: string, options?: Record<string, unknown>) => string,
): string {
  const out: string[] = [];
  const range = (
    lo: number | undefined,
    hi: number | undefined,
    keys: [string, string, string],
  ) => {
    if (lo !== undefined && hi !== undefined) {
      out.push(tt(keys[0], { min: lo, max: hi }));
    } else if (lo !== undefined) out.push(tt(keys[1], { min: lo }));
    else if (hi !== undefined) out.push(tt(keys[2], { max: hi }));
  };
  const base = "cpPanels.expert.form.hint.";
  if (meta.kind === "integer" || meta.kind === "number") {
    range(meta.minimum, meta.maximum, [
      `${base}range`,
      `${base}min`,
      `${base}max`,
    ]);
    if (meta.multipleOf !== undefined) {
      out.push(tt(`${base}multipleOf`, { value: meta.multipleOf }));
    }
  } else if (meta.kind === "string" || meta.kind === "date-time") {
    range(meta.minLength, meta.maxLength, [
      `${base}lengthRange`,
      `${base}minLength`,
      `${base}maxLength`,
    ]);
  } else if (meta.kind === "array") {
    range(meta.minItems, meta.maxItems, [
      `${base}itemsRange`,
      `${base}minItems`,
      `${base}maxItems`,
    ]);
  }
  return out.join(", ");
}

export default ExpertPayloadForm;
