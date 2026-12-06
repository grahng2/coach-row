#!/usr/bin/env node
// Single-folder launcher: production build + embedded Postgres in ./data. No Docker, no Redis.
// Usage: node scripts/local/coach.mjs start [--rebuild] [--open] | dev [--open] | build | db | backup [file] | restore <file> | import-docker [--force] | update-check
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import net from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import dotenv from 'dotenv'
import EmbeddedPostgres from 'embedded-postgres'
import pg from 'pg'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const DATA = join(ROOT, 'data')
const PGDATA = join(DATA, 'postgres')
const UPLOADS = join(DATA, 'uploads')
const BACKUPS = join(DATA, 'backups')
const SECRETS = join(DATA, 'secrets.json')
const STAMP = join(DATA, '.build-stamp')
const SERVER_ENTRY = join(ROOT, '.output', 'server', 'index.mjs')
const DB_PORT = Number(process.env.COACH_DB_PORT || 5440)
const APP_PORT = Number(process.env.COACH_PORT || 3099)
const DB = { user: 'coach', password: 'coach', database: 'coach' }
const DATABASE_URL = `postgresql://${DB.user}:${DB.password}@127.0.0.1:${DB_PORT}/${DB.database}`
const siteUrl = (port) => `http://localhost:${port}`
const DOCKER_CONTAINER = 'watts-postgres'
const PG_IMAGE = 'postgres:16-alpine'
const IS_WIN = process.platform === 'win32'
const PG_MAJOR = 16 // embedded server version; pg_dump/pg_restore must match it

class Fail extends Error {}
const fail = (msg) => {
  throw new Fail(msg)
}
const log = (msg) => console.log(`[coach] ${msg}`)
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

let downloadDir // temp dir of a prebuilt download in progress
let db // EmbeddedPostgres instance started by us, if any (set before start() so a signal mid-start still stops it)
const children = new Set() // running child processes, stopped on a signal before Postgres

// ---------- signals ----------
// SIGHUP = terminal window closed; Postgres treats SIGHUP as a reload, so we must stop it ourselves.
// embedded-postgres registers exit-hook listeners on import that stop Postgres on SIGINT/SIGTERM in parallel with
// everything else (so the app server could lose its DB mid-shutdown) and that print a notice on process.exit.
// Replace them: on any signal, in any phase, stop children first, then Postgres, then exit.
const SIGNALS = { SIGHUP: 1, SIGINT: 2, SIGTERM: 15 }
for (const e of ['SIGINT', 'SIGTERM', 'exit', 'beforeExit'])
  for (const f of process.listeners(e)) if (f.name === 'bound exit') process.off(e, f)
let shuttingDown = false
for (const sig of Object.keys(SIGNALS)) process.on(sig, () => shutdown(sig))
// Last resort (uncaught exception, process.exit elsewhere): don't leave Postgres running.
process.on('exit', () => {
  db?.process?.kill('SIGINT')
  if (downloadDir) rmSync(downloadDir, { recursive: true, force: true }) // interrupted prebuilt download
})
// After the window closes, writes to the dead tty fail with EIO; don't let that crash the shutdown.
for (const s of [process.stdout, process.stderr]) s.on('error', () => {})

async function shutdown(sig) {
  if (shuttingDown) return
  shuttingDown = true
  log(`${sig} received, shutting down`)
  // Nitro shuts down gracefully on SIGTERM/SIGINT; node's default for SIGHUP is an abrupt exit.
  await Promise.all([...children].map((c) => stopChild(c, sig === 'SIGHUP' ? 'SIGTERM' : sig)))
  await stopDb().catch((e) => console.error(`[coach] Stopping Postgres failed: ${e?.message || e}`))
  process.exit(128 + SIGNALS[sig])
}

function stopChild(p, sig) {
  if (p.exitCode !== null || p.signalCode !== null) return
  return new Promise((r) => {
    const t = setTimeout(() => p.kill('SIGKILL'), 10_000)
    p.once('exit', () => (clearTimeout(t), r()))
    p.kill(sig)
  })
}

function track(p) {
  children.add(p)
  p.once('exit', () => children.delete(p))
  return p
}

// ---------- helpers ----------

function ensureDirs() {
  for (const d of [DATA, UPLOADS, BACKUPS]) mkdirSync(d, { recursive: true })
}

function secrets() {
  if (!existsSync(SECRETS)) {
    const s = () => randomBytes(32).toString('hex')
    writeFileSync(
      SECRETS,
      JSON.stringify(
        { INTERNAL_API_TOKEN: s(), NUXT_AUTH_SECRET: s(), NUXT_SESSION_PASSWORD: s() },
        null,
        2
      ),
      { mode: 0o600 }
    )
  }
  return JSON.parse(readFileSync(SECRETS, 'utf8'))
}

// true if something accepts connections on the port (IPv4 or IPv6 loopback)
function portBusy(port) {
  const probe = (host) =>
    new Promise((res) => {
      const s = net.connect({ port, host })
      s.setTimeout(1000)
      s.once('connect', () => (s.destroy(), res(true)))
      s.once('error', () => res(false))
      s.once('timeout', () => (s.destroy(), res(false)))
    })
  return Promise.all([probe('127.0.0.1'), probe('::1')]).then(([a, b]) => a || b)
}

function appEnv(email, port = APP_PORT) {
  const site = siteUrl(port)
  const env = { ...process.env }
  const envFile = join(ROOT, '.env')
  if (existsSync(envFile)) {
    for (const [k, v] of Object.entries(dotenv.parse(readFileSync(envFile))))
      if (env[k] === undefined) env[k] = v
  }
  // '' rather than delete: nuxt build and server/utils/queue.ts load .env, which would refill undefined keys
  for (const k of ['REDIS_URL', 'TRIGGER_SECRET_KEY', 'E2E_MODE', 'SENTRY_AUTH_TOKEN']) env[k] = ''
  env.TASK_QUEUE_DRIVER = process.env.COACH_TASK_DRIVER || ''
  // Runtime overrides: prebuilt (CI) builds are generic, so everything machine-specific must be set here.
  Object.assign(env, secrets(), {
    DATABASE_URL,
    NODE_ENV: 'production',
    PORT: String(port),
    NITRO_PORT: String(port),
    HOST: '127.0.0.1', // auth bypass is on: never listen beyond loopback
    NITRO_HOST: '127.0.0.1',
    NUXT_PUBLIC_SITE_URL: site,
    NUXT_PUBLIC_SOCIAL_SHARE_BASE_URL: site,
    NUXT_PUBLIC_VUE_EMAIL_BASE_URL: site,
    AUTH_ORIGIN: `${site}/api/auth`,
    NUXT_AUTH_ORIGIN: `${site}/api/auth`,
    LOCAL_UPLOADS: 'true',
    LOCAL_UPLOADS_DIR: UPLOADS
  })
  if (email) {
    Object.assign(env, {
      AUTH_BYPASS_USER: email,
      NUXT_PUBLIC_AUTH_BYPASS_ENABLED: 'true',
      NUXT_PUBLIC_AUTH_BYPASS_USER: email,
      NUXT_AUTH_BYPASS_ENABLED: 'true',
      NUXT_AUTH_BYPASS_USER: email
    })
  } else {
    // the CI build bakes bypass on (placeholder user): turn it off when there's no login email
    Object.assign(env, {
      NUXT_PUBLIC_AUTH_BYPASS_ENABLED: 'false',
      NUXT_AUTH_BYPASS_ENABLED: 'false'
    })
  }
  return env
}

// Async (not spawnSync) so signals are handled while long steps (build, migrate, tar) run.
function run(cmd, args, env, opts = {}) {
  return new Promise((res, rej) => {
    const p = track(spawn(cmd, args, { cwd: ROOT, env, stdio: 'inherit', ...opts }))
    p.on('error', (e) => rej(new Fail(`${cmd} failed to start: ${e.message}`)))
    p.on('close', (code, sig) =>
      code === 0 ? res() : rej(new Fail(`${[cmd, ...args].join(' ')} failed (exit ${code ?? sig})`))
    )
  })
}

// ---------- database ----------

async function startDb() {
  ensureDirs()
  if (await portBusy(DB_PORT))
    fail(
      `Port ${DB_PORT} is already in use (is Coach already running?). Stop it, or set COACH_DB_PORT. ` +
        `A leftover Postgres can be stopped with: node_modules/@embedded-postgres/<platform>/native/bin/pg_ctl stop -D data/postgres -m fast`
    )
  const logs = []
  const pgi = new EmbeddedPostgres({
    databaseDir: PGDATA,
    port: DB_PORT,
    user: DB.user,
    password: DB.password,
    persistent: true,
    // C locale: collation doesn't depend on the OS, so ./data/postgres stays valid when copied to another machine
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-c', 'listen_addresses=localhost'],
    onLog: (m) => logs.push(String(m)),
    onError: (m) => logs.push(String(m))
  })
  const fresh = !existsSync(join(PGDATA, 'PG_VERSION'))
  if (fresh) {
    log(`Creating database in ${PGDATA}`)
    rmSync(PGDATA, { recursive: true, force: true })
    await pgi.initialise()
  }
  db = pgi
  try {
    await pgi.start()
  } catch {
    fail(`Postgres failed to start:\n${logs.slice(-15).join('')}`)
  }
  if (fresh) await pgi.createDatabase(DB.database)
  log(`Postgres running on 127.0.0.1:${DB_PORT}`)
  return pgi
}

async function stopDb() {
  if (!db) return
  const d = db
  db = undefined
  const p = d.process
  // Already exited (failed start, or Ctrl-C reached it directly): d.stop() would wait forever for 'exit'.
  if (!p || p.exitCode !== null || p.signalCode !== null) return
  const t = setTimeout(() => p.kill('SIGQUIT'), 30_000) // fast shutdown stuck: immediate shutdown
  await d.stop()
  clearTimeout(t)
  log('Postgres stopped')
}

async function query(sql, params, database = DB.database) {
  const c = new pg.Client({
    host: '127.0.0.1',
    port: DB_PORT,
    user: DB.user,
    password: DB.password,
    database
  })
  await c.connect()
  try {
    return (await c.query(sql, params)).rows
  } finally {
    await c.end()
  }
}

function migrate() {
  log('Applying migrations')
  return run(
    process.execPath,
    [join(ROOT, 'node_modules', 'prisma', 'build', 'index.js'), 'migrate', 'deploy'],
    {
      ...process.env,
      DATABASE_URL
    }
  )
}

async function userCount() {
  const [{ t }] = await query(`SELECT to_regclass('public."User"') IS NOT NULL AS t`)
  return t ? Number((await query('SELECT count(*)::int AS n FROM "User"'))[0].n) : 0
}

// The login user for AUTH_BYPASS_USER must exist.
async function ensureUser() {
  let email = process.env.COACH_USER_EMAIL
  if (email && (await query('SELECT 1 FROM "User" WHERE email = $1', [email])).length) return email
  if (!email) {
    const [oldest] = await query('SELECT email FROM "User" ORDER BY "createdAt" ASC LIMIT 1')
    if (oldest) return oldest.email
    email = 'me@coach.local'
  }
  // Minimal row; everything else has DB defaults. Profiles (e.g. Rowing sport settings) are created lazily by the app.
  await query(
    `INSERT INTO "User" (id, email, name, "isAdmin", "subscriptionTier", "updatedAt")
     VALUES ($1, $2, 'Athlete', true, 'PRO', now())`,
    [randomUUID(), email]
  )
  log(`Created login user ${email}`)
  return email
}

// true if this folder's Postgres (data/postgres/postmaster.pid: pid alive, same port) serves DB_PORT, e.g. the app
// started with `start` is running. Its owner stops it; we just use it.
async function ownDbRunning() {
  const pidFile = join(PGDATA, 'postmaster.pid')
  if (!existsSync(pidFile)) return false
  const [pid, , , port] = readFileSync(pidFile, 'utf8').split('\n')
  if (Number(port) !== DB_PORT) return false
  try {
    process.kill(Number(pid), 0)
  } catch (e) {
    if (e.code !== 'EPERM') return false
  }
  return portBusy(DB_PORT)
}

// ---------- pg_dump / pg_restore ----------
// The embedded binaries have no pg_dump/pg_restore. Use COACH_PG_BIN, then PATH, then Docker (postgres:16 image).
// Local tools must be PostgreSQL 16: an older pg_dump refuses a newer server, and a 17 pg_dump writes archives
// (and SET transaction_timeout) that a 16 pg_restore/server can't read.
const pgTools = {}
function pgTool(name) {
  return name in pgTools ? pgTools[name] : (pgTools[name] = findPgTool(name))
}

function findPgTool(name) {
  // No shell: spawn finds name.exe on PATH on Windows, and paths with spaces need no quoting.
  const bin =
    process.env.COACH_PG_BIN && resolve(process.env.COACH_PG_BIN, IS_WIN ? `${name}.exe` : name)
  for (const cmd of [bin, name].filter(Boolean)) {
    const r = spawnSync(cmd, ['--version'], { encoding: 'utf8' })
    if (r.status !== 0) continue
    const version = r.stdout.trim()
    if (Number(/PostgreSQL\)?\s+(\d+)/.exec(version)?.[1]) === PG_MAJOR) {
      log(`Using ${cmd} (${version})`)
      return { cmd, pre: [], host: '127.0.0.1', env: { ...process.env, PGPASSWORD: DB.password } }
    }
    log(`Skipping ${cmd}: ${version}, need PostgreSQL ${PG_MAJOR}`)
  }
  if (spawnSync('docker', ['info'], { stdio: 'ignore' }).status === 0) {
    log(`Using ${name} from Docker image ${PG_IMAGE}`)
    return {
      cmd: 'docker',
      pre: ['run', '--rm', '-i', '-e', `PGPASSWORD=${DB.password}`, PG_IMAGE, name],
      host: 'host.docker.internal',
      env: process.env
    }
  }
  return null
}

function pipeRun(tool, args, { input, output } = {}) {
  return new Promise((res, rej) => {
    const p = track(
      spawn(tool.cmd, [...tool.pre, ...args], {
        env: tool.env,
        stdio: [input ? 'pipe' : 'ignore', output ? 'pipe' : 'inherit', 'inherit']
      })
    )
    if (input) {
      // EPIPE when the tool exits early; the exit code reports the failure.
      p.stdin.on('error', () => {})
      input.on('error', (e) => (p.kill(), rej(e)))
      input.pipe(p.stdin)
    }
    if (output) p.stdout.pipe(output)
    p.on('error', rej)
    p.on('close', (code) =>
      code === 0 ? res() : rej(new Fail(`${tool.cmd} ${args[0] ?? ''} exited with ${code}`))
    )
  })
}

const conn = (tool) => ['-h', tool.host, '-p', String(DB_PORT), '-U', DB.user, '-d', DB.database]

async function dumpTo(file) {
  const tool = pgTool('pg_dump')
  if (!tool) return false
  mkdirSync(dirname(file), { recursive: true })
  const tmp = `${file}.partial`
  const out = createWriteStream(tmp)
  await pipeRun(tool, ['-Fc', ...conn(tool)], { output: out })
  await new Promise((r) => out.close(r))
  renameSync(tmp, file)
  return true
}

async function recreateDb() {
  await query(`DROP DATABASE IF EXISTS ${DB.database} WITH (FORCE)`, [], 'postgres')
  await query(`CREATE DATABASE ${DB.database}`, [], 'postgres')
}

async function restoreFromStream(input) {
  const tool = pgTool('pg_restore')
  if (!tool)
    fail(
      'pg_restore not found. Install PostgreSQL 16 client tools (or set COACH_PG_BIN), or start Docker.'
    )
  await recreateDb()
  try {
    await pipeRun(tool, ['--no-owner', '--no-acl', ...conn(tool)], { input })
  } catch (e) {
    log(
      `pg_restore reported errors (see above): ${e.message}. Check the data; your previous data is in ${BACKUPS}.`
    )
    throw e
  }
}

// Runs fn with the embedded DB up: reuses a running instance (e.g. `db` / `start` in another terminal) or starts one.
async function withDb(fn) {
  const external = await portBusy(DB_PORT)
  if (!external) await startDb()
  try {
    return await fn(external)
  } finally {
    if (!external) await stopDb()
  }
}

async function safetyBackup() {
  if ((await userCount()) === 0) return
  const file = join(BACKUPS, `pre-restore-${stamp()}.dump`)
  if (!(await dumpTo(file)))
    fail('Cannot take a safety backup before overwriting (no pg_dump available).')
  log(`Safety backup of current data: ${file}`)
}

// ---------- build ----------

function gitHead() {
  const r = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
  return r.status === 0 ? r.stdout.trim() : null
}

// [{pid, ppid, cmd}] of all processes (not on Windows: no ps)
function processes() {
  const r = spawnSync('ps', ['-Aww', '-o', 'pid=,ppid=,command='], { encoding: 'utf8' })
  return (r.stdout || '').split('\n').flatMap((l) => {
    const m = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)
    return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), cmd: m[3] }] : []
  })
}

// `nuxt build` rewrites .nuxt, which breaks a `nuxt dev` running from this folder. Its command line contains this
// folder's absolute node_modules path (`node <ROOT>/node_modules/.bin/../nuxt/bin/nuxt.mjs dev` and the
// `@nuxt/cli/dist/dev` worker), so ps is enough; .nuxt files can't tell a live dev server from a stale one.
const isOwnNuxtDev = (cmd) =>
  cmd.includes(`${ROOT}/node_modules/`) && /nuxt\.mjs dev\b|@nuxt\/cli\/dist\/dev\//.test(cmd)

function devServerRunning() {
  if (IS_WIN) return false // ponytail: no check on Windows (no ps); add one via wmic/PowerShell if needed
  return processes().some((p) => isOwnNuxtDev(p.cmd))
}

function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (e) {
    return e.code === 'EPERM'
  }
}

async function waitGone(pids, ms) {
  for (const t0 = Date.now(); pids.some(alive) && Date.now() - t0 < ms;)
    await new Promise((r) => setTimeout(r, 200))
  return pids.filter(alive)
}

const cwdOf = (pid) =>
  /^n(.*)$/m.exec(
    spawnSync('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { encoding: 'utf8' }).stdout ||
      ''
  )?.[1]

// `start`/`dev` first stop this folder's running Coach Row (launchers, app server, nuxt dev, old tsx dev worker,
// Postgres), so a second start (or dev while the app runs) replaces it. Paths are matched with a trailing / so
// `<ROOT>-copy` is never touched; Docker is left alone. COACH_KEEP_RUNNING=1 skips this.
async function stopRunningInstances() {
  if (IS_WIN || process.env.COACH_KEEP_RUNNING === '1') return // ponytail: no ps/lsof on Windows
  const launcher = `scripts/local/coach.mjs`
  const own = (p) => p.pid !== process.pid && p.pid !== process.ppid
  const isLauncher = ({ pid, cmd }) =>
    / (start|dev|db)\b/.test(cmd.slice(cmd.indexOf(launcher))) &&
    (cmd.includes(`${ROOT}/${launcher}`) ||
      // relative path (`node scripts/local/coach.mjs`): ours only if started in ROOT
      (/ (\.\/)?scripts\/local\/coach\.mjs /.test(cmd) && cwdOf(pid) === ROOT))
  const kindOf = (p) =>
    p.cmd.includes(launcher)
      ? isLauncher(p) && 'launcher'
      : p.cmd.includes(SERVER_ENTRY)
        ? 'server'
        : isOwnNuxtDev(p.cmd)
          ? 'nuxt dev'
          : p.cmd.includes(`${ROOT}/node_modules/`) && p.cmd.includes('cli/worker/index.ts')
            ? 'worker'
            : null
  const found = processes()
    .filter(own)
    .map((p) => ({ ...p, kind: kindOf(p) }))
    .filter((p) => p.kind)
  const stop = (list, sig) =>
    list.forEach((p) => {
      if (sig === 'SIGTERM') log(`Stopping running Coach Row (${p.kind}, pid ${p.pid})`)
      try {
        process.kill(p.pid, sig)
      } catch (e) {
        if (e.code !== 'ESRCH') throw e // ESRCH: already gone
      }
    })
  // Launchers shut down in order (server, then Postgres)
  const launchers = found.filter((p) => p.kind === 'launcher')
  stop(launchers, 'SIGTERM')
  await waitGone(
    launchers.map((p) => p.pid),
    15_000
  )
  const rest = found.filter((p) => p.kind !== 'launcher' && alive(p.pid))
  stop(rest, 'SIGTERM')
  const stuck = await waitGone(
    rest.map((p) => p.pid),
    5_000
  )
  stop(
    rest.filter((p) => stuck.includes(p.pid)),
    'SIGKILL'
  )
  // This folder's Postgres, if still up: SIGINT = fast shutdown (what `pg_ctl stop -m fast` sends), then
  // SIGQUIT (immediate) if stuck. Never SIGKILL.
  const pidFile = join(PGDATA, 'postmaster.pid')
  const pgPid = existsSync(pidFile) && Number(readFileSync(pidFile, 'utf8').split('\n')[0])
  if (!pgPid || !processes().some((p) => p.pid === pgPid && p.cmd.includes(`-D ${PGDATA} `))) return
  log(`Stopping running Coach Row (Postgres, pid ${pgPid})`)
  process.kill(pgPid, 'SIGINT')
  if ((await waitGone([pgPid], 30_000)).length) {
    process.kill(pgPid, 'SIGQUIT')
    if ((await waitGone([pgPid], 10_000)).length) fail(`Postgres (pid ${pgPid}) did not stop.`)
  }
}

function openWhenUp(url, port) {
  const t0 = Date.now()
  const tick = async () => {
    if (shuttingDown) return
    if (!(await portBusy(port))) return Date.now() - t0 < 180_000 && setTimeout(tick, 1000)
    const [cmd, a] = IS_WIN
      ? ['cmd', ['/c', 'start', '', url]]
      : [process.platform === 'darwin' ? 'open' : 'xdg-open', [url]]
    spawn(cmd, a, { stdio: 'ignore', detached: true })
      .on('error', () => {})
      .unref()
  }
  setTimeout(tick, 2000)
}

function refuseIfDevRunning() {
  if (devServerRunning()) fail('Stop `pnpm dev` first (nuxt build would break it).')
}

async function build(email) {
  refuseIfDevRunning()
  log('Building the app (takes a few minutes)')
  const env = appEnv(email)
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim()
  // pnpm is pnpm.cmd on Windows, which spawn can only run through a shell (no paths in the command to quote).
  await (IS_WIN ? run('pnpm build', [], env, { shell: true }) : run('pnpm', ['build'], env))
  const head = gitHead()
  if (head) writeFileSync(STAMP, head)
}

// Prebuilt .output from GitHub Releases (CI publishes tag build-<sha>, asset per Node ABI; newest 5 kept).
// Returns true if .output now matches `head`; false = build locally. Never throws for download problems.
async function fetchPrebuilt(head) {
  if (!head || process.env.COACH_NO_PREBUILT === '1') return false
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return false
  const git = (...a) => spawnSync('git', a, { cwd: ROOT, encoding: 'utf8' }).stdout?.trim() ?? ''
  if (git('status', '--porcelain', '--untracked-files=no'))
    return (log('Local changes: building locally instead of downloading'), false)
  const repo = /github\.com[:/](.+?)(?:\.git)?\/?$/.exec(git('remote', 'get-url', 'origin'))?.[1]
  if (!repo) return false
  const asset = `coach-output-darwin-arm64-node${process.versions.modules}.tar.gz`
  const t0 = Date.now()
  log(`Downloading prebuilt build ${head.slice(0, 7)} from GitHub`)
  const dir = (downloadDir = join(ROOT, `.output.download-${stamp()}`))
  mkdirSync(dir)
  try {
    const args = ['release', 'download', `build-${head}`, '-R', repo, '-p', asset, '-D', dir]
    const err = await new Promise((res) => {
      let out = ''
      const p = track(spawn('gh', args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 120_000 }))
      p.stderr.on('data', (d) => (out += d))
      p.on('error', (e) => res(e.code === 'ENOENT' ? 'GitHub CLI (gh) not installed' : e.message))
      p.on('close', (code, sig) =>
        res(code === 0 ? null : out.trim() || `gh exited (${code ?? sig})`)
      )
    })
    if (err) {
      if (/no assets? match/i.test(err))
        log(
          `No prebuilt build for this Node version (Node ${process.versions.node}); building locally`
        )
      // gh says "release not found" both when CI hasn't published it yet and when gh has no access
      else
        log(
          `No prebuilt build available (${err.split('\n')[0]}; needs \`gh auth login\` with access to the repo); building locally`
        )
      return false
    }
    const tgz = join(dir, asset)
    const mb = (statSync(tgz).size / 1e6).toFixed(0)
    await run('tar', ['-xzf', tgz, '-C', dir], process.env)
    if (!existsSync(join(dir, '.output', 'server', 'index.mjs')))
      return (log('Prebuilt archive has no .output/server/index.mjs; building locally'), false)
    const old = join(ROOT, `.output.old-${stamp()}`)
    if (existsSync(join(ROOT, '.output'))) renameSync(join(ROOT, '.output'), old)
    renameSync(join(dir, '.output'), join(ROOT, '.output'))
    rmSync(old, { recursive: true, force: true })
    ensureDirs()
    writeFileSync(STAMP, head)
    log(
      `Downloaded prebuilt build ${head.slice(0, 7)} (${mb} MB, ${Math.round((Date.now() - t0) / 1000)} s)`
    )
    return true
  } catch (e) {
    log(`Prebuilt download failed (${e?.message || e}); building locally`)
    return false
  } finally {
    rmSync(dir, { recursive: true, force: true })
    downloadDir = undefined
  }
}

function needsBuild(force) {
  if (force || !existsSync(SERVER_ENTRY)) return true
  const head = gitHead()
  return !!head && (!existsSync(STAMP) || readFileSync(STAMP, 'utf8').trim() !== head)
}

// ---------- commands ----------

// Called by the start scripts before their "install if pnpm-lock.yaml changed" step, which covers pnpm install after
// a pull. Never fails the start: every problem prints a line and returns.
async function updateCheck() {
  if (process.env.COACH_NO_UPDATE_CHECK === '1' || !process.stdin.isTTY) return
  const env = {
    ...process.env,
    GIT_TERMINAL_PROMPT: '0',
    GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND || 'ssh -o BatchMode=yes'
  }
  const git = (...a) => spawnSync('git', a, { cwd: ROOT, env, encoding: 'utf8', timeout: 10_000 })
  const out = (...a) => {
    const r = git(...a)
    return r.status === 0 ? r.stdout.trim() : null
  }
  if (out('rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}') === null) return // no git, no repo or no upstream
  if (git('fetch', '--quiet').status !== 0) {
    log("Couldn't check for updates (offline or no access) – starting current version")
    return
  }
  const behind = Number(out('rev-list', '--count', 'HEAD..@{u}') || 0)
  if (!behind) return log('Up to date')
  if (
    out('status', '--porcelain', '--untracked-files=no') !== '' ||
    Number(out('rev-list', '--count', '@{u}..HEAD') || 0)
  ) {
    log(`${behind} update(s) available, but you have local changes – run update manually`)
    return
  }
  log(`${behind} update(s) available:`)
  console.log((out('log', '--oneline', '-10', 'HEAD..@{u}') || '').replace(/^/gm, '    '))
  const { createInterface } = await import('node:readline/promises')
  const rl = createInterface({ input: process.stdin, output: process.stdout })
  const answer = (await rl.question('Update now? [Y/n] ')).trim().toLowerCase()
  rl.close()
  if (answer && !answer.startsWith('y')) return log('Skipping update')
  const pull = spawnSync('git', ['pull', '--ff-only'], {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    timeout: 120_000
  })
  if (pull.status !== 0) return log('Update failed (see above) – starting current version')
  log('Updated. This start downloads the new build (or builds it, ~3 min, if none is available).')
  process.exitCode = 3 // start.bat/start-dev.bat re-run themselves: cmd reads a .bat by offset, and the pull may have changed it
}

const commands = {
  'update-check': () => updateCheck().catch((e) => log(`Update check failed: ${e?.message || e}`)),
  async start(args) {
    if (await portBusy(APP_PORT))
      fail(
        `Port ${APP_PORT} is already in use (the dev server uses 3099). Stop it, or set COACH_PORT, e.g. COACH_PORT=3100.`
      )
    const force = args.includes('--rebuild')
    let rebuild = needsBuild(force)
    if (rebuild && force) refuseIfDevRunning() // before starting anything
    // startDb fails if this folder's app already runs (DB port busy), so .output is never swapped under it
    await startDb()
    await migrate()
    const email = await ensureUser()
    // --rebuild always builds locally; otherwise try the CI build first
    if (rebuild && !force) rebuild = !(await fetchPrebuilt(gitHead()))
    if (rebuild) {
      refuseIfDevRunning()
      if (!existsSync(join(ROOT, 'node_modules', '.bin')))
        fail('Dependencies missing: run `pnpm install` first.')
      await build(email)
    }
    log(`Starting Coach at ${siteUrl(APP_PORT)} (logged in as ${email}). Press Ctrl-C to stop.`)
    // On a signal, shutdown() stops this child (SIGKILL after 10 s) before stopping Postgres.
    const child = track(
      spawn(process.execPath, [SERVER_ENTRY], { cwd: ROOT, env: appEnv(email), stdio: 'inherit' })
    )
    if (args.includes('--open')) openWhenUp(siteUrl(APP_PORT), APP_PORT)
    const code = await new Promise((r) => child.on('exit', (c, s) => r(c ?? s)))
    log(`Server exited (${code})`)
    if (shuttingDown) return
    if (code !== 0) process.exitCode = code
  },

  // `nuxt dev` (hot reload) on the same embedded database as `start`; tasks run in-process (local driver).
  async dev(args) {
    refuseIfDevRunning() // two dev servers would share .nuxt
    const port = process.env.COACH_PORT ? APP_PORT : (await portBusy(3099)) ? 3100 : 3099
    if (await portBusy(port)) fail(`Port ${port} is already in use. Set COACH_PORT to a free port.`)
    if (await ownDbRunning())
      log(`Using the running Postgres on 127.0.0.1:${DB_PORT} (left running on exit)`)
    else await startDb()
    await migrate()
    const email = await ensureUser()
    const env = appEnv(email, port)
    Object.assign(env, {
      NODE_ENV: 'development',
      TASK_QUEUE_DRIVER: 'local',
      COACH_DEV_LOCAL_TASKS: '1', // build-time flag: in-process task runner in dev (server/plugins/local-task-runner.ts)
      NODE_OPTIONS: `${env.NODE_OPTIONS ?? ''} --max-old-space-size=8192`.trim() // 4096 OOMs on Nitro reloads
    })
    const url = siteUrl(port)
    log(`Starting nuxt dev at ${url} (logged in as ${email}). Press Ctrl-C to stop.`)
    const nuxt = join(ROOT, 'node_modules', 'nuxt', 'bin', 'nuxt.mjs')
    const child = track(
      spawn(process.execPath, [nuxt, 'dev', '--port', String(port), '--host', '127.0.0.1'], {
        cwd: ROOT,
        env,
        stdio: 'inherit'
      })
    )
    if (args.includes('--open')) openWhenUp(url, port)
    const code = await new Promise((r) => child.on('exit', (c, s) => r(c ?? s)))
    log(`Dev server exited (${code})`)
    if (shuttingDown) return
    if (code !== 0) process.exitCode = code
  },

  async build() {
    refuseIfDevRunning()
    await startDb() // the build needs the login email (baked into runtimeConfig)
    await migrate()
    const email = await ensureUser()
    await stopDb()
    await build(email)
  },

  async db() {
    await startDb()
    await migrate()
    log(`DATABASE_URL=${DATABASE_URL}`)
    log('Press Ctrl-C to stop.')
    await new Promise((r) => db.process.once('exit', r)) // a signal ends this via shutdown()
    if (!shuttingDown) log('Postgres exited')
  },

  async backup([file]) {
    ensureDirs()
    file = resolve(file || join(BACKUPS, `coach-${stamp()}.dump`))
    if (pgTool('pg_dump')) {
      await withDb(() => dumpTo(file))
      return log(`Backup written: ${file}`)
    }
    // No pg_dump anywhere: copy the stopped data directory instead (restorable on the same OS/CPU type).
    if (await portBusy(DB_PORT))
      fail(
        'No pg_dump found and the database is running: stop Coach first, or install PostgreSQL 16 client tools / start Docker.'
      )
    if (file.endsWith('.dump')) file = file.replace(/\.dump$/, '.pgdata.tar.gz')
    await run('tar', ['-czf', file, '-C', DATA, 'postgres'], process.env)
    log(`No pg_dump found: wrote a data-folder snapshot instead: ${file}`)
  },

  async restore([file]) {
    if (!file) fail('Usage: restore <file>')
    file = resolve(file)
    if (!existsSync(file)) fail(`File not found: ${file}`)
    // The app can't run without the DB, so a busy DB port means Coach (or `db`) is running.
    if (await portBusy(DB_PORT))
      fail(`The database on port ${DB_PORT} is running: stop Coach / \`db\` first.`)
    if (file.endsWith('.tar.gz')) {
      const keep = `${PGDATA}.before-restore-${stamp()}`
      if (existsSync(PGDATA)) renameSync(PGDATA, keep)
      await run('tar', ['-xzf', file, '-C', DATA], process.env)
      return log(`Restored data folder. Previous data kept in ${keep}`)
    }
    await startDb()
    await safetyBackup()
    await restoreFromStream(createReadStream(file)) // on failure, main's catch stops Postgres
    await migrate()
    log(`Restored ${file}`)
  },

  async ['import-docker'](args) {
    const probe = spawnSync('docker', ['exec', DOCKER_CONTAINER, 'pg_dump', '--version'], {
      stdio: 'ignore'
    })
    if (probe.status !== 0) fail(`Docker container ${DOCKER_CONTAINER} is not running.`)
    await withDb(async (external) => {
      if (external) fail(`The database on port ${DB_PORT} is running: stop Coach / \`db\` first.`)
      const users = await userCount()
      if (users > 0 && !args.includes('--force'))
        fail(
          `The embedded database already has ${users} user(s). Re-run with --force to replace it (a safety backup is taken first).`
        )
      await safetyBackup()
      log(`Importing from docker container ${DOCKER_CONTAINER}`)
      const dump = track(
        spawn('docker', ['exec', DOCKER_CONTAINER, 'pg_dump', '-Fc', '-U', 'watts', 'watts'], {
          stdio: ['ignore', 'pipe', 'inherit']
        })
      )
      const dumpDone = new Promise((r, j) => {
        dump.on('error', j)
        dump.on('close', (c) => (c === 0 ? r() : j(new Fail(`docker pg_dump exited with ${c}`))))
      })
      // If pg_restore fails, nobody reads the dump any more: kill it instead of leaving it blocked on a full pipe.
      const restored = restoreFromStream(dump.stdout).catch((e) => {
        dump.kill()
        throw e
      })
      const [r, d] = await Promise.allSettled([restored, dumpDone])
      if (r.status === 'rejected') throw r.reason
      if (d.status === 'rejected') throw d.reason
      await migrate() // Postgres is stopped by withDb's finally
      log(`Imported. Users: ${await userCount()}`)
    })
  }
}

// ---------- main ----------

const [cmd, ...args] = process.argv.slice(2)
// Ctrl-C / window close signal the terminal's whole process group, which includes Postgres (embedded-postgres
// doesn't detach it), so Postgres would shut down at the same time as the server. Run the real launcher in its own
// session and forward signals to it, so only its ordered shutdown() signals the server and Postgres.
// Not on Windows: detached opens a new console window there.
if (['start', 'dev'].includes(cmd) && !process.env.COACH_INNER)
  await stopRunningInstances().catch((e) => {
    console.error(`[coach] Error: ${e instanceof Fail ? e.message : e?.stack || e}`)
    process.exit(1)
  })
if (['start', 'dev', 'db'].includes(cmd) && !IS_WIN && !process.env.COACH_INNER) {
  const inner = spawn(process.execPath, [fileURLToPath(import.meta.url), cmd, ...args], {
    stdio: ['ignore', 'inherit', 'inherit'],
    detached: true,
    env: { ...process.env, COACH_INNER: '1' }
  })
  for (const sig of Object.keys(SIGNALS)) {
    process.removeAllListeners(sig)
    process.on(sig, () => inner.kill(sig))
  }
  inner.on('error', (e) => (console.error(`[coach] Error: ${e.message}`), process.exit(1)))
  inner.on('exit', (c, sig) => process.exit(c ?? 128 + (SIGNALS[sig] || 0)))
} else if (!commands[cmd]) {
  console.error(
    'Usage: node scripts/local/coach.mjs <start [--rebuild] [--open] | dev [--open] | build | db | backup [file] | restore <file> | import-docker [--force] | update-check>'
  )
  process.exitCode = 1
} else
  try {
    await commands[cmd](args)
    if (!shuttingDown) await stopDb()
  } catch (e) {
    if (shuttingDown) await new Promise(() => {}) // shutdown() stops everything and exits
    console.error(`[coach] Error: ${e instanceof Fail ? e.message : e?.stack || e}`)
    await stopDb().catch(() => {})
    process.exitCode = 1
  }
