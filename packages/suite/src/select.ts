import type { SuiteOcppVersion, TemplateInfo } from "./driver";

/** The short version label templates carry in `ocppVersions`. */
export function versionLabel(version: string): string {
  switch (version) {
    case "OCPP-1.6J":
      return "1.6";
    case "OCPP-2.0.1":
      return "2.0.1";
    case "OCPP-2.1":
      return "2.1";
    // Not a suite version (a single scenario report of any station).
    default:
      return version.replace(/^OCPP-/, "");
  }
}

/** The id prefix of the bundled self-test set of a version; 2.1 has none. */
export function defaultPrefix(version: SuiteOcppVersion): string | null {
  switch (version) {
    case "OCPP-1.6J":
      return "cert16-";
    case "OCPP-2.0.1":
      return "cert201-";
    case "OCPP-2.1":
      return null;
  }
}

/**
 * Whether one `--select` value matches a template id. `=<id>` is the whole id,
 * a value with `*` (any run) or `?` (one character) is a glob over the whole
 * id, anything else is a substring.
 */
export function matchesSelect(id: string, value: string): boolean {
  if (value.startsWith("=")) return id === value.slice(1);
  if (/[*?]/.test(value)) {
    const source = Array.from(value, (c) =>
      c === "*"
        ? ".*"
        : c === "?"
          ? "."
          : c.replace(/[\\^$.+(){}|[\]]/g, "\\$&"),
    ).join("");
    return new RegExp(`^${source}$`, "s").test(id);
  }
  return id.includes(value);
}

export interface SelectionOptions {
  readonly version: SuiteOcppVersion;
  /**
   * Keep templates matching any of these: a substring of the id, `=<id>` for
   * the whole id, or a `*` / `?` glob over the whole id.
   */
  readonly select?: readonly string[];
  /** Keep templates carrying every one of these tags. */
  readonly tags?: readonly string[];
  /**
   * Drop templates matching any of these, with the rules of `select`. Applied
   * last, to the default set as well as to a `select` / `tags` result.
   */
  readonly exclude?: readonly string[];
}

/**
 * The templates of a run, in catalogue order. The template must be written for
 * the version. Without `select` and `tags` the default set applies (the
 * `cert16-` / `cert201-` ids); with either, the filters apply to every
 * template of the version, so an opt-in set such as `--tag rpc` is reachable.
 * `exclude` then removes templates from whichever set that gave.
 */
export function selectTemplates(
  templates: readonly TemplateInfo[],
  options: SelectionOptions,
): TemplateInfo[] {
  const label = versionLabel(options.version);
  const select = options.select ?? [];
  const tags = options.tags ?? [];
  const prefix = defaultPrefix(options.version);
  const exclude = options.exclude ?? [];
  const filtered = select.length > 0 || tags.length > 0;
  return templates.filter((t) => {
    if (!t.ocppVersions.includes(label)) return false;
    if (exclude.some((x) => matchesSelect(t.id, x))) return false;
    if (!filtered) return prefix !== null && t.id.startsWith(prefix);
    if (select.length > 0 && !select.some((s) => matchesSelect(t.id, s))) {
      return false;
    }
    return tags.every((tag) => t.tags?.includes(tag) === true);
  });
}

/**
 * The filter values that match nothing among the templates written for the
 * version: a typo in `--select`, `--tag` or `--exclude` must not turn into an empty or
 * smaller run that ends green.
 */
export function unmatchedFilters(
  templates: readonly TemplateInfo[],
  options: SelectionOptions,
): string[] {
  const label = versionLabel(options.version);
  const ofVersion = templates.filter((t) => t.ocppVersions.includes(label));
  const out: string[] = [];
  for (const s of options.select ?? []) {
    if (s === "" || !ofVersion.some((t) => matchesSelect(t.id, s))) {
      out.push(`--select ${JSON.stringify(s)}`);
    }
  }
  for (const tag of options.tags ?? []) {
    if (tag === "" || !ofVersion.some((t) => t.tags?.includes(tag) === true)) {
      out.push(`--tag ${JSON.stringify(tag)}`);
    }
  }
  for (const x of options.exclude ?? []) {
    if (x === "" || !ofVersion.some((t) => matchesSelect(t.id, x))) {
      out.push(`--exclude ${JSON.stringify(x)}`);
    }
  }
  return out;
}
