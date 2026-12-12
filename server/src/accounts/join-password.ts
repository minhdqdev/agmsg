import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";

// A team's join password lets a machine skip the owner's approval. It is only a
// salted scrypt hash at rest. Guessing is bounded per team here and per source
// address in the route.

export const MIN_PASSWORD_LENGTH = 12;
const MAX_PASSWORD_LENGTH = 256;
const MAX_CANDIDATES = 5;
export const FAILURES_PER_HOUR = 10;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize("NFC"), salt, 32, { N: 16384, r: 8, p: 1 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) {
    return `the password must be ${MIN_PASSWORD_LENGTH} to ${MAX_PASSWORD_LENGTH} characters`;
  }
  if (new Set(password).size < 6) return "the password repeats too few distinct characters";
  return null;
}

export function generatePassword(): string {
  return randomBytes(18).toString("base64url");
}

export async function setJoinPassword(
  pool: Pool,
  teamId: string,
  password: string,
  expiresInHours: number | null,
): Promise<void> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const salt = randomBytes(16);
  const hash = await derive(password, salt);
  await pool.query(
    `INSERT INTO team_join_passwords (team_id, salt, hash, expires_at)
     VALUES ($1, $2, $3, CASE WHEN $4::float8 IS NULL THEN NULL
                              ELSE clock_timestamp() + make_interval(secs => $4::float8 * 3600) END)
     ON CONFLICT (team_id) DO UPDATE
       SET salt = EXCLUDED.salt, hash = EXCLUDED.hash, created_at = clock_timestamp(),
           expires_at = EXCLUDED.expires_at, failed_count = 0, window_start = NULL`,
    [teamId, salt, hash, expiresInHours],
  );
}

export async function clearJoinPassword(pool: Pool, teamId: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM team_join_passwords WHERE team_id = $1`, [teamId]);
  return (result.rowCount ?? 0) > 0;
}

type Row = { team_id: string; salt: Buffer; hash: Buffer; locked: boolean };

// The team a correct password belongs to, or null. A wrong password, a team
// without one, an expired one, a team that does not exist and a locked team all
// answer null, and each costs one hash, so the answer and its timing say nothing
// about which it was.
export async function checkJoinPassword(
  pool: Pool,
  input: { teamId: string | null; teamName: string | null; password: string },
): Promise<string | null> {
  const { rows } = await pool.query<Row>(
    `SELECT p.team_id, p.salt, p.hash,
            (p.window_start > clock_timestamp() - interval '1 hour'
             AND p.failed_count >= $4) AS locked
       FROM team_join_passwords p JOIN teams t USING (team_id)
      WHERE (p.expires_at IS NULL OR p.expires_at > clock_timestamp())
        AND (p.team_id = $1 OR ($1::uuid IS NULL AND t.team_name = $2))
      ORDER BY p.team_id LIMIT $3`,
    [input.teamId, input.teamName, MAX_CANDIDATES, FAILURES_PER_HOUR],
  );
  if (rows.length === 0) {
    await derive(input.password, Buffer.alloc(16));
    return null;
  }
  let matched: string | null = null;
  const missed: string[] = [];
  for (const row of rows) {
    const key = await derive(input.password, row.salt);
    if (row.locked) continue;
    if (timingSafeEqual(key, row.hash) && matched === null) matched = row.team_id;
    else missed.push(row.team_id);
  }
  if (matched !== null) {
    await pool.query(
      `UPDATE team_join_passwords SET failed_count = 0, window_start = NULL WHERE team_id = $1`,
      [matched],
    );
    return matched;
  }
  if (missed.length > 0) {
    await pool.query(
      `UPDATE team_join_passwords
          SET failed_count = CASE WHEN window_start IS NULL
                                    OR window_start <= clock_timestamp() - interval '1 hour'
                                  THEN 1 ELSE failed_count + 1 END,
              window_start = CASE WHEN window_start IS NULL
                                    OR window_start <= clock_timestamp() - interval '1 hour'
                                  THEN clock_timestamp() ELSE window_start END
        WHERE team_id = ANY($1::uuid[])`,
      [missed],
    );
  }
  return null;
}
