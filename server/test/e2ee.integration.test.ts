import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig, type Config } from "../src/config.js";
import { migrate } from "../src/db.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase("AGMSG_REQUIRE_E2EE", () => {
  const schema = `agmsg_test_${randomBytes(8).toString("hex")}`;
  let admin: Pool;
  let pool: Pool;
  let open: ReturnType<typeof createApp>;
  let strict: ReturnType<typeof createApp>;

  const config: Config = {
    databaseUrl: databaseUrl ?? "",
    host: "127.0.0.1",
    port: 8788,
    logLevel: "silent",
    retentionMaxLiveMessages: null,
  };
  const headers = { "content-type": "application/json", "agmsg-protocol-version": "1" };
  const legacy = "0198c200-0000-7000-8000-0000000000c1";
  const sealed = "0198c200-0000-7000-8000-0000000000c2";
  const team = (team_id: string, cipher_profile?: string) => ({
    team_id, team_name: "e2ee-team", cipher_profile, members: [],
  });

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    await migrate(pool);
    open = createApp(pool, config);
    strict = createApp(pool, { ...config, requireE2ee: true });
  });

  afterAll(async () => {
    await open?.close();
    await strict?.close();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await pool?.end();
    await admin?.end();
  });

  it("is off unless asked for", () => {
    const url = { DATABASE_URL: "postgresql://example/agmsg" };
    expect(loadConfig(url).requireE2ee).toBe(false);
    expect(loadConfig({ ...url, AGMSG_REQUIRE_E2EE: "1" }).requireE2ee).toBe(true);
    expect(() => loadConfig({ ...url, AGMSG_REQUIRE_E2EE: "yes" })).toThrow();
  });

  it("refuses a plaintext or undeclared connect", async () => {
    for (const profile of ["none", undefined]) {
      const response = await strict.inject({
        method: "POST", url: "/v1/connect", headers, payload: team(sealed, profile),
      });
      expect(response.statusCode).toBe(403);
      expect(response.json().error.code).toBe("cipher-policy-violation");
    }
  });

  it("registers a new team as age-v1 only", async () => {
    const response = await strict.inject({
      method: "POST", url: "/v1/connect", headers, payload: team(sealed, "age-v1"),
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().write_allowed_ciphers).toEqual(["age-v1"]);
  });

  it("refuses plaintext messages to a team registered before the rule", async () => {
    await open.inject({
      method: "POST", url: "/v1/connect", headers, payload: team(legacy, "none"),
    });
    const response = await strict.inject({
      method: "POST", url: "/v1/messages",
      headers: { ...headers, "agmsg-team-id": legacy },
      payload: { messages: [{
        id: "0198c200-0000-4000-8000-0000000000d1",
        envelope: { v: 1, cipher: "none", key_id: null,
          blob: Buffer.from("{}").toString("base64") },
      }] },
    });
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({
      team_id: legacy, error: { code: "cipher-policy-violation" },
    });
  });
});
