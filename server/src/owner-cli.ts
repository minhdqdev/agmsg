import { removeDevice } from "./accounts/device-removal.js";
import { loadConfig } from "./config.js";
import { createPool } from "./db.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const [command, id] = process.argv.slice(2);
if (!(command === "list" || (command === "remove" && UUID.test(id ?? "")))) {
  console.error("usage: owner-cli.js list | remove <device-id>");
  process.exit(2);
}

const pool = createPool(loadConfig().databaseUrl);
try {
  if (command === "list") {
    const { rows } = await pool.query(
      `SELECT d.device_id, d.name, t.team_name, d.team_id AS first_team,
              d.team_grants, d.created_at, d.last_token_at
         FROM devices d LEFT JOIN teams t USING (team_id)
        WHERE d.revoked_at IS NULL ORDER BY d.created_at`,
    );
    console.log(JSON.stringify(rows, null, 2));
  } else {
    const result = await removeDevice(pool, id!);
    console.log(result.ok ? `removed ${id}` : `no live device ${id}`);
    process.exitCode = result.ok ? 0 : 1;
  }
} finally {
  await pool.end();
}
