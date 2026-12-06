// Writes openapi.json and a Postman v2.1 collection from the server's route schemas.
// Run after `npm run build`: node scripts/gen-docs.mjs [--check]
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildServer, hashApiKey } from "../dist/index.js";
import { createOtpService } from "@otpkitjs/core";
import { memoryStore } from "@otpkitjs/store-memory";

const out = (name) => fileURLToPath(new URL(`../${name}`, import.meta.url));

const app = await buildServer({
  otp: createOtpService({ store: memoryStore(), providers: {}, secret: "x".repeat(32) }),
  apiKeys: [{ id: "docs", keyHash: hashApiKey("docs") }],
  logger: false,
});
await app.ready();
const spec = app.swagger();
await app.close();

function example(schema) {
  if (!schema) return undefined;
  if (schema.example !== undefined) return schema.example;
  if (schema.examples?.length) return schema.examples[0];
  if (schema.type === "object") return Object.fromEntries(Object.entries(schema.properties ?? {}).map(([k, v]) => [k, example(v)]));
  return { string: "", integer: 0, boolean: false }[schema.type];
}

const items = Object.entries(spec.paths).flatMap(([path, methods]) =>
  Object.entries(methods).map(([method, op]) => {
    const body = op.requestBody?.content?.["application/json"]?.schema;
    const secured = (op.security ?? []).length > 0;
    return {
      name: op.summary ?? `${method.toUpperCase()} ${path}`,
      request: {
        method: method.toUpperCase(),
        header: [
          ...(body ? [{ key: "Content-Type", value: "application/json" }] : []),
          ...(secured ? [{ key: "Authorization", value: "Bearer {{apiKey}}" }] : []),
        ],
        url: {
          raw: `{{baseUrl}}${path.replace(/\{(\w+)\}/g, ":$1")}`,
          host: ["{{baseUrl}}"],
          path: path.split("/").filter(Boolean).map((p) => p.replace(/\{(\w+)\}/g, ":$1")),
        },
        ...(op.description ? { description: op.description } : {}),
        ...(body ? { body: { mode: "raw", raw: JSON.stringify(example(body), null, 2), options: { raw: { language: "json" } } } } : {}),
      },
    };
  }),
);

const collection = {
  info: { name: "otpkit server", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  variable: [
    { key: "baseUrl", value: "http://localhost:3000" },
    { key: "apiKey", value: "" },
  ],
  item: items,
};

const files = {
  "openapi.json": JSON.stringify(spec, null, 2) + "\n",
  "otpkit.postman_collection.json": JSON.stringify(collection, null, 2) + "\n",
};

if (process.argv.includes("--check")) {
  // Fails CI when the committed files are out of date with the route schemas.
  const stale = Object.entries(files).filter(([name, content]) => {
    try {
      return readFileSync(out(name), "utf8") !== content;
    } catch {
      return true;
    }
  });
  if (stale.length) {
    console.error(`Out of date: ${stale.map(([n]) => n).join(", ")}. Run: npm run docs -w @otpkitjs/server`);
    process.exit(1);
  }
} else {
  for (const [name, content] of Object.entries(files)) writeFileSync(out(name), content);
  console.log(`Wrote ${Object.keys(files).join(", ")}`);
}
