import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadAuthTokens, parseAuthTokens } from "../src/auth.js";
import type { Config } from "../src/config.js";

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const TOKEN = "test-token";
const TEAM = "018f3f7e-0000-7000-8000-000000000001";
// 401 and 426 are both answered before a handler touches the database.
const config: Config = {
  databaseUrl: "postgres://unused",
  host: "127.0.0.1",
  port: 0,
  logLevel: "silent",
  retentionMaxLiveMessages: null,
};
const routes = [
  ["GET", "/v1/capabilities"],
  ["GET", "/v1/members"],
  ["GET", "/v1/messages?after=0"],
  ["POST", "/v1/messages"],
  ["POST", "/v1/read-state/sync"],
  ["POST", "/v1/connect"],
  ["GET", "/v1/teams?name=x"],
  ["GET", `/v1/teams/${TEAM}`],
  ["GET", `/v1/teams/${TEAM}/messages?after=0`],
] as const;

describe("bearer authentication", () => {
  const cleanup: Array<() => Promise<unknown>> = [];
  afterEach(async () => {
    for (const close of cleanup.splice(0).reverse()) await close();
  });

  const start = (authTokens: Config["authTokens"]) => {
    const pool = new Pool({ connectionString: config.databaseUrl });
    const app = createApp(pool, { ...config, authTokens: authTokens ?? [] });
    cleanup.push(() => pool.end(), () => app.close());
    return app;
  };

  it.each(routes)("guards %s %s", async (method, url) => {
    const app = start(parseAuthTokens(`ci:${hash(TOKEN)}`));
    for (const authorization of [undefined, "Bearer wrong", `Basic ${TOKEN}`]) {
      const response = await app.inject({
        method, url, headers: authorization ? { authorization } : {},
      });
      expect(response.statusCode).toBe(401);
      expect(response.json().error.code).toBe("unauthenticated");
      expect(response.headers["www-authenticate"]).toBe("Bearer");
      expect(response.headers["agmsg-protocol-version"]).toBe("1");
    }
    // Past authentication, the missing protocol header is the next refusal.
    const accepted = await app.inject({
      method, url, headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(accepted.statusCode).not.toBe(401);
  });

  it("leaves health open", async () => {
    const app = start(parseAuthTokens(`ci:${hash(TOKEN)}`));
    const response = await app.inject({
      method: "GET", url: "/v1/health", headers: { "agmsg-team-id": "malformed" },
    });
    expect(response.statusCode).toBe(400);
  });

  it("asks for nothing when no token is configured", async () => {
    const response = await start([]).inject({ method: "GET", url: "/v1/capabilities" });
    expect(response.statusCode).toBe(426);
  });

  it("reads tokens from the variable and the file together", () => {
    const directory = mkdtempSync(join(tmpdir(), "agmsg-auth-"));
    const file = join(directory, "tokens");
    writeFileSync(file, `# comment\nb:${hash("b")}\n`);
    try {
      expect(loadAuthTokens(`a:${hash("a")}`, file).map((t) => t.label)).toEqual(["a", "b"]);
    } finally {
      rmSync(directory, { recursive: true });
    }
  });

  it("fails closed on an empty or malformed list, without echoing it", () => {
    expect(loadAuthTokens(undefined, undefined)).toEqual([]);
    expect(() => loadAuthTokens("", undefined)).toThrow(/no tokens/u);
    expect(() => loadAuthTokens("# only a comment", undefined)).toThrow(/no tokens/u);
    expect(() => parseAuthTokens("plaintext-secret")).toThrow(/entry 1/u);
    expect(() => parseAuthTokens("plaintext-secret")).not.toThrow(/plaintext-secret/u);
  });
});
