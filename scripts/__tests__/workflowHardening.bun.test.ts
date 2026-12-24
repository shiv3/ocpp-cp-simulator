import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Two rules for the workflow files: every workflow states the token scopes it
// runs with (otherwise it gets the repository default, which can be
// read-write), and a `run:` script never splices in a value a person typed or
// an event carried (`inputs.*`, `github.event.*`, `github.head_ref`): those go
// through `env:` and reach the shell as variables.
const REPO_ROOT = join(import.meta.dir, "..", "..");
const DIR = join(REPO_ROOT, ".github/workflows");
const workflows = readdirSync(DIR)
  .filter((name) => /\.ya?ml$/.test(name))
  .map((name) => ({ name, text: readFileSync(join(DIR, name), "utf8") }));

/** The lines of every `run:` script, block or inline. */
function runScripts(text: string): string[] {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*)(?:- )?run:\s*(.*)$/.exec(lines[i]);
    if (!m) continue;
    const rest = m[2].trim();
    if (rest !== "|" && rest !== ">" && !/^[|>][-+]?$/.test(rest)) {
      out.push(rest);
      continue;
    }
    const indent = m[1].length;
    for (i++; i < lines.length; i++) {
      const line = lines[i];
      if (line.trim() !== "" && line.search(/\S/) <= indent) {
        i--;
        break;
      }
      out.push(line);
    }
  }
  return out;
}

const UNTRUSTED = /\$\{\{\s*(inputs\.|github\.event\.|github\.head_ref)/;

describe("workflow hardening", () => {
  it("finds the workflows", () => {
    expect(workflows.length).toBeGreaterThan(0);
  });

  it.each(workflows.map((w) => [w.name, w.text]))(
    "%s sets top-level token permissions",
    (_name, text) => {
      expect(text).toMatch(/^permissions:/m);
    },
  );

  it.each(workflows.map((w) => [w.name, w.text]))(
    "%s keeps untrusted values out of run scripts",
    (_name, text) => {
      expect(runScripts(text).filter((line) => UNTRUSTED.test(line))).toEqual(
        [],
      );
    },
  );

  it("the run-script reader sees block and inline scripts", () => {
    const sample = [
      "steps:",
      "  - run: echo ${{ inputs.a }}",
      "  - name: x",
      "    run: |",
      '      echo "${{ github.event.issue.title }}"',
      "    env:",
      "      A: ${{ inputs.b }}",
    ].join("\n");
    expect(runScripts(sample).filter((l) => UNTRUSTED.test(l))).toHaveLength(2);
  });
});
