/**
 * Text from a CSMS reaches the terminal only through `escapeControl`: control
 * characters (ANSI escape sequences, carriage returns) and line breaks become
 * visible escapes, so a CSMS cannot repaint the screen, forge a `PASS` line or
 * start a line with a workflow command such as `::error::`.
 */
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/g;

const NAMED: Readonly<Record<string, string>> = {
  "\n": "\\n",
  "\r": "\\r",
  "\t": "\\t",
};

export function escapeControl(text: string): string {
  return text.replace(CONTROL, (c) => {
    const named = NAMED[c];
    if (named) return named;
    const code = c.charCodeAt(0);
    return code > 0xff
      ? `\\u${code.toString(16).padStart(4, "0")}`
      : `\\x${code.toString(16).padStart(2, "0")}`;
  });
}
