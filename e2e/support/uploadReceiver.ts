/**
 * A receiver for what a CSMS asks the station to upload or download in the suite
 * self-test (`upload_url` / `firmware_url` of e2e/suite/profile.yaml): it accepts
 * a PUT or POST of any size and serves four bytes for a GET. Loopback only.
 *
 *   bun e2e/support/uploadReceiver.ts [port]     # default 9102
 */
const port = Number(process.argv[2] ?? 9102);
const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  async fetch(req) {
    if (req.method === "GET") return new Response("fw00");
    await req.arrayBuffer();
    return new Response("ok");
  },
});
console.log(`upload receiver on http://127.0.0.1:${server.port}`);
