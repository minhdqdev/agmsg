import { Writable } from "node:stream";
import type { Pool } from "pg";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { testConfig } from "./helpers/config.js";

async function loggedAddress(trustProxy: string | null): Promise<string> {
  const lines: string[] = [];
  const logStream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  const app = createApp({} as Pool, testConfig({ logLevel: "info", trustProxy }), { logStream });
  await app.inject({
    url: "/nope",
    remoteAddress: "10.244.1.2",
    headers: { "x-forwarded-for": "198.51.100.9, 203.0.113.7, 127.0.0.1, 192.168.1.200" },
  });
  await app.close();
  const line = lines.map((l) => JSON.parse(l)).find((entry) => entry.req);
  return line.req.remoteAddress;
}

describe("AGMSG_TRUST_PROXY", () => {
  it("ignores forwarded addresses by default", async () => {
    expect(await loggedAddress(null)).toBe("10.244.1.2");
  });

  it("takes the first address no trusted proxy added", async () => {
    expect(await loggedAddress("127.0.0.1,192.168.1.200,10.244.0.0/16")).toBe("203.0.113.7");
  });
});
