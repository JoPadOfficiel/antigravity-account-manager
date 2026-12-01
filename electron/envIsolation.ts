import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AccountProfile, AuditEntry } from '../shared/types';
import { buildBaseEnv } from './acp/binary';
import { resolveAntigravityUserDataDir } from './antigravityApp';

const execFileAsync = promisify(execFile);

export type AuditSink = (entry: AuditEntry) => void;

const SHELL_DOTFILES_TO_LINK = [
  '.zshrc',
  '.zshenv',
  '.zprofile',
  '.bashrc',
  '.bash_profile',
  '.gitconfig',
  '.gitignore_global',
  '.ssh',
  '.local',
  '.npmrc',
  '.cargo',
];

const WINDOWS_DOTFILES_TO_LINK = ['.gitconfig', '.gitignore_global', '.ssh', '.npmrc'];

const initializedKeychains = new Set<string>();

function createCrossPlatformSymlink(
  targetPath: string,
  linkPath: string,
  kind: 'dir' | 'file',
): void {
  if (kind === 'dir') {
    fs.symlinkSync(targetPath, linkPath, process.platform === 'win32' ? 'junction' : undefined);
    return;
  }

  try {
    fs.symlinkSync(targetPath, linkPath, process.platform === 'win32' ? 'file' : undefined);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (process.platform === 'win32' && (code === 'EPERM' || code === 'EACCES')) {
      fs.copyFileSync(targetPath, linkPath);
      return;
    }
    throw err;
  }
}

function resolveSqlite3Binary(): string | null {
  const candidates =
    process.platform === 'win32'
      ? ['sqlite3.exe', 'sqlite3']
      : ['/usr/bin/sqlite3', '/usr/local/bin/sqlite3', '/opt/homebrew/bin/sqlite3', 'sqlite3'];

  const envPaths = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const toCheck: string[] = [];

  for (const cand of candidates) {
    if (path.isAbsolute(cand)) {
      toCheck.push(cand);
    } else {
      for (const dir of envPaths) {
        toCheck.push(path.join(dir, cand));
      }
    }
  }

  for (const candidate of toCheck) {
    try {
      const st = fs.statSync(candidate);
      if (!st.isFile()) continue;
      if (process.platform !== 'win32') {
        fs.accessSync(candidate, fs.constants.X_OK);
      }
      return candidate;
    } catch {
      // continue searching
    }
  }

  return null;
}

const GEMINI_CONFIG_ITEMS_TO_SHARE = [
  'skills',
  'plugins',
  'rules',
];

const PRISM_REGULAR_CONFIG_FILES = [
  'obsidian-prism-sidebar.json',
  'obsidian-prism-wallpaper.json',
  'obsidian-prism-thought.json',
  'obsidian-prism-suggester.json',
  'obsidian-prism-storage-guard-state.json',
];

const PRISM_USAGE_ROLLUP_CACHE_FILENAME = 'obsidian-prism-usage-rollup-cache.json';

const ANTIGRAVITY_SHARED_DATA_DIRS = [
  'conversations',
  'conversations_archive',
  'brain',
  'annotations',
  'scratch',
  'knowledge',
  'chapter_titles',
  'prism-knowledge-space',
  'account_ledgers',
];

const ANTIGRAVITY_SHARED_LEDGER_FILES = [
  'pricing_ledger_v1.json',
  'token_usage_archive_v1.json',
  'token_usage_archive_v2.json',
  'custom_plan_v1.json',
];

function sqlQuoteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

function isSymlinkToTarget(linkPath: string, expectedTarget: string): boolean {
  try {
    const stat = fs.lstatSync(linkPath);
    return stat.isSymbolicLink() && fs.readlinkSync(linkPath) === expectedTarget;
  } catch {
    return false;
  }
}

function unlinkIfSymlink(filePath: string): void {
  try {
    if (fs.lstatSync(filePath).isSymbolicLink()) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore
  }
}

const CONVERSATION_SUMMARY_COLUMNS = [
  'conversation_id',
  'title',
  'preview',
  'step_count',
  'last_modified_time',
  'workspace_uris',
  'status',
  'source',
  'project_id',
  'agent_name',
  'parent_conversation_id',
  'nesting_depth',
  'battle_id',
  'winning_conversation_id',
  'not_fully_idle',
  'killed',
  'last_user_input_time',
  'last_user_input_step_index',
  'app_data_dir',
  'raw_summary',
  'group_id',
];

const CONVERSATION_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CONVERSATION_FILE_UUID_RE =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.(?:db|pb|sqlite|jsonl)$/i;
const PROTO_CLI_SOURCE_ENUM = 17;

/**
 * Scan canonical `conversations/` and `conversations_archive/` directories to build the set
 * of lowercased conversation UUIDs whose trajectory files still exist on disk.
 */
function collectExistingConversationIds(realAntigravityDir: string): {
  hasConversationsDir: boolean;
  existingIds: Set<string>;
} {
  const conversationsDir = path.join(realAntigravityDir, 'conversations');
  const archiveDir = path.join(realAntigravityDir, 'conversations_archive');
  const existingIds = new Set<string>();

  let hasConversationsDir = false;
  try {
    hasConversationsDir = fs.statSync(conversationsDir).isDirectory();
  } catch {
    hasConversationsDir = false;
  }

  if (!hasConversationsDir) {
    return { hasConversationsDir: false, existingIds };
  }

  const scanDir = (dir: string, maxDepth: number) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isFile() || entry.isSymbolicLink()) {
        const m = entry.name.match(CONVERSATION_FILE_UUID_RE);
        if (m) {
          existingIds.add(m[1].toLowerCase());
        }
      } else if (entry.isDirectory() && maxDepth > 0) {
        scanDir(path.join(dir, entry.name), maxDepth - 1);
      }
    }
  };

  scanDir(conversationsDir, 0);
  scanDir(archiveDir, 2);

  return { hasConversationsDir, existingIds };
}

interface ParsedProtoField {
  fieldNum: number;
  wireType: number;
  varint?: bigint;
  buf?: Buffer;
  raw: Buffer;
}

function readProtoVarint(buf: Buffer, offset: number, end: number): [bigint, number] | null {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < end && shift < 70n) {
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) {
      return [result, pos];
    }
    shift += 7n;
  }
  return null;
}

function parseProtoFields(buf: Buffer, start = 0, end = buf.length): ParsedProtoField[] | null {
  const fields: ParsedProtoField[] = [];
  let off = start;
  while (off < end) {
    const fieldStart = off;
    const tagRes = readProtoVarint(buf, off, end);
    if (!tagRes) return null;
    const [tagBig, afterTag] = tagRes;
    if (tagBig <= 0n || tagBig > 0xffffffffn) return null;
    const tag = Number(tagBig);
    const fieldNum = tag >>> 3;
    const wireType = tag & 7;
    if (fieldNum === 0) return null;
    off = afterTag;

    if (wireType === 0) {
      const valRes = readProtoVarint(buf, off, end);
      if (!valRes) return null;
      const [varint, nextOff] = valRes;
      off = nextOff;
      fields.push({ fieldNum, wireType, varint, raw: buf.subarray(fieldStart, off) });
    } else if (wireType === 1) {
      if (off + 8 > end) return null;
      off += 8;
      fields.push({ fieldNum, wireType, raw: buf.subarray(fieldStart, off) });
    } else if (wireType === 2) {
      const lenRes = readProtoVarint(buf, off, end);
      if (!lenRes) return null;
      const [lenBig, payloadStart] = lenRes;
      if (lenBig < 0n || lenBig > BigInt(end - payloadStart)) return null;
      const payloadEnd = payloadStart + Number(lenBig);
      off = payloadEnd;
      fields.push({
        fieldNum,
        wireType,
        buf: buf.subarray(payloadStart, payloadEnd),
        raw: buf.subarray(fieldStart, off),
      });
    } else if (wireType === 5) {
      if (off + 4 > end) return null;
      off += 4;
      fields.push({ fieldNum, wireType, raw: buf.subarray(fieldStart, off) });
    } else {
      return null;
    }
  }
  return fields;
}

/**
 * Losslessly remove stale deleted GUI conversation entries from Antigravity's
 * `agyhub_summaries_proto.pb` protobuf cache while preserving active GUI conversations,
 * headless CLI trajectories (`source == 17` / field 2 index), and unknown top-level fields.
 * Fails safe by returning the original buffer untouched on any wire ambiguity.
 */
export function pruneDeletedConversationsFromSummaryProto(
  buf: Buffer,
  existingConversationIds: ReadonlySet<string>,
): { buffer: Buffer; removedIds: string[] } {
  if (buf.length === 0) {
    return { buffer: buf, removedIds: [] };
  }
  const topFields = parseProtoFields(buf);
  if (!topFields) {
    return { buffer: buf, removedIds: [] };
  }

  const cliProtectedIds = new Set<string>();
  for (const field of topFields) {
    if (field.fieldNum !== 2 || field.wireType !== 2 || !field.buf) continue;
    const sub = parseProtoFields(field.buf);
    const keyBuf = sub?.find((f) => f.fieldNum === 1 && f.wireType === 2)?.buf;
    const key = keyBuf?.toString('utf8').trim().toLowerCase();
    if (key && CONVERSATION_UUID_RE.test(key)) {
      cliProtectedIds.add(key);
    }
  }

  const keptSlices: Buffer[] = [];
  const removedIds: string[] = [];

  for (const field of topFields) {
    if (field.fieldNum !== 1 || field.wireType !== 2 || !field.buf) {
      keptSlices.push(field.raw);
      continue;
    }

    const entryFields = parseProtoFields(field.buf);
    if (!entryFields) {
      return { buffer: buf, removedIds: [] };
    }

    const keyBuf = entryFields.find((f) => f.fieldNum === 1 && f.wireType === 2)?.buf;
    const valBuf = entryFields.find((f) => f.fieldNum === 2 && f.wireType === 2)?.buf;
    const rawKey = keyBuf?.toString('utf8').trim() ?? '';
    const lowerKey = rawKey.toLowerCase();

    if (!CONVERSATION_UUID_RE.test(lowerKey) || existingConversationIds.has(lowerKey) || cliProtectedIds.has(lowerKey)) {
      keptSlices.push(field.raw);
      continue;
    }

    if (valBuf) {
      const valFields = parseProtoFields(valBuf);
      if (!valFields) {
        keptSlices.push(field.raw);
        continue;
      }
      const isCliSource = valFields.some(
        (f) => f.fieldNum === 20 && f.wireType === 0 && f.varint === BigInt(PROTO_CLI_SOURCE_ENUM),
      );
      if (isCliSource) {
        keptSlices.push(field.raw);
        continue;
      }
    }

    removedIds.push(lowerKey);
  }

  if (removedIds.length === 0) {
    return { buffer: buf, removedIds: [] };
  }

  return { buffer: Buffer.concat(keptSlices), removedIds };
}

function pruneDeletedConversationsFromSummaryProtoFile(
  realProtoPath: string,
  realAntigravityDir: string,
): void {
  const protoStat = statRegularFile(realProtoPath);
  if (!protoStat || protoStat.size === 0) return;

  const { hasConversationsDir, existingIds } = collectExistingConversationIds(realAntigravityDir);
  if (!hasConversationsDir) return;

  try {
    const raw = fs.readFileSync(realProtoPath);
    const { buffer, removedIds } = pruneDeletedConversationsFromSummaryProto(raw, existingIds);
    if (removedIds.length > 0) {
      writeRegularBufferAtomic(realProtoPath, buffer, 0o600);
    }
  } catch {
    // Non-fatal: keep existing cache untouched on read/write error
  }
}

async function pruneDeletedConversationsFromSummaryDb(
  realDbPath: string,
  realAntigravityDir: string,
): Promise<void> {
  if (!fs.existsSync(realDbPath)) return;

  const { hasConversationsDir, existingIds } = collectExistingConversationIds(realAntigravityDir);
  if (!hasConversationsDir) return;

  const sqliteBin = resolveSqlite3Binary();
  if (!sqliteBin) return;

  try {
    const { stdout } = await execFileAsync(
      sqliteBin,
      [
        '-batch',
        '-noheader',
        '-cmd',
        '.mode list',
        realDbPath,
        [
          'PRAGMA busy_timeout = 3000;',
          "SELECT conversation_id FROM conversation_summaries WHERE source != 'CORTEX_TRAJECTORY_SOURCE_CLI';",
        ].join('\n'),
      ],
      { env: buildBaseEnv(), timeout: 5000, windowsHide: true },
    );

    const staleIds: string[] = [];
    for (const line of stdout.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!CONVERSATION_UUID_RE.test(trimmed)) continue;
      if (!existingIds.has(trimmed.toLowerCase())) {
        staleIds.push(trimmed);
      }
    }

    if (staleIds.length === 0) return;

    const { stdout: tablesOut } = await execFileAsync(
      sqliteBin,
      [
        '-batch',
        '-noheader',
        '-cmd',
        '.mode list',
        realDbPath,
        "PRAGMA busy_timeout = 3000; SELECT name FROM sqlite_master WHERE type='table';",
      ],
      { env: buildBaseEnv(), timeout: 5000, windowsHide: true },
    );
    const tables = new Set(
      tablesOut
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean),
    );
    const hasParents = tables.has('conversation_parents');
    const hasFts = tables.has('conversations_fts');

    const sqlStatements = ['PRAGMA busy_timeout = 3000;', 'BEGIN IMMEDIATE;'];
    for (let i = 0; i < staleIds.length; i += 200) {
      const chunkSql = staleIds
        .slice(i, i + 200)
        .map((id) => sqlQuoteString(id))
        .join(', ');
      sqlStatements.push(`DELETE FROM conversation_summaries WHERE conversation_id IN (${chunkSql});`);
      if (hasParents) {
        sqlStatements.push(
          `DELETE FROM conversation_parents WHERE conversation_id IN (${chunkSql}) OR parent_id IN (${chunkSql});`,
        );
      }
      if (hasFts) {
        sqlStatements.push(`DELETE FROM conversations_fts WHERE conversation_id IN (${chunkSql});`);
      }
    }
    sqlStatements.push('COMMIT;', 'PRAGMA wal_checkpoint(TRUNCATE);');

    await execFileAsync(sqliteBin, [realDbPath, sqlStatements.join('\n')], {
      env: buildBaseEnv(),
      timeout: 10000,
      windowsHide: true,
    });
  } catch {
    // Ignore busy/schema errors so profile switching continues safely
  }
}

/**
 * Sync or pull conversation summary indexes (`conversation_summaries.db` and `agyhub_summaries_proto.pb`)
 * between `realAntigravityDir` and `profileAntigravityDir`, pruning deleted GUI conversations
 * whose trajectory files no longer exist on disk.
 */
async function mergeAndLinkConversationSummaries(
  realAntigravityDir: string,
  profileAntigravityDir: string,
  options: {
    deferIfSlotInUse?: boolean;
    direction?: 'bidirectional' | 'to-host' | 'to-slot';
    authoritative?: boolean;
    replaceKeys?: boolean;
    skipPushToHost?: boolean;
  } = {},
): Promise<void> {
  const deferIfSlotInUse = Boolean(options.deferIfSlotInUse);
  if (deferIfSlotInUse) return;

  const direction = options.direction ?? 'bidirectional';
  const authoritative = Boolean(options.authoritative);
  const replaceKeys = Boolean(options.replaceKeys);
  const skipPushToHost = Boolean(options.skipPushToHost);
  const allowPushToHost = !skipPushToHost && !(direction === 'to-slot' && authoritative);

  const realDb = path.join(realAntigravityDir, 'conversation_summaries.db');
  const profileDb = path.join(profileAntigravityDir, 'conversation_summaries.db');
  const realProto = path.join(realAntigravityDir, 'agyhub_summaries_proto.pb');
  const profileProto = path.join(profileAntigravityDir, 'agyhub_summaries_proto.pb');

  let profileDbStat: fs.Stats | null = null;
  try {
    profileDbStat = fs.lstatSync(profileDb);
  } catch {
    profileDbStat = null;
  }

  if (!fs.existsSync(realDb) && profileDbStat && !profileDbStat.isSymbolicLink() && profileDbStat.isFile() && !skipPushToHost) {
    fs.mkdirSync(realAntigravityDir, { recursive: true });
    fs.copyFileSync(profileDb, realDb);
    for (const sidecar of ['-wal', '-shm']) {
      if (fs.existsSync(`${profileDb}${sidecar}`)) {
        fs.copyFileSync(`${profileDb}${sidecar}`, `${realDb}${sidecar}`);
      }
    }
  }

  if (fs.existsSync(realDb)) {
    let mergedOrReadyToLink = true;
    const sqliteBin = resolveSqlite3Binary();

    if (profileDbStat && !profileDbStat.isSymbolicLink() && profileDbStat.isFile()) {
      if (direction === 'to-host' && authoritative && replaceKeys) {
        if (sqliteBin) {
          try {
            await execFileAsync(
              sqliteBin,
              [profileDb, 'PRAGMA busy_timeout=1500; PRAGMA wal_checkpoint(TRUNCATE);'],
              { env: buildBaseEnv(), timeout: 5000, windowsHide: true },
            );
          } catch {
            // Proceed even if checkpointing profileDb failed
          }
        }
        try {
          writeRegularBufferAtomic(realDb, fs.readFileSync(profileDb), 0o600);
          for (const sidecar of ['-wal', '-shm']) {
            fs.rmSync(`${realDb}${sidecar}`, { force: true });
          }
        } catch {
          mergedOrReadyToLink = false;
        }
      } else if (allowPushToHost) {
        const colList = CONVERSATION_SUMMARY_COLUMNS.join(', ');
        const sql = [
          'PRAGMA busy_timeout = 3000;',
          `ATTACH DATABASE ${sqlQuoteString(profileDb)} AS slot;`,
          `INSERT INTO main.conversation_summaries (${colList})`,
          `SELECT ${colList} FROM slot.conversation_summaries WHERE 1`,
          'ON CONFLICT(conversation_id) DO UPDATE SET',
          '  title = COALESCE(NULLIF(excluded.title, \'\'), main.conversation_summaries.title),',
          '  preview = COALESCE(NULLIF(excluded.preview, \'\'), main.conversation_summaries.preview),',
          '  step_count = MAX(excluded.step_count, main.conversation_summaries.step_count),',
          '  last_modified_time = excluded.last_modified_time,',
          '  workspace_uris = COALESCE(NULLIF(excluded.workspace_uris, \'\'), main.conversation_summaries.workspace_uris),',
          '  status = excluded.status,',
          '  source = COALESCE(NULLIF(excluded.source, \'\'), main.conversation_summaries.source),',
          '  project_id = COALESCE(NULLIF(excluded.project_id, \'\'), main.conversation_summaries.project_id),',
          '  agent_name = COALESCE(NULLIF(excluded.agent_name, \'\'), main.conversation_summaries.agent_name),',
          '  parent_conversation_id = COALESCE(NULLIF(excluded.parent_conversation_id, \'\'), main.conversation_summaries.parent_conversation_id),',
          '  nesting_depth = excluded.nesting_depth,',
          '  battle_id = COALESCE(NULLIF(excluded.battle_id, \'\'), main.conversation_summaries.battle_id),',
          '  winning_conversation_id = COALESCE(NULLIF(excluded.winning_conversation_id, \'\'), main.conversation_summaries.winning_conversation_id),',
          '  not_fully_idle = excluded.not_fully_idle,',
          '  killed = excluded.killed,',
          '  last_user_input_time = excluded.last_user_input_time,',
          '  last_user_input_step_index = excluded.last_user_input_step_index,',
          '  app_data_dir = COALESCE(NULLIF(excluded.app_data_dir, \'\'), main.conversation_summaries.app_data_dir),',
          '  raw_summary = COALESCE(excluded.raw_summary, main.conversation_summaries.raw_summary),',
          '  group_id = COALESCE(NULLIF(excluded.group_id, \'\'), main.conversation_summaries.group_id)',
          'WHERE excluded.last_modified_time > main.conversation_summaries.last_modified_time;',
          'INSERT OR IGNORE INTO main.conversation_parents (conversation_id, parent_id) SELECT conversation_id, parent_id FROM slot.conversation_parents;',
          'DETACH DATABASE slot;',
          'PRAGMA wal_checkpoint(TRUNCATE);',
        ].join('\n');

        if (sqliteBin) {
          try {
            await execFileAsync(sqliteBin, [realDb, sql], {
              env: buildBaseEnv(),
              timeout: 10000,
              windowsHide: true,
            });
          } catch {
            mergedOrReadyToLink = false;
          }
        } else {
          mergedOrReadyToLink = false;
        }
      }
    } else if (profileDbStat && isSymlinkToTarget(profileDb, realDb)) {
      const realWalStat = statRegularFile(`${realDb}-wal`);
      const profileWalStat = statRegularFile(`${profileDb}-wal`);
      if ((realWalStat && realWalStat.size > 0) || (profileWalStat && profileWalStat.size > 0)) {
        if (sqliteBin) {
          try {
            await execFileAsync(
              sqliteBin,
              [realDb, 'PRAGMA busy_timeout=1500; PRAGMA wal_checkpoint(TRUNCATE);'],
              { env: buildBaseEnv(), timeout: 5000, windowsHide: true },
            );
          } catch {
            // ignore busy checkpoint
          }
        }
      }
    }

    const canReplaceProfileDb = !skipPushToHost || !profileDbStat || profileDbStat.isSymbolicLink();
    if (mergedOrReadyToLink && canReplaceProfileDb && !isSymlinkToTarget(profileDb, realDb)) {
      for (const f of ['conversation_summaries.db', 'conversation_summaries.db-wal', 'conversation_summaries.db-shm']) {
        fs.rmSync(path.join(profileAntigravityDir, f), { force: true });
      }
      createCrossPlatformSymlink(realDb, profileDb, 'file');
    }

    if (!skipPushToHost) {
      await pruneDeletedConversationsFromSummaryDb(realDb, realAntigravityDir);
    }
  }

  let profileProtoLstat: fs.Stats | null = null;
  try {
    profileProtoLstat = fs.lstatSync(profileProto);
  } catch {
    profileProtoLstat = null;
  }

  const profileProtoStat = statRegularFile(profileProto);
  const realProtoStat = statRegularFile(realProto);
  if (profileProtoStat && profileProtoStat.size > 0 && allowPushToHost) {
    if (
      (direction === 'to-host' && authoritative) ||
      !realProtoStat ||
      profileProtoStat.mtimeMs > realProtoStat.mtimeMs
    ) {
      fs.mkdirSync(realAntigravityDir, { recursive: true });
      writeRegularBufferAtomic(realProto, fs.readFileSync(profileProto), 0o600);
    }
  }

  if (!skipPushToHost) {
    pruneDeletedConversationsFromSummaryProtoFile(realProto, realAntigravityDir);
  }

  const canReplaceProfileProto = !skipPushToHost || !profileProtoLstat || profileProtoLstat.isSymbolicLink();
  if (fs.existsSync(realProto) && canReplaceProfileProto && !isSymlinkToTarget(profileProto, realProto)) {
    fs.rmSync(profileProto, { force: true });
    createCrossPlatformSymlink(realProto, profileProto, 'file');
  }
}

export function getDefaultProfilesRootDir(realHome = os.homedir()): string {
  return path.join(realHome, '.antigravity-accounts', 'profiles');
}

function sanitizeProfileId(id: string): string {
  const cleaned = id.replace(/[^a-zA-Z0-9_-]/g, '_');
  return cleaned || 'default-profile';
}

function canonicalizeDir(dirPath: string): string {
  try {
    return fs.realpathSync(dirPath);
  } catch {
    const parent = path.dirname(dirPath);
    if (parent && parent !== dirPath) {
      try {
        return path.join(fs.realpathSync(parent), path.basename(dirPath));
      } catch {
        return dirPath;
      }
    }
    return dirPath;
  }
}

export function getProfileHomeDir(
  account: Pick<AccountProfile, 'id' | 'isolationMode'>,
  profilesRootDir: string,
  realHome = os.homedir(),
): string {
  if (account.isolationMode === 'system') {
    return canonicalizeDir(realHome);
  }
  const safeId = sanitizeProfileId(account.id);
  return canonicalizeDir(path.join(profilesRootDir, safeId));
}

export interface BuiltProfileEnv {
  profileHome: string;
  env: NodeJS.ProcessEnv;
  envPreview: Record<string, string>;
}

/**
 * Construct isolated environment variables for an account slot across macOS, Linux, and Windows.
 */
export function buildProfileEnv(
  account: Pick<AccountProfile, 'id' | 'isolationMode'>,
  options: {
    profilesRootDir: string;
    realHome?: string;
    baseEnv?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
  },
): BuiltProfileEnv {
  const platform = options.platform ?? process.platform;
  const realHome = canonicalizeDir(options.realHome ?? os.homedir());
  const baseEnv = options.baseEnv ?? buildBaseEnv();
  const profileHome = getProfileHomeDir(account, options.profilesRootDir, realHome);

  if (account.isolationMode === 'system') {
    const envPreview: Record<string, string> = {
      HOME: realHome,
      ...(platform === 'win32'
        ? {
            USERPROFILE: realHome,
            APPDATA: path.join(realHome, 'AppData', 'Roaming'),
            LOCALAPPDATA: path.join(realHome, 'AppData', 'Local'),
          }
        : {}),
      ...(platform === 'darwin' ? { CFFIXED_USER_HOME: realHome } : {}),
      AGY_PROFILE_ID: account.id,
      AGY_PROFILE_MODE: 'system',
    };
    return {
      profileHome: realHome,
      env: {
        ...baseEnv,
        ...envPreview,
      },
      envPreview,
    };
  }

  const envPreview: Record<string, string> = {
    HOME: profileHome,
    ...(platform === 'win32'
      ? {
          USERPROFILE: profileHome,
          APPDATA: path.join(profileHome, 'AppData', 'Roaming'),
          LOCALAPPDATA: path.join(profileHome, 'AppData', 'Local'),
        }
      : {}),
    ...(platform === 'darwin' ? { CFFIXED_USER_HOME: profileHome } : {}),
    XDG_CONFIG_HOME: path.join(profileHome, '.config'),
    XDG_DATA_HOME: path.join(profileHome, '.local', 'share'),
    XDG_CACHE_HOME: path.join(profileHome, '.cache'),
    AGY_PROFILE_ID: account.id,
    AGY_PROFILE_MODE: 'isolated',
  };

  return {
    profileHome,
    env: {
      ...baseEnv,
      ...envPreview,
    },
    envPreview,
  };
}

function safeSymlink(targetPath: string, linkPath: string): void {
  if (!fs.existsSync(targetPath)) {
    return;
  }

  try {
    const stat = fs.lstatSync(linkPath);
    if (stat.isSymbolicLink()) {
      const existing = fs.readlinkSync(linkPath);
      if (existing === targetPath) {
        return;
      }
      fs.unlinkSync(linkPath);
    } else {
      // Do not overwrite real user files/directories created in the profile
      return;
    }
  } catch {
    // linkPath does not exist yet
  }

  fs.mkdirSync(path.dirname(linkPath), { recursive: true });
  const kind = fs.statSync(targetPath).isDirectory() ? 'dir' : 'file';
  createCrossPlatformSymlink(targetPath, linkPath, kind);
}

function statRegularFile(filePath: string): fs.Stats | null {
  try {
    const stat = fs.lstatSync(filePath);
    return !stat.isSymbolicLink() && stat.isFile() ? stat : null;
  } catch {
    return null;
  }
}

function writeRegularBufferAtomic(filePath: string, content: Buffer, mode = 0o600): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmpPath, content, { mode });
    fs.chmodSync(tmpPath, mode);
    fs.renameSync(tmpPath, filePath);
  } catch (err) {
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }
}

function writeRegularFileAtomic(filePath: string, content: string, mode = 0o600): void {
  writeRegularBufferAtomic(filePath, Buffer.from(content, 'utf8'), mode);
}

function mergeDirectoryContentsRecursive(srcDir: string, dstDir: string): void {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const srcEntry = path.join(srcDir, entry.name);
    const dstEntry = path.join(dstDir, entry.name);
    if (entry.isSymbolicLink()) continue;

    let srcStat: fs.Stats;
    try {
      srcStat = fs.lstatSync(srcEntry);
    } catch {
      continue;
    }
    if (srcStat.isSymbolicLink()) continue;

    let dstStat: fs.Stats | null = null;
    try {
      dstStat = fs.lstatSync(dstEntry);
    } catch {
      dstStat = null;
    }

    if (srcStat.isDirectory()) {
      if (!dstStat) {
        fs.cpSync(srcEntry, dstEntry, { recursive: true });
      } else if (!dstStat.isSymbolicLink() && dstStat.isDirectory()) {
        mergeDirectoryContentsRecursive(srcEntry, dstEntry);
      }
      continue;
    }

    if (srcStat.isFile()) {
      if (!dstStat) {
        fs.mkdirSync(path.dirname(dstEntry), { recursive: true });
        fs.copyFileSync(srcEntry, dstEntry);
      } else if (
        !dstStat.isSymbolicLink() &&
        dstStat.isFile() &&
        srcStat.size > 0 &&
        srcStat.mtimeMs > dstStat.mtimeMs
      ) {
        fs.copyFileSync(srcEntry, dstEntry);
      }
    }
  }
}

/**
 * Link a shared directory from `realTargetDir` into `profileLinkPath`.
 * If `profileLinkPath` is already a real directory (e.g. an older isolated slot),
 * recursively merge any missing or newer entries back into `realTargetDir` before
 * replacing it with a symlink.
 * Returns true if the symlink was newly created or replaced.
 */
function linkSharedDirWithMerge(realTargetDir: string, profileLinkPath: string): boolean {
  fs.mkdirSync(realTargetDir, { recursive: true });

  let stat: fs.Stats | null = null;
  try {
    stat = fs.lstatSync(profileLinkPath);
  } catch {
    stat = null;
  }

  if (stat) {
    if (stat.isSymbolicLink()) {
      const existing = fs.readlinkSync(profileLinkPath);
      if (existing === realTargetDir) {
        return false;
      }
      fs.unlinkSync(profileLinkPath);
      createCrossPlatformSymlink(realTargetDir, profileLinkPath, 'dir');
      return true;
    }

    if (stat.isDirectory()) {
      mergeDirectoryContentsRecursive(profileLinkPath, realTargetDir);
      fs.rmSync(profileLinkPath, { recursive: true, force: true });
      createCrossPlatformSymlink(realTargetDir, profileLinkPath, 'dir');
      return true;
    }

    return false;
  }

  fs.mkdirSync(path.dirname(profileLinkPath), { recursive: true });
  createCrossPlatformSymlink(realTargetDir, profileLinkPath, 'dir');
  return true;
}

const CONFIG_SYNC_MARKER_FILENAME = '.agy-manager-config-synced';

export type ProfileConfigSyncMode = 'sync-default' | 'pull-from-host';

function collectPrismRegularConfigFilenames(
  realConfigDir: string,
  profileConfigDir: string,
): string[] {
  const names = new Set<string>(PRISM_REGULAR_CONFIG_FILES);
  const dynamicPattern = /^obsidian-prism-[a-z0-9-]+\.json$/i;
  for (const dir of [realConfigDir, profileConfigDir]) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (entry === PRISM_USAGE_ROLLUP_CACHE_FILENAME) continue;
        if (dynamicPattern.test(entry)) {
          names.add(entry);
        }
      }
    } catch {
      // ignore unreadable dir
    }
  }
  return Array.from(names);
}

/**
 * Sync Obsidian Prism JSON configs as regular `0o600` files (never symlinks,
 * because Obsidian Prism enforces anti-symlink checks on `.gemini/config/obsidian-prism-*.json`).
 */
function syncPrismRegularConfigFiles(
  realConfigDir: string,
  profileConfigDir: string,
  options: {
    isProfileInUse: boolean;
    direction?: 'bidirectional' | 'to-host' | 'to-slot';
    authoritative?: boolean;
  },
): void {
  const direction = options.direction ?? 'bidirectional';
  const filenames = collectPrismRegularConfigFilenames(realConfigDir, profileConfigDir);

  for (const filename of filenames) {
    const realFile = path.join(realConfigDir, filename);
    const profileFile = path.join(profileConfigDir, filename);

    if (!options.isProfileInUse) {
      unlinkIfSymlink(profileFile);
    }

    let realStat = statRegularFile(realFile);
    let profileStat = statRegularFile(profileFile);

    if (
      (direction === 'bidirectional' || direction === 'to-host') &&
      !options.isProfileInUse &&
      profileStat &&
      profileStat.size > 0
    ) {
      const shouldPush =
        Boolean(options.authoritative) || !realStat || profileStat.mtimeMs > realStat.mtimeMs;
      if (shouldPush) {
        const content = fs.readFileSync(profileFile, 'utf8');
        const realContent = realStat ? fs.readFileSync(realFile, 'utf8') : null;
        if (realContent !== content) {
          writeRegularFileAtomic(realFile, content, 0o600);
          realStat = statRegularFile(realFile);
        }
      }
    }

    if ((direction === 'bidirectional' || direction === 'to-slot') && realStat) {
      const shouldCopyToSlot =
        !profileStat ||
        (!options.isProfileInUse &&
          (Boolean(options.authoritative) ||
            profileStat.size === 0 ||
            realStat.mtimeMs > profileStat.mtimeMs ||
            realStat.size !== profileStat.size));
      if (shouldCopyToSlot) {
        const content = fs.readFileSync(realFile, 'utf8');
        const profileContent = profileStat ? fs.readFileSync(profileFile, 'utf8') : null;
        if (profileContent !== content) {
          writeRegularFileAtomic(profileFile, content, 0o600);
        }
      }
    }
  }
}

type RollupCacheRecord = {
  lastModifiedSec?: number;
  stepCount?: number;
  [key: string]: unknown;
};

function parseUsageRollupScopes(filePath: string): Map<string, Map<string, RollupCacheRecord>> | null {
  const st = statRegularFile(filePath);
  if (!st || st.size === 0) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const obj = raw as Record<string, unknown>;
    const scopes = new Map<string, Map<string, RollupCacheRecord>>();

    const addBucket = (scopeKey: string, bucketRaw: unknown) => {
      if (!bucketRaw || typeof bucketRaw !== 'object' || Array.isArray(bucketRaw)) return;
      let bucket = scopes.get(scopeKey);
      if (!bucket) {
        bucket = new Map();
        scopes.set(scopeKey, bucket);
      }
      for (const [convId, val] of Object.entries(bucketRaw as Record<string, unknown>)) {
        if (val && typeof val === 'object' && !Array.isArray(val)) {
          bucket.set(convId.toLowerCase(), val as RollupCacheRecord);
        }
      }
    };

    if (obj.version === 2 && obj.scopes && typeof obj.scopes === 'object' && !Array.isArray(obj.scopes)) {
      for (const [scopeKey, bucketRaw] of Object.entries(obj.scopes as Record<string, unknown>)) {
        addBucket(scopeKey, bucketRaw);
      }
    } else {
      addBucket('local', obj);
    }

    return scopes;
  } catch {
    return null;
  }
}

/**
 * Losslessly merge and sync `obsidian-prism-usage-rollup-cache.json` across `realHome`
 * and an isolated slot while keeping both copies regular `0o600` non-symlink files.
 */
function mergeAndSyncPrismUsageRollupCache(
  realConfigDir: string,
  profileConfigDir: string,
  isProfileInUse: boolean,
): void {
  const realFile = path.join(realConfigDir, PRISM_USAGE_ROLLUP_CACHE_FILENAME);
  const profileFile = path.join(profileConfigDir, PRISM_USAGE_ROLLUP_CACHE_FILENAME);

  unlinkIfSymlink(profileFile);

  const realScopes = parseUsageRollupScopes(realFile);
  const profileScopes = parseUsageRollupScopes(profileFile);
  if (!realScopes && !profileScopes) {
    return;
  }

  const merged = new Map<string, Map<string, RollupCacheRecord>>();
  const mergeFrom = (src: Map<string, Map<string, RollupCacheRecord>> | null) => {
    if (!src) return;
    for (const [scopeKey, bucket] of src.entries()) {
      let targetBucket = merged.get(scopeKey);
      if (!targetBucket) {
        targetBucket = new Map();
        merged.set(scopeKey, targetBucket);
      }
      for (const [convId, candidate] of bucket.entries()) {
        const existing = targetBucket.get(convId);
        if (!existing) {
          targetBucket.set(convId, candidate);
          continue;
        }
        const candSec = Number(candidate.lastModifiedSec ?? 0);
        const curSec = Number(existing.lastModifiedSec ?? 0);
        const candSteps = Number(candidate.stepCount ?? 0);
        const curSteps = Number(existing.stepCount ?? 0);
        if (candSec > curSec || (candSec === curSec && candSteps > curSteps)) {
          targetBucket.set(convId, candidate);
        }
      }
    }
  };

  mergeFrom(realScopes);
  mergeFrom(profileScopes);

  const serializedScopes: Record<string, Record<string, RollupCacheRecord>> = {};
  for (const [scopeKey, bucket] of merged.entries()) {
    if (bucket.size === 0) continue;
    serializedScopes[scopeKey] = Object.fromEntries(bucket.entries());
  }

  const payload = JSON.stringify({ version: 2, scopes: serializedScopes }, null, 2) + '\n';
  const writeIfDifferent = (filePath: string) => {
    try {
      if (statRegularFile(filePath) && fs.readFileSync(filePath, 'utf8') === payload) {
        return;
      }
    } catch {
      // proceed to write
    }
    writeRegularFileAtomic(filePath, payload, 0o600);
  };

  writeIfDifferent(realFile);
  if (!isProfileInUse || !statRegularFile(profileFile)) {
    writeIfDifferent(profileFile);
  }
}

function readJsonObjectRegular(filePath: string): Record<string, unknown> | null {
  if (!statRegularFile(filePath)) return null;
  try {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '').trim();
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const SENSITIVE_KEY_EXACT = new Set([
  'auth',
  'oauth',
  'token',
  'tokens',
  'accesstoken',
  'refreshtoken',
  'idtoken',
  'secret',
  'secrets',
  'credential',
  'credentials',
  'password',
  'passwd',
  'cookie',
  'cookies',
  'apikey',
  'privatekey',
  'accountemail',
  'useremail',
  'email',
  'security',
]);

function isSensitiveConfigKey(key: string): boolean {
  const lower = key.toLowerCase();
  if (SENSITIVE_KEY_EXACT.has(lower)) return true;
  return /(?:oauth|accesstoken|refreshtoken|idtoken|apikey|privatekey|clientsecret|password|passwd|credential|accountemail|useremail|lastlogin|loginusername|cookies?)/i.test(
    key,
  );
}

function sanitizeConfigObject(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (isSensitiveConfigKey(k)) continue;
    out[k] = sanitizeConfigValue(v);
  }
  return out;
}

function sanitizeConfigValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeConfigValue(item));
  }
  if (isPlainObject(value)) {
    return sanitizeConfigObject(value);
  }
  return value;
}

function extractSensitiveEntries(obj: Record<string, unknown> | null): Record<string, unknown> {
  if (!obj) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (isSensitiveConfigKey(k)) {
      out[k] = v;
    }
  }
  return out;
}

function writeJsonIfChanged(filePath: string, obj: Record<string, unknown>, mode = 0o600): void {
  const nextRaw = JSON.stringify(obj, null, 2) + '\n';
  try {
    if (statRegularFile(filePath)) {
      const prevRaw = fs.readFileSync(filePath, 'utf8');
      if (prevRaw === nextRaw) {
        return;
      }
    }
  } catch {
    // proceed to write
  }
  writeRegularFileAtomic(filePath, nextRaw, mode);
}

/**
 * Sync non-secret Antigravity software configuration in `.gemini/config/config.json`
 * (`plugins`, `sidecars`, and sanitized `userSettings`) between `srcConfigDir` and `dstConfigDir`.
 * Strictly strips any auth/account/email/token/secret fields and preserves any local sensitive
 * or non-allowlisted fields in destination.
 */
function syncGeminiConfigJson(
  srcConfigDir: string,
  dstConfigDir: string,
  options: {
    authoritative: boolean;
    replaceKeys: boolean;
    realConfigDir: string;
  },
): void {
  const srcCfgPath = path.join(srcConfigDir, 'config.json');
  const dstCfgPath = path.join(dstConfigDir, 'config.json');

  const srcStat = statRegularFile(srcCfgPath);
  if (!srcStat) return;

  if (fs.existsSync(dstCfgPath)) {
    try {
      if (fs.lstatSync(dstCfgPath).isSymbolicLink()) return;
    } catch {
      return;
    }
  }

  const srcObj = readJsonObjectRegular(srcCfgPath);
  if (!srcObj) return;

  const dstStat = statRegularFile(dstCfgPath);
  const dstObj = readJsonObjectRegular(dstCfgPath) ?? {};
  const srcIsNewer = !dstStat || srcStat.mtimeMs > dstStat.mtimeMs;
  const shouldOverwriteValues = options.authoritative || srcIsNewer;

  const srcPlugins = isPlainObject(srcObj.plugins) ? sanitizeConfigObject(srcObj.plugins) : null;
  const srcSidecars = isPlainObject(srcObj.sidecars) ? sanitizeConfigObject(srcObj.sidecars) : null;
  const hasSrcUserSettings = isPlainObject(srcObj.userSettings);
  const sanitizedSrcUserSettings = hasSrcUserSettings
    ? sanitizeConfigObject(srcObj.userSettings as Record<string, unknown>)
    : null;

  if (!srcPlugins && !srcSidecars && !sanitizedSrcUserSettings) {
    return;
  }

  const nextDst: Record<string, unknown> = { ...dstObj };

  if (srcPlugins) {
    const dstPlugins = isPlainObject(dstObj.plugins)
      ? { ...(dstObj.plugins as Record<string, unknown>) }
      : {};
    let mergedPlugins: Record<string, unknown>;

    if (options.authoritative && options.replaceKeys) {
      mergedPlugins = { ...srcPlugins };
    } else if (shouldOverwriteValues) {
      mergedPlugins = { ...dstPlugins, ...srcPlugins };
      // Prune uninstalled marketplace plugins whose directory no longer exists in realConfigDir
      for (const [pluginId, pluginVal] of Object.entries(dstPlugins)) {
        if (pluginId in srcPlugins) continue;
        if (isPlainObject(pluginVal) && 'installedFrom' in pluginVal) {
          const pluginDir = path.join(options.realConfigDir, 'plugins', pluginId);
          if (!fs.existsSync(pluginDir)) {
            delete mergedPlugins[pluginId];
          }
        }
      }
    } else {
      mergedPlugins = { ...dstPlugins };
      for (const [pluginId, pluginVal] of Object.entries(srcPlugins)) {
        if (!(pluginId in mergedPlugins)) {
          mergedPlugins[pluginId] = pluginVal;
        }
      }
    }
    nextDst.plugins = mergedPlugins;
  }

  if (srcSidecars) {
    const dstSidecars = isPlainObject(dstObj.sidecars)
      ? { ...(dstObj.sidecars as Record<string, unknown>) }
      : {};
    let mergedSidecars: Record<string, unknown>;

    if (options.authoritative && options.replaceKeys) {
      mergedSidecars = { ...srcSidecars };
    } else if (shouldOverwriteValues) {
      mergedSidecars = { ...dstSidecars, ...srcSidecars };
    } else {
      mergedSidecars = { ...dstSidecars };
      for (const [sidecarId, sidecarVal] of Object.entries(srcSidecars)) {
        if (!(sidecarId in mergedSidecars)) {
          mergedSidecars[sidecarId] = sidecarVal;
        }
      }
    }
    nextDst.sidecars = mergedSidecars;
  }

  if (sanitizedSrcUserSettings) {
    const srcRawUserSettingsKeys = Object.keys(srcObj.userSettings as Record<string, unknown>);
    const srcHadOnlySensitiveUserSettings =
      srcRawUserSettingsKeys.length > 0 && Object.keys(sanitizedSrcUserSettings).length === 0;

    if (!srcHadOnlySensitiveUserSettings) {
      const dstRawUserSettings = isPlainObject(dstObj.userSettings)
        ? (dstObj.userSettings as Record<string, unknown>)
        : null;
      const dstSensitive = extractSensitiveEntries(dstRawUserSettings);
      const dstSanitized = dstRawUserSettings ? sanitizeConfigObject(dstRawUserSettings) : {};

      let mergedUserSettings: Record<string, unknown>;
      if (options.authoritative && options.replaceKeys) {
        mergedUserSettings = { ...sanitizedSrcUserSettings, ...dstSensitive };
      } else if (shouldOverwriteValues) {
        mergedUserSettings = { ...dstSanitized, ...sanitizedSrcUserSettings, ...dstSensitive };
      } else {
        mergedUserSettings = { ...sanitizedSrcUserSettings, ...dstSanitized, ...dstSensitive };
      }

      if (Object.keys(mergedUserSettings).length > 0) {
        nextDst.userSettings = mergedUserSettings;
      } else if (dstRawUserSettings && options.authoritative && options.replaceKeys) {
        delete nextDst.userSettings;
      }
    }
  }

  if (
    !dstStat ||
    JSON.stringify(nextDst) !== JSON.stringify(dstObj)
  ) {
    writeJsonIfChanged(dstCfgPath, nextDst, 0o600);
  }
}

function isAppStorageKeyExcluded(key: string): boolean {
  if (isSensitiveConfigKey(key)) return true;
  if (key.startsWith('agy.onboarding.lastLogin')) return true;
  if (key.startsWith('jetski.browser.history.persist:')) return true;
  if (/(?:lastlogin|gcptos|authstate|accountid|userid)/i.test(key)) return true;
  return false;
}

function isAppStorageLayoutKey(key: string): boolean {
  return key.startsWith('antigravity-multi-conversation-layout-');
}

const APP_STORAGE_LAYOUT_UUID_RE =
  /^antigravity-multi-conversation-layout-v3-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function extractLayoutConversationUuid(key: string): string | null {
  const m = key.match(APP_STORAGE_LAYOUT_UUID_RE);
  return m ? m[1].toLowerCase() : null;
}

function pruneDeletedConversationPanesJson(
  rawVal: unknown,
  existingIds: ReadonlySet<string>,
): unknown {
  if (typeof rawVal !== 'string' || !rawVal.includes('conversationPanes')) {
    return rawVal;
  }
  try {
    const parsed = JSON.parse(rawVal) as unknown;
    if (!isPlainObject(parsed) || !isPlainObject(parsed.conversationPanes)) {
      return rawVal;
    }
    const panes = parsed.conversationPanes as Record<string, unknown>;
    let changed = false;
    for (const key of Object.keys(panes)) {
      if (CONVERSATION_UUID_RE.test(key) && !existingIds.has(key.toLowerCase())) {
        delete panes[key];
        changed = true;
      }
    }
    return changed ? JSON.stringify(parsed) : rawVal;
  } catch {
    return rawVal;
  }
}

function pruneDeletedKeysFromAppStorageFile(
  appStoragePath: string,
  existingIds: ReadonlySet<string>,
): void {
  const st = statRegularFile(appStoragePath);
  if (!st || st.size === 0) return;
  const obj = readJsonObjectRegular(appStoragePath);
  if (!obj) return;

  let changed = false;
  const nextObj: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    const layoutUuid = extractLayoutConversationUuid(k);
    if (layoutUuid && !existingIds.has(layoutUuid)) {
      changed = true;
      continue;
    }
    if (k === 'aux-pane-session' || k === 'aux-pane-v2-session') {
      const pruned = pruneDeletedConversationPanesJson(v, existingIds);
      if (pruned !== v) {
        changed = true;
      }
      nextObj[k] = pruned;
      continue;
    }
    nextObj[k] = v;
  }

  if (changed) {
    writeJsonIfChanged(appStoragePath, nextObj, 0o600);
  }
}

function isAppStorageConversationKey(key: string): boolean {
  return (
    key === 'projectsOrder' ||
    key === 'new-convo-last-selected-project' ||
    key === 'new-convo-magic-workspace-selected' ||
    key === 'comments' ||
    key === 'aux-pane-session' ||
    key === 'aux-pane-v2-session' ||
    isAppStorageLayoutKey(key)
  );
}

/**
 * Sync Antigravity Electron UI settings stored in `<AntigravityUserDataDir>/app_storage.json`
 * (shortcuts, keepComputerAwake, screenReaderMode, sidebar/pane widths, link target, theme surface,
 * onboarding dismissal, project order, etc.) while strictly isolating per-account login/ToS keys
 * and pruning stale deleted conversation layout/pane entries.
 */
function syncAppStorageJson(
  srcUserDataDir: string,
  dstUserDataDir: string,
  options: {
    authoritative: boolean;
    replaceKeys: boolean;
    syncUiPrefs: boolean;
    syncConversationState: boolean;
    existingConversationIds?: ReadonlySet<string>;
  },
): void {
  if (!options.syncUiPrefs && !options.syncConversationState) return;

  const srcPath = path.join(srcUserDataDir, 'app_storage.json');
  const dstPath = path.join(dstUserDataDir, 'app_storage.json');

  const srcStat = statRegularFile(srcPath);
  if (!srcStat) return;

  unlinkIfSymlink(dstPath);

  const srcObj = readJsonObjectRegular(srcPath);
  if (!srcObj) return;

  const existingIds = options.syncConversationState ? options.existingConversationIds : undefined;
  const isDeletedLayoutKey = (key: string): boolean => {
    if (!existingIds) return false;
    const layoutUuid = extractLayoutConversationUuid(key);
    return Boolean(layoutUuid && !existingIds.has(layoutUuid));
  };

  const isKeySyncable = (key: string): boolean => {
    if (isAppStorageKeyExcluded(key)) return false;
    if (isDeletedLayoutKey(key)) return false;
    if (isAppStorageConversationKey(key)) return options.syncConversationState;
    return options.syncUiPrefs;
  };

  const syncableSrcEntries = Object.entries(srcObj).filter(([k]) => isKeySyncable(k));
  if (syncableSrcEntries.length === 0) return;

  const dstStat = statRegularFile(dstPath);
  const dstObj = readJsonObjectRegular(dstPath) ?? {};
  const srcIsNewer = !dstStat || srcStat.mtimeMs > dstStat.mtimeMs;
  const shouldOverwriteValues = options.authoritative || srcIsNewer;

  const nextDst: Record<string, unknown> = {};

  // First keep all destination keys that are excluded (per-account/sensitive), belong to an unsynced
  // category, are still-active conversation layouts, or should be preserved in overlay/non-authoritative mode.
  for (const [k, v] of Object.entries(dstObj)) {
    if (isDeletedLayoutKey(k)) {
      continue;
    }
    if (
      !isKeySyncable(k) ||
      isAppStorageLayoutKey(k) ||
      !(options.authoritative && options.replaceKeys)
    ) {
      nextDst[k] = v;
    }
  }

  for (const [k, v] of syncableSrcEntries) {
    if (shouldOverwriteValues || !(k in nextDst)) {
      nextDst[k] = v;
    }
  }

  if (existingIds) {
    for (const paneKey of ['aux-pane-session', 'aux-pane-v2-session']) {
      if (paneKey in nextDst) {
        nextDst[paneKey] = pruneDeletedConversationPanesJson(nextDst[paneKey], existingIds);
      }
    }
  }

  if (!dstStat || JSON.stringify(nextDst) !== JSON.stringify(dstObj)) {
    writeJsonIfChanged(dstPath, nextDst, 0o600);
  }
}

function syncWindowStateJson(
  srcUserDataDir: string,
  dstUserDataDir: string,
  options: { authoritative: boolean },
): void {
  const srcPath = path.join(srcUserDataDir, 'window_state.json');
  const dstPath = path.join(dstUserDataDir, 'window_state.json');

  const srcStat = statRegularFile(srcPath);
  if (!srcStat || srcStat.size === 0) return;

  unlinkIfSymlink(dstPath);

  const srcObj = readJsonObjectRegular(srcPath);
  if (!srcObj || Object.keys(srcObj).length === 0) return;

  const dstStat = statRegularFile(dstPath);
  if (!options.authoritative && dstStat && dstStat.mtimeMs >= srcStat.mtimeMs) {
    return;
  }

  writeJsonIfChanged(dstPath, srcObj, 0o600);
}

function extractPbtxtBlockItems(raw: string, blockName: string, itemKey: string): string[] {
  const blockRe = new RegExp(`\\b${blockName}\\s*:?\\s*\\{([\\s\\S]*?)\\}`, 'g');
  const itemRe = new RegExp(`\\b${itemKey}\\s*:\\s*([^\\s}]+)`, 'g');
  const seen = new Set<string>();
  const items: string[] = [];
  let blockMatch: RegExpExecArray | null;
  while ((blockMatch = blockRe.exec(raw)) !== null) {
    const body = blockMatch[1];
    let itemMatch: RegExpExecArray | null;
    while ((itemMatch = itemRe.exec(body)) !== null) {
      const val = itemMatch[1].trim();
      if (val && !seen.has(val)) {
        seen.add(val);
        items.push(val);
      }
    }
  }
  return items;
}

function replaceOrAppendPbtxtBlock(
  raw: string,
  blockName: string,
  itemKey: string,
  items: string[],
): string {
  if (items.length === 0) return raw;
  const formatted = `${blockName}: {\n${items.map((v) => `  ${itemKey}: ${v}`).join('\n')}\n}`;
  const blockRe = new RegExp(`^[ \\t]*${blockName}\\s*:?\\s*\\{[\\s\\S]*?\\}[ \\t]*$`, 'gm');
  if (blockRe.test(raw)) {
    let replacedFirst = false;
    return raw.replace(blockRe, () => {
      if (!replacedFirst) {
        replacedFirst = true;
        return formatted;
      }
      return '';
    });
  }
  return `${raw.trimEnd()}\n${formatted}\n`;
}

/**
 * Merge Antigravity's `antigravity_state.pbtxt` (onboarding completion, seen NUX tooltips,
 * last selected agent model, product skin, migrations) from `srcRaw` onto `dstRaw`,
 * strictly keeping destination's own `installation_uuid` and unioning NUX/onboarding sets.
 */
export function mergeAntigravityStatePbtxt(srcRaw: string, dstRaw: string | null): string {
  const dstText = dstRaw ?? '';
  let result = srcRaw
    .replace(/\r\n/g, '\n')
    .replace(
      /^[ \t]*(?:auth|oauth|token|secret|credential|password|cookie|email|account)\w*\s*:.*$/gim,
      '',
    );

  // Preserve destination's installation_uuid (or omit so a brand-new slot generates its own).
  const dstUuidMatch = dstText.match(/^[ \t]*installation_uuid\s*:\s*"[^"]*"[ \t]*$/m);
  const srcUuidRe = /^[ \t]*installation_uuid\s*:\s*"[^"]*"[ \t]*$/gm;
  if (dstUuidMatch) {
    if (srcUuidRe.test(result)) {
      result = result.replace(srcUuidRe, dstUuidMatch[0]);
    } else {
      result = `${result.trimEnd()}\n${dstUuidMatch[0]}\n`;
    }
  } else {
    result = result.replace(srcUuidRe, '');
  }

  // Union seen_nuxs uids across both files so dismissed tooltips never re-appear.
  const mergedUids = Array.from(
    new Set([
      ...extractPbtxtBlockItems(result, 'seen_nuxs', 'uids'),
      ...extractPbtxtBlockItems(dstText, 'seen_nuxs', 'uids'),
    ]),
  );
  if (mergedUids.length > 0) {
    result = replaceOrAppendPbtxtBlock(result, 'seen_nuxs', 'uids', mergedUids);
  }

  // Union post_onboarding completed_steps across both files.
  const mergedSteps = Array.from(
    new Set([
      ...extractPbtxtBlockItems(result, 'post_onboarding', 'completed_steps'),
      ...extractPbtxtBlockItems(dstText, 'post_onboarding', 'completed_steps'),
    ]),
  );
  if (mergedSteps.length > 0) {
    result = replaceOrAppendPbtxtBlock(result, 'post_onboarding', 'completed_steps', mergedSteps);
  }

  // Preserve destination's product_skin if source does not explicitly specify one.
  if (!/^[ \t]*product_skin\s*:/m.test(result)) {
    const dstSkinMatch = dstText.match(/^[ \t]*product_skin\s*:\s*\S+[ \t]*$/m);
    if (dstSkinMatch) {
      result = `${result.trimEnd()}\n${dstSkinMatch[0]}\n`;
    }
  }

  return result.replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

function syncAntigravityStatePbtxt(
  srcAntigravityDir: string,
  dstAntigravityDir: string,
  options: { authoritative: boolean },
): void {
  const srcPath = path.join(srcAntigravityDir, 'antigravity_state.pbtxt');
  const dstPath = path.join(dstAntigravityDir, 'antigravity_state.pbtxt');

  const srcStat = statRegularFile(srcPath);
  if (!srcStat || srcStat.size === 0) return;

  unlinkIfSymlink(dstPath);

  const dstStat = statRegularFile(dstPath);
  if (!options.authoritative && dstStat && dstStat.mtimeMs >= srcStat.mtimeMs) {
    return;
  }

  const srcRaw = fs.readFileSync(srcPath, 'utf8');
  const dstRaw = dstStat ? fs.readFileSync(dstPath, 'utf8') : null;
  const merged = mergeAntigravityStatePbtxt(srcRaw, dstRaw);
  if (dstRaw !== merged) {
    writeRegularFileAtomic(dstPath, merged, 0o600);
  }
}

/**
 * Sync non-sensitive keys (such as `mcpServers` and `hooks`) from `~/.gemini/settings.json`
 * while strictly excluding `security` / auth keys and preserving destination's own local `security`.
 */
function syncGeminiCliSettingsJson(
  srcGeminiDir: string,
  dstGeminiDir: string,
  options: { authoritative: boolean; replaceKeys: boolean },
): void {
  const srcPath = path.join(srcGeminiDir, 'settings.json');
  const dstPath = path.join(dstGeminiDir, 'settings.json');

  const srcStat = statRegularFile(srcPath);
  if (!srcStat) return;

  unlinkIfSymlink(dstPath);

  const srcObj = readJsonObjectRegular(srcPath);
  if (!srcObj) return;

  const sanitizedSrc = sanitizeConfigObject(srcObj);
  if (Object.keys(sanitizedSrc).length === 0) return;

  const dstStat = statRegularFile(dstPath);
  const dstObj = readJsonObjectRegular(dstPath) ?? {};
  const dstSensitive = extractSensitiveEntries(dstObj);
  const dstSanitized = sanitizeConfigObject(dstObj);
  const srcIsNewer = !dstStat || srcStat.mtimeMs > dstStat.mtimeMs;
  const shouldOverwrite = options.authoritative || srcIsNewer;

  let nextDst: Record<string, unknown>;
  if (options.authoritative && options.replaceKeys) {
    nextDst = { ...sanitizedSrc, ...dstSensitive };
  } else if (shouldOverwrite) {
    nextDst = { ...dstSanitized, ...sanitizedSrc, ...dstSensitive };
  } else {
    nextDst = { ...sanitizedSrc, ...dstSanitized, ...dstSensitive };
  }

  if (!dstStat || JSON.stringify(nextDst) !== JSON.stringify(dstObj)) {
    writeJsonIfChanged(dstPath, nextDst, 0o600);
  }
}

function syncRegularTextFile(
  srcPath: string,
  dstPath: string,
  options: { authoritative: boolean; mode?: number },
): void {
  const srcStat = statRegularFile(srcPath);
  if (!srcStat || srcStat.size === 0) return;

  unlinkIfSymlink(dstPath);

  const dstStat = statRegularFile(dstPath);
  if (!options.authoritative && dstStat && dstStat.mtimeMs >= srcStat.mtimeMs) {
    return;
  }

  const content = fs.readFileSync(srcPath);
  if (dstStat) {
    try {
      if (fs.readFileSync(dstPath).equals(content)) return;
    } catch {
      // proceed to write
    }
  }
  writeRegularBufferAtomic(dstPath, content, options.mode ?? 0o600);
}

/**
 * Sync VS Code / Antigravity IDE user settings (`User/settings.json`, `User/keybindings.json`,
 * `User/snippets`, `~/.antigravity/argv.json`, `~/.antigravity/extensions`) only when present.
 * Never touches `User/globalStorage` or `User/workspaceStorage`.
 */
function syncIdeUserSettings(
  srcHome: string,
  dstHome: string,
  srcUserDataDir: string,
  dstUserDataDir: string,
  realHome: string,
  profileHome: string,
  options: { authoritative: boolean; platform: NodeJS.Platform },
): void {
  const srcUserDir = path.join(srcUserDataDir, 'User');
  const dstUserDir = path.join(dstUserDataDir, 'User');

  for (const filename of ['settings.json', 'keybindings.json']) {
    syncRegularTextFile(path.join(srcUserDir, filename), path.join(dstUserDir, filename), {
      authoritative: options.authoritative,
      mode: 0o644,
    });
  }

  const realUserDataDir = resolveAntigravityUserDataDir(realHome, options.platform);
  const profileUserDataDir = resolveAntigravityUserDataDir(
    profileHome,
    options.platform,
    path.basename(realUserDataDir),
  );
  const realSnippetsDir = path.join(realUserDataDir, 'User', 'snippets');
  const profileSnippetsDir = path.join(profileUserDataDir, 'User', 'snippets');
  if (fs.existsSync(realSnippetsDir) || fs.existsSync(profileSnippetsDir)) {
    linkSharedDirWithMerge(realSnippetsDir, profileSnippetsDir);
  }

  syncRegularTextFile(
    path.join(srcHome, '.antigravity', 'argv.json'),
    path.join(dstHome, '.antigravity', 'argv.json'),
    { authoritative: options.authoritative, mode: 0o644 },
  );

  const realExtensionsDir = path.join(realHome, '.antigravity', 'extensions');
  const profileExtensionsDir = path.join(profileHome, '.antigravity', 'extensions');
  if (fs.existsSync(realExtensionsDir) || fs.existsSync(profileExtensionsDir)) {
    linkSharedDirWithMerge(realExtensionsDir, profileExtensionsDir);
  }
}

function unlinkSharedDirIfSymlink(profileLinkPath: string): void {
  try {
    const stat = fs.lstatSync(profileLinkPath);
    if (stat.isSymbolicLink()) {
      fs.unlinkSync(profileLinkPath);
      fs.mkdirSync(profileLinkPath, { recursive: true });
    }
  } catch {
    // does not exist
  }
}

function isEffectivelyEmptySharedFile(filePath: string, size: number): boolean {
  if (size === 0) return true;
  if (size > 16) return false;
  try {
    const trimmed = fs.readFileSync(filePath, 'utf8').trim();
    return trimmed === '' || trimmed === '{}' || trimmed === '[]';
  } catch {
    return false;
  }
}

/**
 * Link a shared file from `realFilePath` into `profileFilePath`, recovering cleanly when
 * Antigravity replaces a symlink with an atomic-written regular file in an isolated slot.
 */
function syncSharedFileWithAtomicRecovery(
  realFilePath: string,
  profileFilePath: string,
  options?: {
    direction?: 'to-host' | 'to-slot';
    authoritative?: boolean;
    isProfileInUse?: boolean;
  },
): void {
  const direction = options?.direction ?? 'to-slot';
  const authoritative = Boolean(options?.authoritative);
  const isProfileInUse = Boolean(options?.isProfileInUse);

  let profileLstat: fs.Stats | null = null;
  try {
    profileLstat = fs.lstatSync(profileFilePath);
  } catch {
    profileLstat = null;
  }

  const realStat = statRegularFile(realFilePath);

  if (profileLstat && !profileLstat.isSymbolicLink() && profileLstat.isFile()) {
    if (!isProfileInUse) {
      const hasMeaningfulContent = !isEffectivelyEmptySharedFile(profileFilePath, profileLstat.size);
      const shouldCopyBackToHost =
        hasMeaningfulContent &&
        (direction === 'to-host'
          ? authoritative || !realStat || profileLstat.mtimeMs > realStat.mtimeMs
          : !authoritative && (!realStat || profileLstat.mtimeMs > realStat.mtimeMs));

      if (shouldCopyBackToHost) {
        const content = fs.readFileSync(profileFilePath);
        writeRegularBufferAtomic(realFilePath, content, 0o600);
      }

      if (fs.existsSync(realFilePath)) {
        fs.unlinkSync(profileFilePath);
        createCrossPlatformSymlink(realFilePath, profileFilePath, 'file');
      }
    }
    return;
  }

  if (!fs.existsSync(realFilePath)) {
    return;
  }

  if (profileLstat?.isSymbolicLink()) {
    if (fs.readlinkSync(profileFilePath) === realFilePath) {
      return;
    }
    fs.unlinkSync(profileFilePath);
  }

  fs.mkdirSync(path.dirname(profileFilePath), { recursive: true });
  createCrossPlatformSymlink(realFilePath, profileFilePath, 'file');
}

function hasConfigSyncMarker(profileHome: string): boolean {
  return statRegularFile(path.join(profileHome, CONFIG_SYNC_MARKER_FILENAME)) !== null;
}

function markConfigSynced(profileHome: string): void {
  const markerPath = path.join(profileHome, CONFIG_SYNC_MARKER_FILENAME);
  if (!statRegularFile(markerPath)) {
    writeRegularFileAtomic(markerPath, 'v1\n', 0o600);
  }
}

/**
 * Flush non-secret Antigravity software configuration from a previously active isolated slot
 * back into the canonical host store (`realHome`) after Antigravity has exited.
 * This ensures switching from Account A -> Account B (or System) preserves every setting,
 * plugin toggle, UI preference, window layout, onboarding state, and rule edited in Account A.
 */
export async function syncProfileConfigToHost(
  profileHomeInput: string,
  options: {
    realHome?: string;
    shareConversationsAndProjects?: boolean;
    shareGlobalCustomizations: boolean;
    authoritative?: boolean;
    platform?: NodeJS.Platform;
    onAudit?: AuditSink;
  },
): Promise<void> {
  const platform = options.platform ?? process.platform;
  const realHome = canonicalizeDir(options.realHome ?? os.homedir());
  const profileHome = canonicalizeDir(profileHomeInput);

  if (!profileHome || profileHome === realHome || !fs.existsSync(profileHome)) {
    return;
  }

  const shareGlobal = options.shareGlobalCustomizations;
  const shareConvos = options.shareConversationsAndProjects !== false;
  if (!shareGlobal && !shareConvos) {
    return;
  }

  const authoritative = Boolean(options.authoritative);
  const replaceKeys = authoritative && hasConfigSyncMarker(profileHome);

  const auditId = crypto.randomUUID();
  const startedAt = Date.now();
  options.onAudit?.({
    id: auditId,
    timestamp: new Date().toISOString(),
    source: 'ENV_ISOLATION',
    operation: 'sync previous slot config -> host',
    status: 'running',
    detail: profileHome,
  });

  try {
    const realGeminiDir = path.join(realHome, '.gemini');
    const profileGeminiDir = path.join(profileHome, '.gemini');
    const realConfigDir = path.join(realGeminiDir, 'config');
    const profileConfigDir = path.join(profileGeminiDir, 'config');
    const realAntigravityDir = path.join(realGeminiDir, 'antigravity');
    const profileAntigravityDir = path.join(profileGeminiDir, 'antigravity');

    const realUserDataDir = resolveAntigravityUserDataDir(realHome, platform);
    const profileUserDataDir = resolveAntigravityUserDataDir(
      profileHome,
      platform,
      path.basename(realUserDataDir),
    );

    if (shareGlobal) {
      for (const item of GEMINI_CONFIG_ITEMS_TO_SHARE) {
        const realItemDir = path.join(realConfigDir, item);
        const profileItemDir = path.join(profileConfigDir, item);
        if (fs.existsSync(realItemDir) || fs.existsSync(profileItemDir)) {
          linkSharedDirWithMerge(realItemDir, profileItemDir);
        }
      }

      syncGeminiConfigJson(profileConfigDir, realConfigDir, {
        authoritative,
        replaceKeys,
        realConfigDir,
      });

      syncPrismRegularConfigFiles(realConfigDir, profileConfigDir, {
        isProfileInUse: false,
        direction: 'to-host',
        authoritative,
      });

      syncSharedFileWithAtomicRecovery(
        path.join(realGeminiDir, 'GEMINI.md'),
        path.join(profileGeminiDir, 'GEMINI.md'),
        { direction: 'to-host', authoritative },
      );

      syncGeminiCliSettingsJson(profileGeminiDir, realGeminiDir, {
        authoritative,
        replaceKeys,
      });

      syncWindowStateJson(profileUserDataDir, realUserDataDir, { authoritative });

      syncAntigravityStatePbtxt(profileAntigravityDir, realAntigravityDir, { authoritative });

      syncIdeUserSettings(
        profileHome,
        realHome,
        profileUserDataDir,
        realUserDataDir,
        realHome,
        profileHome,
        { authoritative, platform },
      );

      markConfigSynced(profileHome);
    }

    const convState = shareConvos ? collectExistingConversationIds(realAntigravityDir) : null;
    const existingConversationIds =
      convState?.hasConversationsDir ? convState.existingIds : undefined;

    syncAppStorageJson(profileUserDataDir, realUserDataDir, {
      authoritative,
      replaceKeys,
      syncUiPrefs: shareGlobal,
      syncConversationState: shareConvos,
      existingConversationIds,
    });

    if (shareConvos) {
      if (fs.existsSync(path.join(profileConfigDir, 'projects'))) {
        linkSharedDirWithMerge(
          path.join(realConfigDir, 'projects'),
          path.join(profileConfigDir, 'projects'),
        );
      }

      syncSharedFileWithAtomicRecovery(
        path.join(realConfigDir, 'mcp_config.json'),
        path.join(profileConfigDir, 'mcp_config.json'),
        { direction: 'to-host', authoritative },
      );

      for (const dirName of ANTIGRAVITY_SHARED_DATA_DIRS) {
        const profileSubDir = path.join(profileAntigravityDir, dirName);
        if (fs.existsSync(profileSubDir)) {
          linkSharedDirWithMerge(path.join(realAntigravityDir, dirName), profileSubDir);
        }
      }

      const profileTelemetryDir = path.join(
        profileAntigravityDir,
        'sidecar_data',
        'obsidian-prism',
        'telemetry',
      );
      if (fs.existsSync(profileTelemetryDir)) {
        linkSharedDirWithMerge(
          path.join(realAntigravityDir, 'sidecar_data', 'obsidian-prism', 'telemetry'),
          profileTelemetryDir,
        );
      }

      for (const fileName of ANTIGRAVITY_SHARED_LEDGER_FILES) {
        syncSharedFileWithAtomicRecovery(
          path.join(realAntigravityDir, fileName),
          path.join(profileAntigravityDir, fileName),
          { direction: 'to-host', authoritative },
        );
      }

      mergeAndSyncPrismUsageRollupCache(realConfigDir, profileConfigDir, false);

      await mergeAndLinkConversationSummaries(realAntigravityDir, profileAntigravityDir, {
        deferIfSlotInUse: false,
        direction: 'to-host',
        authoritative,
        replaceKeys,
      });
    }

    options.onAudit?.({
      id: auditId,
      timestamp: new Date().toISOString(),
      source: 'ENV_ISOLATION',
      operation: 'sync previous slot config -> host',
      status: 'ok',
      durationMs: Date.now() - startedAt,
      detail: `${profileHome} -> ${realHome}`,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    options.onAudit?.({
      id: auditId,
      timestamp: new Date().toISOString(),
      source: 'ENV_ISOLATION',
      operation: 'sync previous slot config -> host',
      status: 'error',
      durationMs: Date.now() - startedAt,
      detail: msg,
    });
    throw err;
  }
}

/**
 * Prune stale deleted GUI conversation caches directly on the canonical host store
 * (useful when exiting or restarting a system-mode Antigravity profile).
 */
export async function pruneHostDeletedConversationCaches(options?: {
  realHome?: string;
  platform?: NodeJS.Platform;
  shareConversationsAndProjects?: boolean;
}): Promise<void> {
  if (options?.shareConversationsAndProjects === false) return;
  const platform = options?.platform ?? process.platform;
  const realHome = canonicalizeDir(options?.realHome ?? os.homedir());
  const realAntigravityDir = path.join(realHome, '.gemini', 'antigravity');
  const { hasConversationsDir, existingIds } = collectExistingConversationIds(realAntigravityDir);
  if (!hasConversationsDir) return;

  const realDb = path.join(realAntigravityDir, 'conversation_summaries.db');
  const realProto = path.join(realAntigravityDir, 'agyhub_summaries_proto.pb');
  const realUserDataDir = resolveAntigravityUserDataDir(realHome, platform);

  await pruneDeletedConversationsFromSummaryDb(realDb, realAntigravityDir);
  pruneDeletedConversationsFromSummaryProtoFile(realProto, realAntigravityDir);
  pruneDeletedKeysFromAppStorageFile(path.join(realUserDataDir, 'app_storage.json'), existingIds);
}

/**
 * Prepare an isolated profile directory on disk:
 * - Creates `.config`, `.cache`, `Library/Keychains`, `Library/Preferences`, `Library/Application Support`
 * - Initializes an isolated `login.keychain-db` strictly under isolated `HOME` + `CFFIXED_USER_HOME`
 * - Optionally shares conversations/projects, global customizations/software configs, and developer dotfiles
 * Never symlinks `.gemini`, `.gemini/antigravity`, or `Library` as a whole, and never reads credentials.
 */
export async function ensureIsolatedProfileReady(
  account: Pick<AccountProfile, 'id' | 'nickname' | 'isolationMode'>,
  options: {
    profilesRootDir: string;
    realHome?: string;
    shareConversationsAndProjects?: boolean;
    shareGlobalCustomizations: boolean;
    symlinkShellConfig: boolean;
    isProfileInUse?: boolean;
    configSyncMode?: ProfileConfigSyncMode;
    skipPushSummariesToHost?: boolean;
    platform?: NodeJS.Platform;
    onAudit?: AuditSink;
  },
): Promise<BuiltProfileEnv> {
  const platform = options.platform ?? process.platform;
  const realHome = canonicalizeDir(options.realHome ?? os.homedir());
  const built = buildProfileEnv(account, {
    profilesRootDir: options.profilesRootDir,
    realHome,
    platform,
  });

  if (account.isolationMode === 'system') {
    return built;
  }

  const auditId = crypto.randomUUID();
  const startedAt = Date.now();
  options.onAudit?.({
    id: auditId,
    timestamp: new Date().toISOString(),
    source: 'ENV_ISOLATION',
    operation: `prepare isolated env (${account.nickname})`,
    status: 'running',
    detail: built.profileHome,
  });

  try {
    const { profileHome, env } = built;
    const realGeminiDir = path.join(realHome, '.gemini');
    const profileGeminiDir = path.join(profileHome, '.gemini');
    const realConfigDir = path.join(realGeminiDir, 'config');
    const geminiConfigDir = path.join(profileGeminiDir, 'config');
    const realAntigravityDir = path.join(realGeminiDir, 'antigravity');
    const antigravityDataDir = path.join(profileGeminiDir, 'antigravity');

    const isProfileInUse = Boolean(options.isProfileInUse);
    const isPullFromHost = options.configSyncMode === 'pull-from-host';
    const shareConvos = options.shareConversationsAndProjects !== false;

    fs.mkdirSync(profileHome, { recursive: true });
    fs.mkdirSync(path.join(profileHome, '.config'), { recursive: true });
    fs.mkdirSync(path.join(profileHome, '.cache'), { recursive: true });
    if (platform === 'darwin') {
      fs.mkdirSync(path.join(profileHome, 'Library', 'Keychains'), { recursive: true });
      fs.mkdirSync(path.join(profileHome, 'Library', 'Preferences'), { recursive: true });
      fs.mkdirSync(path.join(profileHome, 'Library', 'Application Support'), { recursive: true });
    } else if (platform === 'win32') {
      fs.mkdirSync(path.join(profileHome, 'AppData', 'Roaming'), { recursive: true });
      fs.mkdirSync(path.join(profileHome, 'AppData', 'Local'), { recursive: true });
    }
    fs.mkdirSync(geminiConfigDir, { recursive: true });
    fs.mkdirSync(antigravityDataDir, { recursive: true });

    const realUserDataDir = resolveAntigravityUserDataDir(realHome, platform);
    const profileUserDataDir = resolveAntigravityUserDataDir(
      profileHome,
      platform,
      path.basename(realUserDataDir),
    );

    if (options.symlinkShellConfig) {
      const dotfiles =
        platform === 'win32' ? WINDOWS_DOTFILES_TO_LINK : SHELL_DOTFILES_TO_LINK;
      for (const item of dotfiles) {
        safeSymlink(path.join(realHome, item), path.join(profileHome, item));
      }

      const realUvCacheDir = path.join(realHome, '.cache', 'uv');
      fs.mkdirSync(realUvCacheDir, { recursive: true });
      safeSymlink(realUvCacheDir, path.join(profileHome, '.cache', 'uv'));

      const realNpmDir = path.join(realHome, '.npm');
      if (fs.existsSync(realNpmDir)) {
        safeSymlink(realNpmDir, path.join(profileHome, '.npm'));
      }
    }

    if (options.shareGlobalCustomizations) {
      for (const item of GEMINI_CONFIG_ITEMS_TO_SHARE) {
        linkSharedDirWithMerge(path.join(realConfigDir, item), path.join(geminiConfigDir, item));
      }

      syncPrismRegularConfigFiles(realConfigDir, geminiConfigDir, {
        isProfileInUse,
        direction: isPullFromHost ? 'to-slot' : 'bidirectional',
        authoritative: isPullFromHost,
      });

      if (!isProfileInUse) {
        syncGeminiConfigJson(realConfigDir, geminiConfigDir, {
          authoritative: isPullFromHost,
          replaceKeys: isPullFromHost,
          realConfigDir,
        });

        syncSharedFileWithAtomicRecovery(
          path.join(realGeminiDir, 'GEMINI.md'),
          path.join(profileGeminiDir, 'GEMINI.md'),
          { direction: 'to-slot', authoritative: isPullFromHost, isProfileInUse },
        );

        syncGeminiCliSettingsJson(realGeminiDir, profileGeminiDir, {
          authoritative: isPullFromHost,
          replaceKeys: isPullFromHost,
        });

        syncWindowStateJson(realUserDataDir, profileUserDataDir, {
          authoritative: isPullFromHost,
        });

        syncAntigravityStatePbtxt(realAntigravityDir, antigravityDataDir, {
          authoritative: isPullFromHost,
        });

        syncIdeUserSettings(
          realHome,
          profileHome,
          realUserDataDir,
          profileUserDataDir,
          realHome,
          profileHome,
          { authoritative: isPullFromHost, platform },
        );

        markConfigSynced(profileHome);
      }
    } else if (!isProfileInUse) {
      for (const item of GEMINI_CONFIG_ITEMS_TO_SHARE) {
        unlinkSharedDirIfSymlink(path.join(geminiConfigDir, item));
      }
      unlinkIfSymlink(path.join(profileGeminiDir, 'GEMINI.md'));
      unlinkSharedDirIfSymlink(path.join(profileUserDataDir, 'User', 'snippets'));
      unlinkSharedDirIfSymlink(path.join(profileHome, '.antigravity', 'extensions'));
    }

    if (shareConvos) {
      linkSharedDirWithMerge(
        path.join(realConfigDir, 'projects'),
        path.join(geminiConfigDir, 'projects'),
      );
      syncSharedFileWithAtomicRecovery(
        path.join(realConfigDir, 'mcp_config.json'),
        path.join(geminiConfigDir, 'mcp_config.json'),
        { direction: 'to-slot', authoritative: isPullFromHost, isProfileInUse },
      );

      for (const dirName of ANTIGRAVITY_SHARED_DATA_DIRS) {
        linkSharedDirWithMerge(
          path.join(realAntigravityDir, dirName),
          path.join(antigravityDataDir, dirName),
        );
      }

      // Share Obsidian Prism telemetry history/usage data while keeping per-slot daemon logs/locks separate.
      linkSharedDirWithMerge(
        path.join(realAntigravityDir, 'sidecar_data', 'obsidian-prism', 'telemetry'),
        path.join(antigravityDataDir, 'sidecar_data', 'obsidian-prism', 'telemetry'),
      );

      for (const fileName of ANTIGRAVITY_SHARED_LEDGER_FILES) {
        syncSharedFileWithAtomicRecovery(
          path.join(realAntigravityDir, fileName),
          path.join(antigravityDataDir, fileName),
          { direction: 'to-slot', authoritative: isPullFromHost, isProfileInUse },
        );
      }

      mergeAndSyncPrismUsageRollupCache(realConfigDir, geminiConfigDir, isProfileInUse);

      await mergeAndLinkConversationSummaries(realAntigravityDir, antigravityDataDir, {
        deferIfSlotInUse: isProfileInUse,
        direction: isPullFromHost ? 'to-slot' : 'bidirectional',
        authoritative: isPullFromHost,
        replaceKeys: isPullFromHost,
        skipPushToHost: Boolean(options.skipPushSummariesToHost),
      });
    } else {
      unlinkSharedDirIfSymlink(path.join(geminiConfigDir, 'projects'));
      unlinkIfSymlink(path.join(geminiConfigDir, 'mcp_config.json'));
      for (const dirName of ANTIGRAVITY_SHARED_DATA_DIRS) {
        unlinkSharedDirIfSymlink(path.join(antigravityDataDir, dirName));
      }
      unlinkSharedDirIfSymlink(
        path.join(antigravityDataDir, 'sidecar_data', 'obsidian-prism', 'telemetry'),
      );
      for (const fileName of ANTIGRAVITY_SHARED_LEDGER_FILES) {
        unlinkIfSymlink(path.join(antigravityDataDir, fileName));
      }
      unlinkIfSymlink(path.join(antigravityDataDir, 'conversation_summaries.db'));
      unlinkIfSymlink(path.join(antigravityDataDir, 'agyhub_summaries_proto.pb'));
    }

    if (!isProfileInUse && (options.shareGlobalCustomizations || shareConvos)) {
      const convState = shareConvos ? collectExistingConversationIds(realAntigravityDir) : null;
      syncAppStorageJson(realUserDataDir, profileUserDataDir, {
        authoritative: isPullFromHost,
        replaceKeys: isPullFromHost,
        syncUiPrefs: options.shareGlobalCustomizations,
        syncConversationState: shareConvos,
        existingConversationIds: convState?.hasConversationsDir ? convState.existingIds : undefined,
      });
    }

    if (platform === 'darwin' && process.platform === 'darwin') {
      // Initialize an isolated macOS login.keychain-db strictly within this profile's HOME + CFFIXED_USER_HOME
      // so `cfprefsd` and the user's real `~/Library/Preferences/com.apple.security.plist` are never touched.
      const kcPath = path.join(profileHome, 'Library', 'Keychains', 'login.keychain-db');
      const secPlistPath = path.join(
        profileHome,
        'Library',
        'Preferences',
        'com.apple.security.plist',
      );
      const hasExistingKeychainAndPlist =
        fs.existsSync(kcPath) && fs.existsSync(secPlistPath);

      if (initializedKeychains.has(kcPath) && hasExistingKeychainAndPlist) {
        // Already initialized and unlocked in this session
      } else if (hasExistingKeychainAndPlist) {
        try {
          await execFileAsync('/usr/bin/security', ['unlock-keychain', '-p', '', kcPath], {
            env,
            timeout: 10000,
          });
        } catch {
          // Already unlocked or empty-passphrase unlock not required
        }
        initializedKeychains.add(kcPath);
      } else {
        if (!fs.existsSync(kcPath)) {
          await execFileAsync('/usr/bin/security', ['create-keychain', '-p', '', kcPath], {
            env,
            timeout: 10000,
          });
          await execFileAsync('/usr/bin/security', ['set-keychain-settings', kcPath], {
            env,
            timeout: 10000,
          });
        }

        try {
          await execFileAsync('/usr/bin/security', ['unlock-keychain', '-p', '', kcPath], {
            env,
            timeout: 10000,
          });
        } catch {
          // Already unlocked or empty-passphrase unlock not required
        }

        await execFileAsync('/usr/bin/security', ['list-keychains', '-d', 'user', '-s', kcPath], {
          env,
          timeout: 10000,
        });
        await execFileAsync('/usr/bin/security', ['default-keychain', '-d', 'user', '-s', kcPath], {
          env,
          timeout: 10000,
        });
        initializedKeychains.add(kcPath);
      }
    }

    options.onAudit?.({
      id: auditId,
      timestamp: new Date().toISOString(),
      source: 'ENV_ISOLATION',
      operation: `prepare isolated env (${account.nickname})`,
      status: 'ok',
      durationMs: Date.now() - startedAt,
      detail: profileHome,
    });

    return built;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    options.onAudit?.({
      id: auditId,
      timestamp: new Date().toISOString(),
      source: 'ENV_ISOLATION',
      operation: `prepare isolated env (${account.nickname})`,
      status: 'error',
      durationMs: Date.now() - startedAt,
      detail: msg,
    });
    throw err;
  }
}

function unlinkSymlinksInDir(dirPath: string): void {
  if (!fs.existsSync(dirPath)) return;
  for (const entry of fs.readdirSync(dirPath)) {
    const full = path.join(dirPath, entry);
    try {
      if (fs.lstatSync(full).isSymbolicLink()) {
        fs.unlinkSync(full);
      }
    } catch {
      // ignore
    }
  }
}

function validateAndUnlinkProfileSymlinks(
  account: Pick<AccountProfile, 'id' | 'isolationMode'>,
  profilesRootDir: string,
  realHome = os.homedir(),
): { rootCanonical: string; profileHome: string } | null {
  if (account.isolationMode !== 'isolated') return null;
  const rootCanonical = canonicalizeDir(profilesRootDir);
  const profileHome = getProfileHomeDir(account, rootCanonical, realHome);
  const relative = path.relative(rootCanonical, profileHome);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error(`Refusing to delete path outside profiles root: ${profileHome}`);
  }
  unlinkSymlinksInDir(profileHome);
  unlinkSymlinksInDir(path.join(profileHome, '.cache'));
  unlinkSymlinksInDir(path.join(profileHome, '.gemini'));
  unlinkSymlinksInDir(path.join(profileHome, '.gemini', 'config'));
  unlinkSymlinksInDir(path.join(profileHome, '.gemini', 'antigravity'));
  unlinkSymlinksInDir(
    path.join(profileHome, '.gemini', 'antigravity', 'sidecar_data', 'obsidian-prism'),
  );
  unlinkSymlinksInDir(path.join(profileHome, '.antigravity'));
  unlinkSymlinksInDir(path.join(resolveAntigravityUserDataDir(profileHome), 'User'));
  initializedKeychains.delete(path.join(profileHome, 'Library', 'Keychains', 'login.keychain-db'));
  return { rootCanonical, profileHome };
}

/**
 * Remove an isolated profile directory synchronously when the user deletes an account slot.
 * Unlinks symlinks explicitly first as defense-in-depth and guards strictly
 * against removing `realHome` or anything outside `profilesRootDir`.
 */
export function removeIsolatedProfileDir(
  account: Pick<AccountProfile, 'id' | 'isolationMode'>,
  profilesRootDir: string,
  realHome = os.homedir(),
): void {
  const validated = validateAndUnlinkProfileSymlinks(account, profilesRootDir, realHome);
  if (!validated) return;
  fs.rmSync(validated.profileHome, { recursive: true, force: true });
}

/**
 * Atomically rename an isolated profile directory into `<profilesRootDir>/.trash/` (< 2ms)
 * so UI delete returns immediately, and delete the staged directory asynchronously off the
 * event loop without blocking Electron's main thread.
 */
export async function stageAndRemoveIsolatedProfileDirAsync(
  account: Pick<AccountProfile, 'id' | 'isolationMode'>,
  profilesRootDir: string,
  options?: { realHome?: string; onAudit?: AuditSink },
): Promise<{ stagedPath: string | null; cleanupPromise: Promise<void> }> {
  const validated = validateAndUnlinkProfileSymlinks(
    account,
    profilesRootDir,
    options?.realHome ?? os.homedir(),
  );
  if (!validated || !fs.existsSync(validated.profileHome)) {
    return { stagedPath: null, cleanupPromise: Promise.resolve() };
  }

  const { rootCanonical, profileHome } = validated;
  const trashDir = path.join(rootCanonical, '.trash');
  let stagedPath: string | null = path.join(
    trashDir,
    `${path.basename(profileHome)}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`,
  );
  let targetToDelete = stagedPath;

  try {
    await fs.promises.mkdir(trashDir, { recursive: true });
    await fs.promises.rename(profileHome, stagedPath);
  } catch {
    stagedPath = null;
    targetToDelete = profileHome;
  }

  const auditId = crypto.randomUUID();
  const startedAt = Date.now();
  options?.onAudit?.({
    id: auditId,
    timestamp: new Date().toISOString(),
    source: 'ENV_ISOLATION',
    operation: 'remove isolated profile dir',
    status: 'running',
    detail: targetToDelete,
  });

  const cleanupPromise = fs.promises
    .rm(targetToDelete, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 })
    .then(() => {
      options?.onAudit?.({
        id: auditId,
        timestamp: new Date().toISOString(),
        source: 'ENV_ISOLATION',
        operation: 'remove isolated profile dir',
        status: 'ok',
        durationMs: Date.now() - startedAt,
        detail: profileHome,
      });
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      options?.onAudit?.({
        id: auditId,
        timestamp: new Date().toISOString(),
        source: 'ENV_ISOLATION',
        operation: 'remove isolated profile dir',
        status: 'error',
        durationMs: Date.now() - startedAt,
        detail: msg,
      });
    });

  return { stagedPath, cleanupPromise };
}

/**
 * Clean up any leftover directories in `<profilesRootDir>/.trash/` from prior runs.
 */
export async function cleanupStaleProfileTrash(
  profilesRootDir: string,
  onAudit?: AuditSink,
): Promise<void> {
  const trashDir = path.join(canonicalizeDir(profilesRootDir), '.trash');
  let entries: string[];
  try {
    entries = await fs.promises.readdir(trashDir);
  } catch {
    return;
  }

  for (const entry of entries) {
    const target = path.join(trashDir, entry);
    const auditId = crypto.randomUUID();
    const startedAt = Date.now();
    try {
      await fs.promises.rm(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 250 });
      onAudit?.({
        id: auditId,
        timestamp: new Date().toISOString(),
        source: 'ENV_ISOLATION',
        operation: 'cleanup profile trash',
        status: 'ok',
        durationMs: Date.now() - startedAt,
        detail: target,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onAudit?.({
        id: auditId,
        timestamp: new Date().toISOString(),
        source: 'ENV_ISOLATION',
        operation: 'cleanup profile trash',
        status: 'error',
        durationMs: Date.now() - startedAt,
        detail: msg,
      });
    }
  }
}
