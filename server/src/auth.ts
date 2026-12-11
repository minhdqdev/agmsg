import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import type { FastifyReply, FastifyRequest } from "fastify";
import { ProtocolError } from "./errors.js";

export type AuthToken = { label: string; digest: Buffer };

const ENTRY = /^([A-Za-z0-9._-]{1,64}):([0-9a-fA-F]{64})$/u;

// Entries are `label:sha256hex`, separated by commas or newlines; `#` starts a
// comment line. Errors name the position only: a rejected entry may be a token
// someone pasted unhashed.
export function parseAuthTokens(source: string): AuthToken[] {
  const entries = source.split(/\r?\n/u)
    .filter((line) => !line.trim().startsWith("#"))
    .flatMap((line) => line.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
  return entries.map((entry, index) => {
    const match = ENTRY.exec(entry);
    if (!match) throw new Error(`auth token entry ${index + 1} is not label:sha256hex`);
    return { label: match[1]!, digest: Buffer.from(match[2]!, "hex") };
  });
}

// Setting either variable turns authentication on, so one that yields no token
// is a startup error rather than an open server.
export function loadAuthTokens(
  inline: string | undefined,
  file: string | undefined,
): AuthToken[] {
  if (inline === undefined && file === undefined) return [];
  const tokens = [
    ...(inline === undefined ? [] : parseAuthTokens(inline)),
    ...(file === undefined ? [] : parseAuthTokens(readFileSync(file, "utf8"))),
  ];
  if (tokens.length === 0) throw new Error("authentication is configured but lists no tokens");
  return tokens;
}

export function bearerAuth(tokens: readonly AuthToken[]) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<void> => {
    if (tokens.length === 0) return;
    const match = /^Bearer +([^ ]+) *$/iu.exec(request.headers.authorization ?? "");
    const digest = createHash("sha256").update(match?.[1] ?? "").digest();
    let label: string | undefined;
    for (const token of tokens) {
      if (timingSafeEqual(digest, token.digest)) label = token.label;
    }
    if (!match || label === undefined) {
      reply.header("WWW-Authenticate", "Bearer");
      throw new ProtocolError(401, "unauthenticated", "a valid bearer token is required");
    }
    request.log = reply.log = request.log.child({ token_label: label });
  };
}
