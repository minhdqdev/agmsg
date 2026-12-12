import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { migrate } from "../src/db.js";
import {
  FAILURES_PER_HOUR, clearJoinPassword, generatePassword, passwordProblem, setJoinPassword,
} from "../src/accounts/join-password.js";
import { testConfig } from "./helpers/config.js";

const databaseUrl = process.env.TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const teamA = "018f3f7e-0000-7000-8000-0000000000a1";
const teamB = "018f3f7e-0000-7000-8000-0000000000b2";
const teamC = "018f3f7e-0000-7000-8000-0000000000c3";
const origin = "https://agmsg.test";
const ownerSecret = "0123456789abcdef0123456789abcdef";
const json = { "content-type": "application/json" };

const fakeRecipient = () => `age1${randomBytes(40).toString("hex").slice(0, 58)}`;
const signKey = () => {
  const der = generateKeyPairSync("ed25519").publicKey.export({ format: "der", type: "spki" }) as Buffer;
  return der.subarray(der.length - 32).toString("base64url");
};

describe("join password policy", () => {
  it("accepts a generated password and refuses weak ones", () => {
    expect(passwordProblem(generatePassword())).toBeNull();
    expect(passwordProblem("short")).not.toBeNull();
    expect(passwordProblem("aaaaaaaaaaaaaaaa")).not.toBeNull();
  });
});

describeDatabase("join password", () => {
  const schema = `agmsg_test_${randomBytes(8).toString("hex")}`;
  let admin: Pool;
  let pool: Pool;
  let app: ReturnType<typeof createApp>;
  let counter = 0;
  const address = () => `10.1.${Math.floor(counter / 250)}.${(counter += 1) % 250 + 1}`;
  const secret = "correct horse battery staple";

  const config = testConfig({
    profile: "accounts", ownerSecret, publicUrl: origin, databaseUrl: databaseUrl ?? "",
  });

  async function addTeam(teamId: string, name: string): Promise<void> {
    await pool.query(`INSERT INTO teams (team_id, team_name) VALUES ($1, $2)`, [teamId, name]);
    await pool.query(
      `INSERT INTO team_policy_history (team_id, policy_revision, effective_from_seq,
         accepted_envelope_versions, write_allowed_ciphers)
       VALUES ($1, 0, 1, ARRAY[1], ARRAY['none', 'age-v1']::TEXT[])`,
      [teamId],
    );
  }

  const post = (url: string, payload: unknown, remoteAddress = address()) =>
    app.inject({ method: "POST", url, headers: json, payload: payload as object, remoteAddress });

  const requestCode = (body: Record<string, unknown>, remoteAddress?: string) =>
    post("/v1/device/code", {
      client_id: "agmsg-cli", machine_name: `m-${randomBytes(3).toString("hex")}`,
      device_recipient: fakeRecipient(), device_sign_key: signKey(), ...body,
    }, remoteAddress);

  const poll = (deviceCode: string) =>
    post("/v1/device/token", { device_code: deviceCode, client_id: "agmsg-cli" });

  beforeAll(async () => {
    admin = new Pool({ connectionString: databaseUrl });
    await admin.query(`CREATE SCHEMA ${schema}`);
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    await migrate(pool);
    await addTeam(teamA, "alpha");
    await addTeam(teamB, "beta");
    await addTeam(teamC, "gamma");
    await setJoinPassword(pool, teamA, secret, 24);
    await setJoinPassword(pool, teamC, "another long password", 24);
    app = createApp(pool, config);
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
    await pool.end();
    if (!/^agmsg_test_[0-9a-f]{16}$/.test(schema)) throw new Error("refusing to remove an unexpected test schema");
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });

  it("is listed as a feature", async () => {
    const health = await app.inject({ method: "GET", url: "/v1/health" });
    expect(health.json().features).toContain("join-password");
  });

  it("approves a machine that names the team by id, with no owner", async () => {
    const code = await requestCode({ team_id: teamA, join_password: secret });
    expect(code.statusCode, code.body).toBe(200);
    expect(code.json().auto_approved).toBe(true);
    const ready = await poll(code.json().device_code);
    expect(ready.statusCode, ready.body).toBe(200);
    expect(ready.json().team_ids).toEqual([teamA]);
  });

  it("approves a machine that names the team by name", async () => {
    const code = await requestCode({ team_name: "alpha", join_password: secret });
    expect(code.statusCode, code.body).toBe(200);
    const ready = await poll(code.json().device_code);
    expect(ready.json().team_ids).toEqual([teamA]);
  });

  it("lets an approved machine ask for a further team by name with its password", async () => {
    await setJoinPassword(pool, teamB, "the second team password", 24);
    const keys = generateKeyPairSync("ed25519");
    const der = keys.publicKey.export({ format: "der", type: "spki" }) as Buffer;
    const first = await requestCode({
      team_id: teamA, join_password: secret,
      device_sign_key: der.subarray(der.length - 32).toString("base64url"),
    });
    const deviceId = (await poll(first.json().device_code)).json().device_id as string;
    const nil = "00000000-0000-0000-0000-000000000000";

    async function grantAdd(teamIds: string[], extra: Record<string, unknown>) {
      const nonce = (await post("/v1/token/nonce", { device_id: deviceId })).json().nonce as string;
      const message = `agmsg-grant-add-v1\n${origin}\n${deviceId}\n${nonce}\n${[...teamIds].sort().join(",")}`;
      return post("/v1/device/code", {
        client_id: "agmsg-cli", device_id: deviceId, nonce, audience: origin, team_ids: teamIds,
        sig: sign(null, Buffer.from(message), keys.privateKey).toString("base64url"), ...extra,
      });
    }

    const code = await grantAdd([nil], { team_name: "beta", join_password: "the second team password" });
    expect(code.statusCode, code.body).toBe(200);
    expect(code.json().auto_approved).toBe(true);
    expect((await poll(code.json().device_code)).json().team_ids).toEqual([teamB]);

    expect((await grantAdd([nil], { team_name: "beta", join_password: "wrong password here" })).statusCode).toBe(401);
    expect((await grantAdd([nil], { team_name: "beta" })).statusCode).toBe(400);
    expect((await grantAdd([teamA], { team_name: "beta", join_password: "the second team password" })).statusCode).toBe(400);
    await clearJoinPassword(pool, teamB);
  });

  it("does not let the password open another team", async () => {
    const code = await requestCode({ team_id: teamC, join_password: secret });
    expect(code.statusCode).toBe(401);
  });

  it("refuses wrong, unknown-team and no-password teams with one answer", async () => {
    const answers = await Promise.all([
      requestCode({ team_id: teamA, join_password: "wrong password here" }),
      requestCode({ team_id: teamB, join_password: secret }),
      requestCode({ team_name: "nope", join_password: secret }),
      requestCode({ team_id: "018f3f7e-0000-7000-8000-0000000000ff", join_password: secret }),
    ]);
    for (const answer of answers) {
      expect(answer.statusCode).toBe(401);
      expect(answer.json()).toEqual({ error: "invalid_join_password" });
    }
  });

  it("keeps the owner's approval for a request without a password", async () => {
    const code = await requestCode({ team_id: teamA });
    expect(code.statusCode).toBe(200);
    expect(code.json().auto_approved).toBeUndefined();
    expect((await poll(code.json().device_code)).json()).toEqual({ error: "authorization_pending" });
  });

  it("refuses a team name without a password", async () => {
    expect((await requestCode({ team_name: "alpha" })).statusCode).toBe(400);
  });

  it("stops accepting an expired or cleared password", async () => {
    await pool.query(`UPDATE team_join_passwords SET expires_at = clock_timestamp() - interval '1 second' WHERE team_id = $1`, [teamC]);
    expect((await requestCode({ team_id: teamC, join_password: "another long password" })).statusCode).toBe(401);
    await setJoinPassword(pool, teamC, "another long password", null);
    expect((await requestCode({ team_id: teamC, join_password: "another long password" })).statusCode).toBe(200);
    expect(await clearJoinPassword(pool, teamC)).toBe(true);
    expect((await requestCode({ team_id: teamC, join_password: "another long password" })).statusCode).toBe(401);
  });

  it("locks a team after too many wrong guesses, even for the right password", async () => {
    await setJoinPassword(pool, teamB, "lock me out please", 24);
    for (let i = 0; i < FAILURES_PER_HOUR; i += 1) {
      expect((await requestCode({ team_id: teamB, join_password: `wrong guess ${i} here` })).statusCode).toBe(401);
    }
    expect((await requestCode({ team_id: teamB, join_password: "lock me out please" })).statusCode).toBe(401);
    await pool.query(`UPDATE team_join_passwords SET window_start = clock_timestamp() - interval '2 hours' WHERE team_id = $1`, [teamB]);
    expect((await requestCode({ team_id: teamB, join_password: "lock me out please" })).statusCode).toBe(200);
  });

  it("limits attempts per source address", async () => {
    const same = address();
    let last = 0;
    for (let i = 0; i < 25 && last !== 429; i += 1) {
      last = (await requestCode({ team_id: teamA, join_password: "bad guess number x" }, same)).statusCode;
    }
    expect(last).toBe(429);
  });

  it("stores only a hash", async () => {
    const { rows } = await pool.query(`SELECT encode(hash, 'escape') AS h, encode(salt, 'escape') AS s FROM team_join_passwords WHERE team_id = $1`, [teamA]);
    expect(JSON.stringify(rows)).not.toContain(secret);
  });
});
