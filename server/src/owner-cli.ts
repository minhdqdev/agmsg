import { readFileSync } from "node:fs";
import { removeDevice } from "./accounts/device-removal.js";
import {
  clearJoinPassword, generatePassword, passwordProblem, setJoinPassword,
} from "./accounts/join-password.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const USAGE = `usage:
  owner-cli.js list
  owner-cli.js remove <device-id>
  owner-cli.js password set <team> [--expires-in <hours>|never] [--stdin]
  owner-cli.js password clear <team>
  owner-cli.js password list
<team> is a team name or id. 'password set' makes a password and prints it once,
or reads one from stdin with --stdin. The default expiry is 24 hours.`;

function fail(message: string): never {
  console.error(message);
  process.exit(2);
}

const args = process.argv.slice(2);
const [command, ...rest] = args;
const valid =
  command === "list" ||
  (command === "remove" && UUID.test(rest[0] ?? "")) ||
  (command === "password" && ["set", "clear", "list"].includes(rest[0] ?? ""));
if (!valid) fail(USAGE);

const pool = createPool(loadConfig().databaseUrl);

async function findTeam(reference: string | undefined): Promise<{ id: string; name: string }> {
  if (!reference) fail(USAGE);
  const { rows } = await pool.query<{ team_id: string; team_name: string }>(
    UUID.test(reference)
      ? `SELECT team_id, team_name FROM teams WHERE team_id = $1`
      : `SELECT team_id, team_name FROM teams WHERE team_name = $1 ORDER BY team_id LIMIT 2`,
    [reference],
  );
  if (rows.length === 0) fail(`no team ${reference}`);
  if (rows.length > 1) fail(`more than one team is called ${reference}; use its id`);
  return { id: rows[0]!.team_id, name: rows[0]!.team_name };
}

try {
  if (command === "list") {
    const { rows } = await pool.query(
      `SELECT d.device_id, d.name, t.team_name, d.team_id AS first_team,
              d.team_grants, d.created_at, d.last_token_at
         FROM devices d LEFT JOIN teams t USING (team_id)
        WHERE d.revoked_at IS NULL ORDER BY d.created_at`,
    );
    console.log(JSON.stringify(rows, null, 2));
  } else if (command === "remove") {
    const result = await removeDevice(pool, rest[0]!);
    console.log(result.ok ? `removed ${rest[0]}` : `no live device ${rest[0]}`);
    process.exitCode = result.ok ? 0 : 1;
  } else if (rest[0] === "list") {
    const { rows } = await pool.query(
      `SELECT t.team_name, p.team_id, p.created_at, p.expires_at,
              p.expires_at IS NOT NULL AND p.expires_at <= clock_timestamp() AS expired
         FROM team_join_passwords p JOIN teams t USING (team_id) ORDER BY t.team_name`,
    );
    console.log(JSON.stringify(rows, null, 2));
  } else if (rest[0] === "clear") {
    const team = await findTeam(rest[1]);
    console.log((await clearJoinPassword(pool, team.id)) ? `cleared the password of ${team.name}` : `${team.name} has no password`);
  } else {
    const flags = rest.slice(2);
    const team = await findTeam(rest[1]);
    let hours: number | null = 24;
    const at = flags.indexOf("--expires-in");
    if (at >= 0) {
      const value = flags[at + 1];
      if (value === "never") hours = null;
      else if (value !== undefined && /^[0-9]+(\.[0-9]+)?$/u.test(value) && Number(value) > 0 && Number(value) <= 8760) hours = Number(value);
      else fail("--expires-in takes hours (up to 8760) or never");
    }
    let password: string;
    if (flags.includes("--stdin")) {
      password = readFileSync(0, "utf8").replace(/\r?\n$/u, "");
      const problem = passwordProblem(password);
      if (problem) fail(problem);
    } else {
      password = generatePassword();
    }
    await setJoinPassword(pool, team.id, password, hours);
    const until = hours === null ? "does not expire" : `expires in ${hours} hours`;
    if (flags.includes("--stdin")) console.log(`password set for ${team.name}; it ${until}`);
    else console.log(`${password}\n(password for ${team.name}; it ${until}; shown once)`);
  }
} finally {
  await pool.end();
}
