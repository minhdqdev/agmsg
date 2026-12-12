#!/usr/bin/env node

// agmsg npm entry.
//
// The package carries the installer and scripts, so nothing is downloaded from
// git at run time.
//
// Usage:
//   join <team|link>   Install if needed, then join the team.
//   install [options]  Run the bundled installer.
//   help, --help       Print usage.
//   --version          Print this package's and the installed runtime's version.
//   <anything else>    Run the installed runtime's command with the same args.

const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const PACKAGE_ROOT = path.join(__dirname, '..');
const REPO_URL = 'https://github.com/minhdqdev/agmsg';
const HOMEPAGE = 'https://agmsg.cc';
const DEFAULT_SERVER = 'https://agmsg.minhdq.dev';
const JOIN_TOOLS = ['bash', 'sqlite3', 'curl', 'python3', 'jq'];

function readVersion() {
  try {
    const pkgPath = path.join(__dirname, '..', 'package.json');
    return JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version;
  } catch (_) {
    return '?';
  }
}

// The install location. `AGMSG_CMD=<name>` selects an install made with
// `--cmd <name>`; without it the default install is used. A named install that
// is missing is an error -- it never falls back to the default one.
function skillsRoot() {
  return path.join(os.homedir(), '.agents', 'skills');
}

function exists(p) {
  try {
    return fs.existsSync(p);
  } catch (_) {
    return false;
  }
}

// Sets out how to reach the runtime `agmsg` (scripts/agmsg, a bash script that
// install.sh copies into the install). Returns { runtime } on success or
// { error, lines } describing why it cannot be reached.
function resolveRuntime(env, skillsDirForTest) {
  const root = skillsDirForTest || skillsRoot();
  const named = env.AGMSG_CMD;
  if (named !== undefined && named !== '') {
    if (!/^[A-Za-z0-9._-]+$/.test(named) || named === '.' || named === '..') {
      return { error: true, lines: ['agmsg: AGMSG_CMD must be a plain install name, got "' + named + '".'] };
    }
    return checkInstall(path.join(root, named), 'AGMSG_CMD=' + named);
  }
  const def = path.join(root, 'agmsg');
  const found = checkInstall(def, 'the default install');
  if (!found.error) return found;
  if (exists(path.join(def, 'scripts'))) return found;
  // No default install: list others that have a runtime, without picking one.
  let others = [];
  try {
    others = fs.readdirSync(root).filter((n) => exists(path.join(root, n, 'scripts', 'agmsg')));
  } catch (_) { /* no skills directory */ }
  if (others.length > 0) {
    return {
      error: true,
      lines: ['agmsg: there is no default install, but these installs have the agmsg command:']
        .concat(others.map((n) => '  ' + n))
        .concat(['Pick one with AGMSG_CMD=<name> agmsg …'])
    };
  }
  return found;
}

function checkInstall(dir, label) {
  const runtime = path.join(dir, 'scripts', 'agmsg');
  if (exists(runtime)) return { runtime, dir };
  if (exists(path.join(dir, 'scripts'))) {
    return { error: true, lines: [
      'agmsg: ' + label + ' has no agmsg command (an older version). Update it:',
      '  agmsg install'
    ] };
  }
  return { error: true, lines: [
    'agmsg: ' + label + ' is not installed. Install first:',
    '  agmsg install'
  ] };
}

function printHelp() {
  process.stdout.write([
    'agmsg — cross-agent messaging',
    '',
    'Usage:',
    '  agmsg join <team>         install if needed, then join the team on ' + DEFAULT_SERVER,
    '  agmsg join <link>         the same for a team on another server, as <server>/<team>',
    '      --password-file <path|->  read the join password instead of prompting',
    '      --no-password             join by the owner\'s approval instead',
    '      --machine-name <name>     name this machine on the server',
    '      --cmd <name>              install name (default: agmsg)',
    '  agmsg install [options]   install or update agmsg (--update for an existing install)',
    '  agmsg send <team> <from> <to> <message>',
    '  agmsg inbox <team> <agent>',
    '  agmsg history <team> [agent] [limit]',
    '  agmsg team <command>      list|show|join|leave|rename|rename-agent|delete',
    '  agmsg remote <command>    connect|pull|status|disconnect a team on a server',
    '  agmsg daemon <command>    manage the agmsgd beta daemon (start|stop|status|enable|disable)',
    '  agmsg plugin <command>    manage plugin drivers (list|install|update|remove|trust|untrust)',
    '  agmsg --version           show this package and the installed runtime version',
    '  agmsg help                show this message',
    '',
    'Every command other than join and install is run by the agmsg install on this',
    'machine (AGMSG_CMD=<name> picks an install made with `--cmd <name>`).',
    '',
    'After install, restart your agent (Claude Code / Codex / Gemini CLI /',
    'Copilot CLI / Antigravity / OpenCode) and run the agmsg skill command',
    'to join a team.',
    '',
    'Homepage: ' + HOMEPAGE,
    'Issues:   ' + REPO_URL + '/issues',
    ''
  ].join('\n'));
}

// Runs the runtime with the arguments exactly as given: an absolute path, no
// shell, inherited stdio, and the runtime's own exit status.
function runRuntime(runtime, args) {
  const bash = bashCommand();
  if (!bash) {
    console.error('agmsg: Git for Windows bash was not found. Install Git for Windows, then run this again.');
    process.exit(1);
  }
  const result = spawnSync(bash, [toBashPath(runtime), ...args], { stdio: 'inherit' });
  if (result.error) {
    console.error('agmsg: failed to launch bash:', result.error.message);
    process.exit(1);
  }
  if (result.signal) {
    process.kill(process.pid, result.signal);
    return;
  }
  process.exit(result.status === null ? 1 : result.status);
}

// On Windows a bare `bash` can be the WSL launcher, so only Git for Windows'
// own bash.exe is used there; when it cannot be found this returns null
// instead of falling back to a bare `bash`.
function bashCommand() {
  if (process.platform === 'win32') {
    const roots = [process.env.ProgramFiles, process.env.ProgramW6432, process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]
      .filter(Boolean);
    for (const root of roots) {
      const gitBash = path.join(root, 'Git', 'bin', 'bash.exe');
      if (exists(gitBash)) return gitBash;
    }
    return null;
  }
  return 'bash';
}

// Normalise a native path to the forward-slash form that bash.exe and
// curl.exe accept on Windows. bash is an MSYS2 program: Windows gives it a
// raw command-line string rather than a real argv[], and MSYS's own argv
// reconstruction treats backslash as an escape character, so a native
// `C:\Users\...\setup.sh` argument gets corrupted (e.g. `\U`, `\T` are read
// as escapes) into a path that doesn't exist — "No such file or directory"
// for a file that's actually there. Forward slashes have no such ambiguity,
// and both bash and curl accept them on Windows. No-op on POSIX (no
// backslashes to replace). See #262.
function toBashPath(p) {
  return p.replace(/\\/g, '/');
}

function requireBash() {
  const bash = bashCommand();
  if (!bash) {
    console.error('agmsg: Git for Windows bash was not found. Install Git for Windows, then run this again.');
    process.exit(1);
  }
  return bash;
}

// Runs a bundled or installed script with inherited stdio, so prompts reach the
// terminal, and returns its exit status.
function runScript(script, args) {
  const result = spawnSync(requireBash(), [toBashPath(script), ...args], { stdio: 'inherit' });
  if (result.error) {
    console.error('agmsg: failed to launch bash:', result.error.message);
    return 1;
  }
  return result.status === null ? 1 : result.status;
}

// Accepts <server-url>/<team>. Returns null when there is no team in it.
function parseLink(link) {
  let url;
  try {
    url = new URL(link);
  } catch (_) {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.search || url.hash || url.username || url.password) return null;
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length === 0) return null;
  let team;
  try {
    team = decodeURIComponent(parts.pop());
  } catch (_) {
    return null;
  }
  return { endpoint: url.origin + parts.map((p) => '/' + p).join(''), team };
}

function parseJoinArgs(args, env) {
  const opts = { cmd: env.AGMSG_CMD || 'agmsg', usePassword: true, passwordFile: null, machineName: null };
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--no-password') opts.usePassword = false;
    else if (a === '--password-file' || a === '--machine-name' || a === '--cmd') {
      const value = args[++i];
      if (value === undefined) return { error: a + ' needs a value' };
      opts[a === '--password-file' ? 'passwordFile' : a === '--machine-name' ? 'machineName' : 'cmd'] = value;
    } else if (a.startsWith('--')) return { error: 'unknown join option: ' + a };
    else rest.push(a);
  }
  if (rest.length !== 1) return { error: 'join takes one team name or link' };
  const link = rest[0].includes('/') ? parseLink(rest[0]) : { endpoint: env.AGMSG_ENDPOINT || DEFAULT_SERVER, team: rest[0] };
  if (!link) return { error: 'give a team name, or a link like https://<server>/<team>' };
  if (!/^[A-Za-z0-9._-]+$/.test(opts.cmd) || opts.cmd === '.' || opts.cmd === '..') {
    return { error: '--cmd must be a plain install name' };
  }
  return Object.assign(opts, link);
}

function missingTools(tools) {
  return tools.filter((t) => spawnSync(requireBash(), ['-c', 'command -v "$1"', '_', t], { stdio: 'ignore' }).status !== 0);
}

function pullArgs(opts, env) {
  const args = ['pull', '--endpoint', opts.endpoint];
  if (opts.machineName) args.push('--machine-name', opts.machineName);
  if (opts.passwordFile) args.push('--password-file', opts.passwordFile);
  else if (opts.usePassword && !env.AGMSG_JOIN_PASSWORD) args.push('--password');
  args.push(opts.team);
  return args;
}

function runJoin(args) {
  const opts = parseJoinArgs(args, process.env);
  if (opts.error) {
    console.error('agmsg: ' + opts.error);
    console.error('Usage: agmsg join <team>  or  agmsg join https://<server>/<team>');
    return 2;
  }
  const missing = missingTools(JOIN_TOOLS);
  if (missing.length > 0) {
    console.error('agmsg: install these first, then run this again: ' + missing.join(', '));
    return 1;
  }
  const dir = path.join(skillsRoot(), opts.cmd);
  const remote = path.join(dir, 'scripts', 'remote.sh');
  if (!exists(remote)) {
    const status = runScript(path.join(PACKAGE_ROOT, 'install.sh'), ['--cmd', opts.cmd]);
    if (status !== 0) return status;
  } else if (opts.usePassword && !fs.readFileSync(remote, 'utf8').includes('--password-file')) {
    console.error('agmsg: the install at ' + dir + ' is too old to join with a password. Update it, then run join again:');
    console.error('  agmsg install --update --cmd ' + opts.cmd);
    return 1;
  }
  return runScript(remote, pullArgs(opts, process.env));
}

function main() {
  const args = process.argv.slice(2);

  if (args[0] === 'join') {
    process.exit(runJoin(args.slice(1)));
  } else if (args[0] === 'install') {
    process.exit(runScript(path.join(PACKAGE_ROOT, 'install.sh'), args.slice(1)));
  } else if (args.length === 0 || args[0] === '--help' || args[0] === '-h' || args[0] === 'help') {
    printHelp();
    process.exit(args.length === 0 ? 2 : 0);
  } else if (args[0] === '--version' || args[0] === '-v') {
    process.stdout.write('agmsg ' + readVersion() + ' (npm entry)\n');
    const found = resolveRuntime(process.env);
    if (found.error) {
      process.stdout.write('runtime: not available\n');
    } else {
      const bash = bashCommand();
      const v = bash ? spawnSync(bash, [toBashPath(found.runtime), '--version'], { encoding: 'utf8' }) : null;
      process.stdout.write('runtime: ' + (v && v.status === 0 ? v.stdout.trim() : 'unreadable') + '\n');
    }
    process.exit(0);
  } else {
    const found = resolveRuntime(process.env);
    if (found.error) {
      console.error(found.lines.join('\n'));
      process.exit(2);
    }
    runRuntime(found.runtime, args);
  }
}

if (require.main === module) {
  main();
}

module.exports = { toBashPath, resolveRuntime, runRuntime, parseJoinArgs, pullArgs };
