import type { SuiteOcppVersion, TemplateInfo } from "./driver";
import {
  defaultPrefix,
  selectTemplates,
  unmatchedFilters,
  versionLabel,
} from "./select";

const ALL_VERSIONS: readonly SuiteOcppVersion[] = [
  "OCPP-1.6J",
  "OCPP-2.0.1",
  "OCPP-2.1",
];

export interface ListOptions {
  /** One version, or every version when absent. */
  readonly version?: SuiteOcppVersion;
  /** `--select`: same matching as `suite run`. */
  readonly select?: readonly string[];
  /** `--tag`: same matching as `suite run`. */
  readonly tags?: readonly string[];
}

/** One template as `suite list` reports it. */
export interface ListedTemplate {
  readonly id: string;
  readonly name?: string;
  /** "1.6", "2.0.1", "2.1". */
  readonly ocppVersions: readonly string[];
  readonly tags: readonly string[];
  /** Hook names a profile must define; null when the driver cannot tell. */
  readonly hooks: readonly string[] | null;
  /** Profile keys the template reads; null when the driver cannot tell. */
  readonly profileKeys: readonly string[] | null;
  readonly specRefs: readonly string[];
  /** Versions whose run without filters includes the template. */
  readonly defaultSetOf: readonly string[];
}

export type ListResult =
  | { readonly ok: true; readonly templates: ListedTemplate[] }
  | { readonly ok: false; readonly message: string };

/**
 * The templates `suite list` prints. With a version, the selection is the one
 * `suite run` makes for it (default set, or `select` / `tags` over every
 * template of the version); a filter value that matches nothing is an error,
 * as in a run. Without a version the selections of all versions are united,
 * and a value is unmatched only when no version has a match. Without filters
 * every template of the version is listed (not only the default set);
 * `defaultSetOf` says which versions run it by default.
 */
export function listTemplateInfos(
  all: readonly TemplateInfo[],
  options: ListOptions = {},
): ListResult {
  const versions = options.version ? [options.version] : ALL_VERSIONS;
  const select = options.select ?? [];
  const tags = options.tags ?? [];
  const filtered = select.length > 0 || tags.length > 0;

  const unmatched = versions
    .map((version) => unmatchedFilters(all, { version, select, tags }))
    .reduce((a, b) => a.filter((x) => b.includes(x)));
  if (unmatched.length > 0) {
    return {
      ok: false,
      message: `${unmatched.join(", ")} matches no template${
        options.version ? ` written for ${options.version}` : ""
      }`,
    };
  }

  const keep = new Set<string>();
  for (const version of versions) {
    const label = versionLabel(version);
    const picked = filtered
      ? selectTemplates(all, { version, select, tags })
      : all.filter((t) => t.ocppVersions.includes(label));
    for (const t of picked) keep.add(t.id);
  }
  const templates = all
    .filter((t) => keep.has(t.id))
    .map((t) => ({
      id: t.id,
      ...(t.name === undefined ? {} : { name: t.name }),
      ocppVersions: t.ocppVersions,
      tags: t.tags ?? [],
      hooks: t.needs?.hooks ?? null,
      profileKeys: t.needs?.profileKeys ?? null,
      specRefs: t.specRefs ?? [],
      defaultSetOf: ALL_VERSIONS.filter((v) => {
        const prefix = defaultPrefix(v);
        return (
          prefix !== null &&
          t.id.startsWith(prefix) &&
          t.ocppVersions.includes(versionLabel(v))
        );
      }).map(versionLabel),
    }));
  return { ok: true, templates };
}
