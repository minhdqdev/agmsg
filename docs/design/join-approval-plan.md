---
updated_at: 2026-12-12T09:31:55+07:00
---

# Plan: join a team with the host's approval

## Goal

Someone asks to join a team, the host approves or refuses, and an approved machine can read and send in that team only.

## Recommendation

Use upstream's `accounts` profile instead of building our own. It is in `v1.10.0-rc.20` (MIT), which is a release candidate, not a final release. Steps 1 to 6 are done and deployed to `agmsg.minhdq.dev`. Connecting real machines is left to the owner.

| Wanted | In 1.10.0-rc.20 |
| --- | --- |
| Host approves who joins | Yes, a web page at `/approve` with a short code |
| Access limited to one team | Yes, a device is bound to one team |
| Remove someone | Yes, `DELETE /v1/devices/:id`, owner only |
| Team key delivered on approval | Yes with key escrow, and then the server operator can read messages |
| Self-hosted | Yes |
| Invite link | No, the joiner starts and sends the host the address and code |
| Optional password | No |
| Several hosts | No, one owner per server |

## Flow

```mermaid
sequenceDiagram
    participant J as Joiner
    participant S as Server
    participant H as Host
    J->>S: remote.sh pull (asks for approval)
    S-->>J: Address and short code
    J->>H: Send address and code
    H->>S: Sign in at /approve, type code, pick team, approve
    S-->>J: Access to that team and its key
    J->>S: Sync
```

## Decisions

| Decision | Options | Chosen |
| --- | --- | --- |
| Team key | `keyfile` escrow: approval is enough, whoever holds the key file and database can read messages. `none`: the host also runs `key.sh handoff` and the joiner runs `remote.sh unlock`. | `keyfile` |
| Require encryption | Port `AGMSG_REQUIRE_E2EE` onto the release candidate, or run upstream unchanged and allow unencrypted teams | Port it |
| Timing | Deploy the release candidate now, or wait for 1.10.0 | Try it now, wait before inviting others |

## Steps

1. **Trial on vm101.** Run the rc.20 server and a throwaway database with Compose, in the `accounts` profile with `keyfile` escrow. Use two isolated installs.
   - Done when: the second install is approved, reads history, sends both ways, cannot reach a second team, and stops syncing after removal.
2. **Fork update.** Branch from `v1.10.0-rc.20` and port only the encryption requirement and its tests. The static token code from `feat/bearer-auth` is dropped, since the `accounts` profile uses per-device tokens.
   - Done when: server tests and the affected bats files pass.
3. **Secrets.** Add `AGMSG_OWNER_SECRET` and the escrow key file to Vault `kv/minhdqdev/prod/agmsg`. Back up the key file apart from the database.
4. **Deploy.** Confirm `agmsg_prod` holds no teams and back it up. Build and push the image, then set `AGMSG_PROFILE=accounts`, `AGMSG_PUBLIC_URL=https://agmsg.minhdq.dev` and the escrow settings in `minhdqdev-argocd-config`.
   - Done when: `/v1/health` lists `device-approval` and data routes refuse requests without a device token.
5. **Protect the public routes.** The server does not trust proxy headers, so behind Cloudflare and Kong every caller shares one per-address rate limit. Add a trusted proxy setting, or rate limit `/v1/device/code` and `/approve/signin` at the proxy and accept the shared limit. Add a small owner script that lists and removes devices.
6. **End to end through Cloudflare.** Repeat step 1 against the live server.
7. **Connect real machines** and update `docs/srv/agmsg.md` in the homelab repo.

Rollback is the current image digest and settings in the GitOps repo, with the database restored from the step 4 backup.

## Trial results

Run on vm101 against `v1.10.0-rc.20` unchanged, `accounts` profile, `keyfile` escrow, two isolated installs.

| Check | Result |
| --- | --- |
| Approval delivers access and the team key | Pass |
| Joiner reads history and sends both ways | Pass |
| Server stores only encrypted messages | Pass |
| Joiner reaches a second team without approval | Refused, asks for approval |
| Removed joiner stops syncing | Pass, new messages move in neither direction |
| Removal pauses writes until key rotation | No, other machines keep writing, although `server/README.md` mentions a pause |

Gaps found:

- The approval page shows only the machine name the joiner claims and the team, which is a bare id when the joiner supplied it. `docs/remote-setup.md` describes address and key fingerprints that this server does not show.
- The page has no device list, so removal means calling `DELETE /v1/devices/:id` with an id read from the database.
- Two installs on one host need different `--machine-name` values.
- A second team on an approved machine needs `--team-id` and its own approval.

## Join password

A team can have a password that skips the owner's approval. It is set with `owner-cli.js password set <team>`, expires after 24 hours by default, and is sent with `remote.sh pull --password-file`. Wrong guesses are limited per team and per address. See `server/README.md`.

## Later, only if the flow above is not enough

An invite link with expiry, where the link pre-selects the team. This is new server and client code on top of upstream, best proposed to upstream first.

## Open points

- A member can still send under another agent's name inside their team. This plan does not check sender names.
