import { describe, expect, it } from "bun:test";
import { formatResultLine, toJsonReport } from "../format";
import { toHtml } from "../html";
import { toJunit } from "../junit";
import { toMarkdown } from "../markdown";
import { runSuite } from "../runSuite";
import { failed, fakeDriver, run, template } from "./fakeDriver";

const hostile = `<b>"x"</b>\u001b[31m | [l](http://x)`;
const base = { version: "OCPP-1.6J", csms: "ws://csms.example/ocpp" } as const;
const fast = { gate: { sleep: async () => undefined } };

async function sample() {
  const { driver } = fakeDriver({
    templates: [
      template("cert16-bad", { specRefs: ["1.6:4.2", hostile] }),
      template("cert16-ok", { specRefs: ["1.6:4.6"] }),
      template("cert16-none"),
    ],
    runs: {
      "cert16-bad": run("FAIL", { assertions: [failed("a1")] }),
    },
  });
  return runSuite({ ...base, driver, ...fast });
}

describe("specRefs next to results (#1170)", () => {
  it("the result carries the template's specRefs, none when it has none", async () => {
    const result = await sample();
    expect(result.results[0]?.specRefs).toEqual(["1.6:4.2", hostile]);
    expect(result.results[2]?.specRefs).toBeUndefined();
  });

  it("terminal: shown for a failure, not for a PASS, control characters escaped", async () => {
    const result = await sample();
    const text = formatResultLine(result.results[0]!);
    expect(text).toContain("requirements: 1.6:4.2, ");
    expect(text).not.toContain("\u001b");
    expect(formatResultLine(result.results[1]!)).not.toContain("requirements");
  });

  it("JSON: an additive key, absent without refs", async () => {
    const report = toJsonReport(await sample()) as {
      results: Array<Record<string, unknown>>;
    };
    expect(report.results[0]?.specRefs).toEqual(["1.6:4.2", hostile]);
    expect("specRefs" in report.results[2]!).toBe(false);
  });

  it("JUnit and HTML escape the ids", async () => {
    const result = await sample();
    const xml = toJunit(result);
    expect(xml).toContain("requirements: 1.6:4.2, ");
    expect(xml).not.toContain("<b>");
    const html = toHtml(result);
    expect(html).toContain("<code>1.6:4.2</code>");
    expect(html).not.toContain("<b>");
  });

  it("Markdown: a column, escaped", async () => {
    const md = toMarkdown(await sample());
    expect(md).toContain("| Template | Reason | Requirements |");
    expect(md).not.toContain("<b>");
    expect(md).not.toContain("[l](http");
  });
});
