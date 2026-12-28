// ocppSchemaFiles.ts imports the SDK's schema notice as text (`with { type:
// "text" }`, Bun; `?raw` under vitest, see vite.config.ts).
declare module "@open-ocpp-stack/ocpp-ts/schemas/NOTICE.md" {
  const text: string;
  export default text;
}
