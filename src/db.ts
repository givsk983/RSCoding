import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { backUpDaily, backupBeforeUpgrade, dropOldBackups } from "./backup.ts";
import { dataDir } from "./paths.ts";
import type { Step } from "./providers/claude.ts";
import type { Apk, Change, Clash } from "./workspace.ts";

/** 数据库现在是第几版。下面每加一段升级，这里就加一，并在 tests/old/ 里补一份升级前的数据。 */
const LATEST = 12;

const file = join(dataDir, "jianshi.db");
const isNew = !existsSync(file);
const db = new DatabaseSync(file);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA secure_delete = ON;
  CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages (conversation_id);
`);

// user_version 记录数据库升级到了哪一版，旧数据库会从当时的版本依次升级。
const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
if (!isNew && version < LATEST) await backupBeforeUpgrade(db, version);

if (version < 1) { // 线索
  db.exec(`
    BEGIN;
    ALTER TABLE messages ADD COLUMN extracted INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE traits (
      id TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      type TEXT NOT NULL CHECK (type IN ('stated', 'inferred')),
      aspect TEXT NOT NULL CHECK (aspect IN ('basics', 'life', 'mind', 'self', 'style')),
      status TEXT NOT NULL DEFAULT 'clue'
        CHECK (status IN ('clue', 'pending', 'confirmed', 'rejected', 'outdated')),
      scope TEXT NOT NULL DEFAULT 'all' CHECK (scope IN ('all', 'work', 'study', 'invest')),
      created_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );
    CREATE TABLE evidence (
      id TEXT PRIMARY KEY,
      trait_id TEXT NOT NULL REFERENCES traits(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      quote TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (trait_id, message_id)
    );
    CREATE INDEX evidence_by_message ON evidence (message_id);
    PRAGMA user_version = 1;
    COMMIT;
  `);
}

if (version < 2) { // 图片
  db.exec(`
    BEGIN;
    CREATE TABLE images (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      jpeg BLOB NOT NULL
    );
    CREATE INDEX images_by_message ON images (message_id);
    PRAGMA user_version = 2;
    COMMIT;
  `);
}

if (version < 3) { // 头脑风暴
  db.exec(`
    BEGIN;
    CREATE TABLE boards (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      background TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE board_messages (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      model TEXT,
      angle TEXT,
      content TEXT NOT NULL,
      complete INTEGER NOT NULL DEFAULT 1,
      recorded INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX board_messages_by_board ON board_messages (board_id);
    CREATE TABLE ideas (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES ideas(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'todo', 'doing', 'done', 'dropped')),
      message_id TEXT REFERENCES board_messages(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX ideas_by_board ON ideas (board_id);
    CREATE INDEX ideas_by_parent ON ideas (parent_id);
    CREATE INDEX ideas_by_message ON ideas (message_id);
    PRAGMA user_version = 3;
    COMMIT;
  `);
}

if (version < 4) { // 让 AI 动手
  db.exec(`
    BEGIN;
    ALTER TABLE boards ADD COLUMN folder TEXT;
    CREATE TABLE jobs (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      idea_id TEXT REFERENCES ideas(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      note TEXT NOT NULL,
      model TEXT NOT NULL,
      folder TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running', 'ready', 'stopped', 'applied')),
      turns TEXT NOT NULL,
      changes TEXT NOT NULL DEFAULT '[]',
      error TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX jobs_by_board ON jobs (board_id);
    CREATE INDEX jobs_by_idea ON jobs (idea_id);
    PRAGMA user_version = 4;
    COMMIT;
  `);
}

if (version < 5) { // 以项目为中心：讨论时能看项目，每次采用留一个版本
  db.exec(`
    BEGIN;
    ALTER TABLE boards ADD COLUMN look INTEGER NOT NULL DEFAULT 1;
    CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE versions (
      id TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      tree TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('start', 'own', 'apply', 'undo', 'restore')),
      title TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX versions_by_folder ON versions (folder);
    PRAGMA user_version = 5;
    COMMIT;
  `);
}

if (version < 6) { // 边聊边干：几件事同时做，做的时候遇到的问题报到讨论里
  db.exec(`
    BEGIN;
    ALTER TABLE jobs ADD COLUMN overlap TEXT NOT NULL DEFAULT '[]';
    CREATE TABLE problems (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
      handler_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
      source TEXT NOT NULL,
      model TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('stuck', 'decide', 'found')),
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'doing', 'done', 'dropped')),
      created_at TEXT NOT NULL
    );
    CREATE INDEX problems_by_board ON problems (board_id);
    CREATE INDEX problems_by_job ON problems (job_id);
    CREATE INDEX problems_by_handler ON problems (handler_id);
    PRAGMA user_version = 6;
    COMMIT;
  `);
}

if (version < 7) { // 能选思考强度：强度从 Gemini 的型号名字里分出来，动手的任务也各自记下
  db.exec(`
    BEGIN;
    ALTER TABLE jobs ADD COLUMN effort TEXT NOT NULL DEFAULT 'medium';
    UPDATE board_messages SET model = 'gemini-4-hydrogen' WHERE model = 'gemini-4-hydrogen-medium';
    UPDATE settings SET value = 'gemini-helium' WHERE key = 'extractor' AND value = 'gemini-helium-low';
    PRAGMA user_version = 7;
    COMMIT;
  `);
}

if (version < 8) { // 讨论时更正已有的点子：每处更正记下前后的样子，能改回去
  db.exec(`
    BEGIN;
    ALTER TABLE ideas ADD COLUMN merged_into TEXT REFERENCES ideas(id) ON DELETE CASCADE;
    CREATE INDEX ideas_by_merged ON ideas (merged_into);
    CREATE TABLE idea_edits (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      idea_id TEXT NOT NULL REFERENCES ideas(id) ON DELETE CASCADE,
      message_id TEXT NOT NULL REFERENCES board_messages(id) ON DELETE CASCADE,
      before TEXT NOT NULL,
      after TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );
    CREATE INDEX idea_edits_by_board ON idea_edits (board_id);
    CREATE INDEX idea_edits_by_idea ON idea_edits (idea_id);
    CREATE INDEX idea_edits_by_message ON idea_edits (message_id);
    PRAGMA user_version = 8;
    COMMIT;
  `);
}

if (version < 9) { // 做完的事写上用了多久。以前的事不知道，留空
  db.exec(`
    BEGIN;
    ALTER TABLE jobs ADD COLUMN spent INTEGER;
    PRAGMA user_version = 9;
    COMMIT;
  `);
}

if (version < 10) { // 工作台：AI 中途说的话、做过的步骤，和用户发给它的截图。turn 是第几次，从 0 数起
  db.exec(`
    BEGIN;
    CREATE TABLE job_logs (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      log TEXT NOT NULL,
      PRIMARY KEY (job_id, turn)
    );
    CREATE TABLE job_images (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      jpeg BLOB NOT NULL
    );
    CREATE INDEX job_images_by_job ON job_images (job_id);
    PRAGMA user_version = 10;
    COMMIT;
  `);
}

if (version < 11) { // 放开干活：哪些项目打开了，和每件事连过哪些网站。turn 是第几次，refused 是被拦下的
  db.exec(`
    BEGIN;
    CREATE TABLE wide_folders (folder TEXT PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE job_sites (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      host TEXT NOT NULL,
      refused INTEGER NOT NULL,
      PRIMARY KEY (job_id, turn, host, refused)
    );
    PRAGMA user_version = 11;
    COMMIT;
  `);
}

if (version < 12) { // 思维导图上能定“以后做”，也记着哪些点子用户还没看过
  // 状态有哪几种写死在表里，只能换一张新表。先关掉外键，不然删旧表时，更正记录会跟着一起删掉。
  db.exec("PRAGMA foreign_keys = OFF");
  db.exec(`
    BEGIN;
    CREATE TABLE ideas_new (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES ideas(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'todo', 'later', 'doing', 'done', 'dropped')),
      wait TEXT NOT NULL DEFAULT '' CHECK (wait IN ('', 'calm', 'quota')),
      seen INTEGER NOT NULL DEFAULT 1,
      message_id TEXT REFERENCES board_messages(id) ON DELETE SET NULL,
      merged_into TEXT REFERENCES ideas(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL
    );
    INSERT INTO ideas_new (rowid, id, board_id, parent_id, text, note, status, message_id, merged_into, created_at)
      SELECT rowid, id, board_id, parent_id, text, note, status, message_id, merged_into, created_at FROM ideas ORDER BY rowid;
    DROP TABLE ideas;
    ALTER TABLE ideas_new RENAME TO ideas;
    CREATE INDEX ideas_by_board ON ideas (board_id);
    CREATE INDEX ideas_by_parent ON ideas (parent_id);
    CREATE INDEX ideas_by_message ON ideas (message_id);
    CREATE INDEX ideas_by_merged ON ideas (merged_into);
    PRAGMA user_version = 12;
    COMMIT;
  `);
  db.exec("PRAGMA foreign_keys = ON");
}

export interface Conversation {
  id: string;
  title: string;
  created_at: string;
}

export interface Message {
  id: string;
  conversation_id: string;
  role: "user" | "assistant";
  /** 回答这条消息的模型；用户消息为 null。 */
  model: string | null;
  content: string;
  /** 0 表示回答中途停止或出错，内容不完整。 */
  complete: number;
  created_at: string;
}

const statements = {
  conversations: db.prepare(`
    SELECT c.* FROM conversations c
    ORDER BY (SELECT MAX(m.rowid) FROM messages m WHERE m.conversation_id = c.id) DESC`),
  conversation: db.prepare("SELECT * FROM conversations WHERE id = ?"),
  messages: db.prepare("SELECT * FROM messages WHERE conversation_id = ? ORDER BY rowid"),
  deleteConversation: db.prepare("DELETE FROM conversations WHERE id = ?"),
  addConversation: db.prepare("INSERT INTO conversations (id, title, created_at) VALUES (?, ?, ?)"),
  addMessage: db.prepare(`
    INSERT INTO messages (id, conversation_id, role, model, content, complete, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`),
};

export function listConversations(): Conversation[] {
  return statements.conversations.all() as unknown as Conversation[];
}

export function getConversation(id: string): Conversation | undefined {
  return statements.conversation.get(id) as unknown as Conversation | undefined;
}

export function listMessages(conversationId: string): Message[] {
  return statements.messages.all(conversationId) as unknown as Message[];
}

export function createConversation(firstMessage: string): Conversation {
  const oneLine = firstMessage.replace(/\s+/g, " ").trim();
  const chars = [...oneLine];
  const title = chars.length > 24 ? chars.slice(0, 24).join("") + "…" : oneLine;
  const conversation = { id: randomUUID(), title, created_at: new Date().toISOString() };
  statements.addConversation.run(conversation.id, conversation.title, conversation.created_at);
  return conversation;
}

export function addMessage(
  conversationId: string,
  role: Message["role"],
  content: string,
  model: string | null = null,
  complete = true,
): string {
  const id = randomUUID();
  statements.addMessage.run(id, conversationId, role, model, content, complete ? 1 : 0, new Date().toISOString());
  return id;
}

/** 删除对话，连同消息、图片和依据；只靠这段对话得来的线索也一起删掉。 */
export function deleteConversation(id: string): void {
  transaction(() => {
    statements.deleteConversation.run(id);
    // 用户确认过的“亲口说的”画像保留，其余没了依据就删。
    db.exec(`
      DELETE FROM traits
      WHERE id NOT IN (SELECT trait_id FROM evidence) AND NOT (type = 'stated' AND status = 'confirmed');
      UPDATE traits SET last_seen_at =
        COALESCE((SELECT MAX(created_at) FROM evidence WHERE trait_id = traits.id), last_seen_at);
    `);
  });
  forget();
}

/** 用户删掉东西之后调用：让删掉的内容也从日志文件和备份里消失。 */
function forget(): void {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  dropOldBackups(db);
}

/** 拿到锁之后调用：每天自动备份一次。 */
export const startBackups = () => backUpDaily(db);

/** 要么全部成功，要么全部不变。 */
export function transaction(work: () => void): void {
  db.exec("BEGIN");
  try {
    work();
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

// ---------- 图片 ----------

export interface Image {
  id: string;
  message_id: string;
}

const imageStatements = {
  add: db.prepare("INSERT INTO images (id, message_id, jpeg) VALUES (?, ?, ?)"),
  get: db.prepare("SELECT jpeg FROM images WHERE id = ?"),
  list: db.prepare(`
    SELECT i.id, i.message_id FROM images i JOIN messages m ON m.id = i.message_id
    WHERE m.conversation_id = ? ORDER BY m.rowid, i.rowid`),
};

export function addImage(messageId: string, jpeg: Buffer): void {
  imageStatements.add.run(randomUUID(), messageId, jpeg);
}

export function getImage(id: string): Buffer | undefined {
  const row = imageStatements.get.get(id) as { jpeg: Uint8Array } | undefined;
  return row && Buffer.from(row.jpeg);
}

export function listImages(conversationId: string): Image[] {
  return imageStatements.list.all(conversationId) as unknown as Image[];
}

// ---------- 设置 ----------

const readSetting = db.prepare("SELECT value FROM settings WHERE key = ?");
const writeSetting = db.prepare("INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value");

export function getSetting(key: string): string | undefined {
  return (readSetting.get(key) as { value: string } | undefined)?.value;
}

export function setSetting(key: string, value: string): void {
  writeSetting.run(key, value);
}

// ---------- 线索 ----------

export type TraitType = "stated" | "inferred";
/** 线索说的是哪一方面：基本情况、生活、想法、性格与选择、交流方式。 */
export const aspects = ["basics", "life", "mind", "self", "style"] as const;
export type Aspect = (typeof aspects)[number];

export interface Trait {
  id: string;
  text: string;
  type: TraitType;
  aspect: Aspect;
  last_seen_at: string;
}

export interface Evidence {
  trait_id: string;
  quote: string;
  created_at: string;
  conversation_id: string;
}

export interface FoundClue {
  /** 已有线索的 id；空表示新线索。 */
  traitId?: string;
  text: string;
  type: TraitType;
  aspect: Aspect;
  message: Message;
  quote: string;
}

const clueStatements = {
  // 只取用户说的话，而且所在的对话已经停下来一段时间。
  unextracted: db.prepare(`
    SELECT m.* FROM messages m
    WHERE m.role = 'user' AND m.extracted = 0
      AND (SELECT MAX(n.created_at) FROM messages n WHERE n.conversation_id = m.conversation_id) <= ?
    ORDER BY m.rowid`),
  messageExists: db.prepare("SELECT 1 FROM messages WHERE id = ?"),
  traitExists: db.prepare("SELECT 1 FROM traits WHERE id = ?"),
  deleteTrait: db.prepare("DELETE FROM traits WHERE id = ?"),
  markExtracted: db.prepare("UPDATE messages SET extracted = 1 WHERE id = ?"),
  traits: db.prepare("SELECT id, text, type, aspect, last_seen_at FROM traits ORDER BY last_seen_at DESC, rowid DESC"),
  evidence: db.prepare(`
    SELECT e.trait_id, e.quote, e.created_at, m.conversation_id
    FROM evidence e JOIN messages m ON m.id = e.message_id ORDER BY e.created_at DESC`),
  addTrait: db.prepare("INSERT INTO traits (id, text, type, aspect, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)"),
  // 之前是推断，后来用户亲口说了，就改成“亲口说的”。
  seenAgain: db.prepare(`
    UPDATE traits SET last_seen_at = MAX(last_seen_at, ?), type = CASE WHEN ? = 'stated' THEN 'stated' ELSE type END
    WHERE id = ?`),
  addEvidence: db.prepare(`
    INSERT OR IGNORE INTO evidence (id, trait_id, message_id, quote, created_at) VALUES (?, ?, ?, ?, ?)`),
};

export function listUnextracted(idleSince: Date): Message[] {
  return clueStatements.unextracted.all(idleSince.toISOString()) as unknown as Message[];
}

export function listTraits(): Trait[] {
  return clueStatements.traits.all() as unknown as Trait[];
}

export function listEvidence(): Evidence[] {
  return clueStatements.evidence.all() as unknown as Evidence[];
}

/** 保存一批线索，并把这批消息标记为已整理。 */
export function saveClues(messages: Message[], clues: FoundClue[]): void {
  const added = new Map<string, string>(); // 同一批里两条消息说了同一件事，只建一条线索
  transaction(() => {
    for (const { traitId, text, type, aspect, message, quote } of clues) {
      // 整理期间，用户可能刚好删掉了这条消息或这条线索。
      if (!clueStatements.messageExists.get(message.id)) continue;
      if (traitId && !clueStatements.traitExists.get(traitId)) continue;
      const existing = traitId ?? added.get(text);
      const id = existing ?? randomUUID();
      added.set(text, id);
      if (existing) clueStatements.seenAgain.run(message.created_at, type, id);
      else clueStatements.addTrait.run(id, text, type, aspect, new Date().toISOString(), message.created_at);
      clueStatements.addEvidence.run(randomUUID(), id, message.id, quote, message.created_at);
    }
    for (const { id } of messages) clueStatements.markExtracted.run(id);
  });
}

export function deleteTrait(id: string): void {
  clueStatements.deleteTrait.run(id);
  forget();
}

// ---------- 头脑风暴 ----------
// 和聊天分开存：风暴里说的话是在讨论项目，不拿去整理“关于我”的线索。

export interface Board {
  id: string;
  topic: string;
  /** 项目现在的样子，由用户填写，可以为空。 */
  background: string;
  /** 项目所在的文件夹；没选过为 null。 */
  folder: string | null;
  /** 1 表示讨论时让 AI 了解项目文件夹里的内容。 */
  look: number;
  created_at: string;
}

export interface BoardMessage {
  id: string;
  /** 发言的模型；用户说的为 null。 */
  model: string | null;
  /** 这次发言分到的角度。 */
  angle: string | null;
  content: string;
  complete: number;
  /** 1 表示里面的点子已经记下来了。 */
  recorded: number;
  created_at: string;
}

/** 等用户定、要做、以后做、在做、做完了、不做。 */
export const ideaStatuses = ["idea", "todo", "later", "doing", "done", "dropped"] as const;
export type IdeaStatus = (typeof ideaStatuses)[number];
/** 为什么放到以后：没说、不急、等额度。 */
export const ideaWaits = ["", "calm", "quota"] as const;
export type IdeaWait = (typeof ideaWaits)[number];

export interface Idea {
  id: string;
  /** 上一级点子；null 表示直接挂在主题下面的方向。 */
  parent_id: string | null;
  text: string;
  note: string;
  status: IdeaStatus;
  /** 只有 later 才有。 */
  wait: IdeaWait;
  /** 0 表示 AI 记下来之后，用户还没点开看过。 */
  seen: number;
  /** 来自哪条发言；用户自己加的为 null。 */
  message_id: string | null;
}

/** 一条点子里，讨论时能更正的部分。 */
export interface IdeaShape {
  text: string;
  note: string;
  parent_id: string | null;
  /** 并进了哪一条；并进去之后就不再单独显示。 */
  merged_into: string | null;
}

/** 讨论时对一条点子的一处更正。 */
export interface IdeaEdit {
  id: string;
  idea_id: string;
  /** 照哪条发言改的。 */
  message_id: string;
  before: IdeaShape;
  /** 合并时，moved 是跟着挪过去的下级，raised 是那一条因此变成的状态。 */
  after: IdeaShape & { moved?: string[]; raised?: IdeaStatus };
  /** 1 表示用户已经改回去了。 */
  undone: number;
}

const boardStatements = {
  list: db.prepare(`
    SELECT b.id, b.topic, b.folder FROM boards b
    ORDER BY MAX(b.created_at,
      COALESCE((SELECT MAX(m.created_at) FROM board_messages m WHERE m.board_id = b.id), ''),
      COALESCE((SELECT MAX(j.created_at) FROM jobs j WHERE j.board_id = b.id), '')) DESC`),
  work: db.prepare(`
    SELECT id, board_id, title, created_at AS at,
      CASE WHEN status = 'stopped' AND COALESCE(turns ->> '$[#-1].question', turns ->> '$[#-1].wants') IS NOT NULL THEN 'asking' ELSE status END AS state
    FROM jobs ORDER BY rowid DESC`),
  get: db.prepare("SELECT * FROM boards WHERE id = ?"),
  add: db.prepare("INSERT INTO boards (id, topic, background, created_at) VALUES (?, ?, ?, ?)"),
  update: db.prepare("UPDATE boards SET topic = ?, background = ? WHERE id = ?"),
  setFolder: db.prepare("UPDATE boards SET folder = ? WHERE id = ?"),
  setLook: db.prepare("UPDATE boards SET look = ? WHERE id = ?"),
  delete: db.prepare("DELETE FROM boards WHERE id = ?"),
  messages: db.prepare(`
    SELECT id, model, angle, content, complete, recorded, created_at
    FROM board_messages WHERE board_id = ? ORDER BY rowid`),
  addMessage: db.prepare(`
    INSERT INTO board_messages (id, board_id, model, angle, content, complete, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`),
  markRecorded: db.prepare("UPDATE board_messages SET recorded = 1 WHERE id = ?"),
  ideas: db.prepare("SELECT id, parent_id, text, note, status, wait, seen, message_id FROM ideas WHERE board_id = ? AND merged_into IS NULL ORDER BY rowid"),
  addIdea: db.prepare(`
    INSERT INTO ideas (id, board_id, parent_id, text, note, seen, message_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`),
  updateIdea: db.prepare("UPDATE ideas SET text = ?, note = ?, status = ?, wait = ?, seen = 1 WHERE id = ? AND board_id = ?"),
  setStatus: db.prepare("UPDATE ideas SET status = ?, wait = ?, seen = 1 WHERE id = ?"),
  deleteIdea: db.prepare("DELETE FROM ideas WHERE id = ? AND board_id = ?"),
};

/** 每一场，最近聊过、派过活的排前面。 */
export const listBoards = () => boardStatements.list.all() as unknown as Pick<Board, "id" | "topic" | "folder">[];

/** 侧栏上的一件事。asking 是停下来在等用户回答。 */
export interface WorkItem {
  id: string;
  board_id: string;
  title: string;
  state: Job["status"] | "asking";
  /** 什么时候派的。 */
  at: string;
}
/** 派出去的每件事，从新到旧。 */
export const listWork = () => boardStatements.work.all() as unknown as WorkItem[];

export function getBoard(id: string): Board | undefined {
  return boardStatements.get.get(id) as unknown as Board | undefined;
}

export function createBoard(topic: string, background: string): string {
  const id = randomUUID();
  boardStatements.add.run(id, topic, background, new Date().toISOString());
  return id;
}

export function updateBoard(id: string, topic: string, background: string): void {
  boardStatements.update.run(topic, background, id);
}

/** 删除一场头脑风暴，连同发言和点子。 */
export function deleteBoard(id: string): void {
  boardStatements.delete.run(id);
  forget();
}

export function setBoardFolder(id: string, folder: string): void {
  boardStatements.setFolder.run(folder, id);
}

export function setBoardLook(id: string, on: boolean): void {
  boardStatements.setLook.run(on ? 1 : 0, id);
}

export function listBoardMessages(boardId: string): BoardMessage[] {
  return boardStatements.messages.all(boardId) as unknown as BoardMessage[];
}

export function addBoardMessage(
  boardId: string, content: string, model: string | null = null, angle: string | null = null, complete = true,
): string {
  const id = randomUUID();
  boardStatements.addMessage.run(id, boardId, model, angle, content, complete ? 1 : 0, new Date().toISOString());
  return id;
}

export function listIdeas(boardId: string): Idea[] {
  return boardStatements.ideas.all(boardId) as unknown as Idea[];
}

export function addIdea(boardId: string, idea: Pick<Idea, "parent_id" | "text" | "note" | "seen" | "message_id">): string {
  const id = randomUUID();
  const { parent_id, text, note, seen, message_id } = idea;
  boardStatements.addIdea.run(id, boardId, parent_id, text, note, seen, message_id, new Date().toISOString());
  return id;
}

/** 用户动过的，就算看过了。 */
export function updateIdea(boardId: string, { id, text, note, status, wait }: Pick<Idea, "id" | "text" | "note" | "status" | "wait">): void {
  boardStatements.updateIdea.run(text, note, status, wait, id, boardId);
}

// 讨论时的更正。并进别处的点子不删，只是藏起来（merged_into），这样才能改回去；那一条被删掉时，它跟着一起删。

const editStatements = {
  shape: db.prepare("SELECT text, note, parent_id, merged_into FROM ideas WHERE id = ? AND board_id = ?"),
  reshape: db.prepare("UPDATE ideas SET text = ?, note = ?, parent_id = ?, merged_into = ? WHERE id = ?"),
  move: db.prepare("UPDATE ideas SET parent_id = ? WHERE id = ?"),
  add: db.prepare("INSERT INTO idea_edits (id, board_id, idea_id, message_id, before, after, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"),
  list: db.prepare("SELECT id, idea_id, message_id, before, after, undone FROM idea_edits WHERE board_id = ? ORDER BY rowid"),
  undone: db.prepare("UPDATE idea_edits SET undone = 1 WHERE id = ?"),
};

export const ideaShape = (boardId: string, id: string) => editStatements.shape.get(id, boardId) as unknown as IdeaShape | undefined;

export function reshapeIdea(id: string, { text, note, parent_id, merged_into }: IdeaShape): void {
  editStatements.reshape.run(text, note, parent_id, merged_into, id);
}

export function moveIdea(id: string, parentId: string | null): void {
  editStatements.move.run(parentId, id);
}

export function addIdeaEdit(boardId: string, { idea_id, message_id, before, after }: Omit<IdeaEdit, "id" | "undone">): void {
  editStatements.add.run(randomUUID(), boardId, idea_id, message_id, JSON.stringify(before), JSON.stringify(after), new Date().toISOString());
}

export const listIdeaEdits = (boardId: string): IdeaEdit[] => editStatements.list.all(boardId).map((row: any) => (
  { ...row, before: JSON.parse(row.before), after: JSON.parse(row.after) }
));

export function markEditUndone(id: string): void {
  editStatements.undone.run(id);
}

/** 删除一条点子，下级点子也一起删。 */
export function deleteIdea(boardId: string, id: string): void {
  boardStatements.deleteIdea.run(id, boardId);
  forget();
}

export function setIdeaStatus(id: string, status: IdeaStatus, wait: IdeaWait = ""): void {
  boardStatements.setStatus.run(status, wait, id);
}

export function markRecorded(messageId: string): void {
  boardStatements.markRecorded.run(messageId);
}

// ---------- 让 AI 动手 ----------

/** AI 停下来问用户的一件事。 */
export interface Question {
  text: string;
  /** 给用户点的几种选法，可能没有。 */
  options: string[];
  /** 问题前面的说明。 */
  note: string;
}

/** 用户说一次话，到它停下来，算一次。它中途说的话和做过的步骤太长，另外存（job_logs），用户发的图也是（job_images）。 */
export interface Turn {
  request: string;
  /** 做完后的总结。没做完、停下来问用户、停下来要装依赖时是空的。 */
  summary: string;
  /** 这一次是谁做的。以前的事没有记。 */
  model?: string;
  /** 它已经看到这一次的话了。没看到就停下的（例如 app 正好关掉），下次要重新告诉它。 */
  heard?: boolean;
  /** 这一次是在处理和项目撞车的地方。 */
  merge?: Clash[];
  /** 它停下来等用户回答。 */
  question?: Question;
  /** 它停下来要先装依赖，里面是它说的理由。 */
  wants?: string;
  /** 用户怎么说的：now 是动手前先装这一次；always 是派活时就说好了，这件事里要用就装；no 是这次不想装。 */
  install?: "now" | "always" | "no";
  /** 这一次是放开着做的（见 wide.ts）。 */
  wide?: boolean;
  /** 这一次没有放开，但能上网。 */
  online?: boolean;
  /** 这一次 Claude 用的是自带的工具和保护。 */
  own?: boolean;
  /** 这一次做完被采用了，用户又接着说。里面是当时放进项目的文件数。 */
  applied?: number;
  /** 上一次已经采用了，这一次要从项目最新的样子开始。换好了就去掉。 */
  fresh?: true;
  /** 这一次采用之后，用户从历史版本把项目退回去过，所以它的改动不一定还在项目里。 */
  restored?: true;
  /** 这一次做完时，打包好的安卓安装包，文件在副本旁边（见 workspace.ts 的 keepApk）。 */
  apk?: Apk;
  /** 用户中途关掉了上网的开关，停下来之后自动接着做的。true 是关了“放开干活”，网断了；kept 是关了它、但还能上网；gpt、gemini 是关了“GPT 动手时能上网”，或者 Gemini 的那一个。 */
  shut?: true | "kept" | "gpt" | "gemini";
}

export interface Job {
  id: string;
  board_id: string;
  /** 来自哪条点子；点子被删掉后为 null。 */
  idea_id: string | null;
  title: string;
  note: string;
  model: string;
  effort: string;
  folder: string;
  /** 正在做、做完等用户看、中途停下、已经采用。 */
  status: "running" | "ready" | "stopped" | "applied";
  turns: Turn[];
  changes: Change[];
  /** 停下的原因，对应 strings 里的 errors；用户自己停的为 null。 */
  error: string | null;
  /** 和项目后来的改动碰到一起的文件。还没采用时，是合不上的；已采用时，是自动合好的。 */
  overlap: string[];
  /** AI 一共干了多少毫秒，停着等用户的时间不算。开始记时间之前派的事为 null。 */
  spent: number | null;
}

const jobStatements = {
  list: db.prepare("SELECT * FROM jobs WHERE board_id = ? ORDER BY rowid DESC"),
  get: db.prepare("SELECT * FROM jobs WHERE id = ?"),
  add: db.prepare(`
    INSERT INTO jobs (id, board_id, idea_id, title, note, model, effort, folder, status, turns, created_at, spent)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, 0)`),
  // 原来就不知道的（NULL），加完还是不知道。
  spend: db.prepare("UPDATE jobs SET spent = spent + ? WHERE id = ?"),
  save: db.prepare("UPDATE jobs SET model = ?, effort = ?, status = ?, turns = ?, changes = ?, error = ?, overlap = ? WHERE id = ?"),
  ofIdea: db.prepare("SELECT 1 FROM jobs WHERE idea_id = ? AND status <> 'applied' LIMIT 1"),
  others: db.prepare("SELECT title FROM jobs WHERE folder = ? AND id <> ? AND status IN ('running', 'ready') ORDER BY rowid"),
  applied: db.prepare("SELECT * FROM jobs WHERE folder = ? AND status = 'applied'"),
  ids: db.prepare("SELECT id FROM jobs"),
  delete: db.prepare("DELETE FROM jobs WHERE id = ?"),
  interrupted: db.prepare("UPDATE jobs SET status = 'stopped', error = 'interrupted' WHERE status = 'running'"),
};

const toJob = (row: any): Job =>
  ({ ...row, turns: JSON.parse(row.turns), changes: JSON.parse(row.changes), overlap: JSON.parse(row.overlap) });

export const listJobs = (boardId: string): Job[] => jobStatements.list.all(boardId).map(toJob);

export function getJob(id: string): Job | undefined {
  const row = jobStatements.get.get(id);
  return row && toJob(row);
}

/** 这条点子是不是已经交给 AI、还没处理完。 */
export const isIdeaTaken = (ideaId: string) => jobStatements.ofIdea.get(ideaId) !== undefined;

/** 同一个项目里，别的 AI 正在做、或者做完了还没采用的事。 */
export const listOtherWork = (folder: string, id: string) => jobStatements.others.all(folder, id).map((row) => String(row.title));

/** 这个项目里已经采用、还没收起的事。 */
export const listAppliedJobs = (folder: string): Job[] => jobStatements.applied.all(folder).map(toJob);
export const listJobIds = () => jobStatements.ids.all().map((row) => String(row.id));

export function addJob(job: Pick<Job, "board_id" | "idea_id" | "title" | "note" | "model" | "effort" | "folder" | "turns">): string {
  const id = randomUUID();
  const { board_id, idea_id, title, note, model, effort, folder, turns } = job;
  jobStatements.add.run(id, board_id, idea_id, title, note, model, effort, folder, JSON.stringify(turns), new Date().toISOString());
  return id;
}

export function saveJob(job: Pick<Job, "id" | "model" | "effort" | "status" | "turns" | "changes" | "error" | "overlap">): void {
  const { id, model, effort, status, turns, changes, error, overlap } = job;
  jobStatements.save.run(model, effort, status, JSON.stringify(turns), JSON.stringify(changes), error, JSON.stringify(overlap), id);
}

export function addJobTime(id: string, ms: number): void {
  jobStatements.spend.run(ms, id);
}

export function deleteJob(id: string): void {
  jobStatements.delete.run(id);
}

const deskStatements = {
  saveLog: db.prepare("INSERT OR REPLACE INTO job_logs (job_id, turn, log) VALUES (?, ?, ?)"),
  logs: db.prepare("SELECT turn, log FROM job_logs WHERE job_id = ?"),
  addImage: db.prepare("INSERT INTO job_images (id, job_id, turn, jpeg) VALUES (?, ?, ?, ?)"),
  images: db.prepare("SELECT id, turn FROM job_images WHERE job_id = ? ORDER BY rowid"),
  image: db.prepare("SELECT jpeg FROM job_images WHERE id = ?"),
};

/** 记下第几次里它说过的话、做过的步骤。 */
export function saveJobLog(jobId: string, turn: number, log: Step[]): void {
  deskStatements.saveLog.run(jobId, turn, JSON.stringify(log));
}

/** 每一次的记录，键是第几次。 */
export const listJobLogs = (jobId: string) =>
  new Map(deskStatements.logs.all(jobId).map((row) => [Number(row.turn), JSON.parse(String(row.log)) as Step[]]));

export function addJobImages(jobId: string, turn: number, images: Buffer[]): void {
  for (const jpeg of images) deskStatements.addImage.run(randomUUID(), jobId, turn, jpeg);
}

/** 用户在这件事里发过的图，从早到晚。 */
export const listJobImages = (jobId: string) => deskStatements.images.all(jobId) as unknown as { id: string; turn: number }[];

export function getJobImage(id: string): Buffer | undefined {
  const row = deskStatements.image.get(id) as { jpeg: Uint8Array } | undefined;
  return row && Buffer.from(row.jpeg);
}

/** 能上网的时候，第几次里连过、或者想连被拦下的一个网站。 */
export interface Site {
  turn: number;
  host: string;
  refused: boolean;
}

const wideStatements = {
  get: db.prepare("SELECT 1 FROM wide_folders WHERE folder = ?"),
  list: db.prepare("SELECT folder FROM wide_folders"),
  on: db.prepare("INSERT OR IGNORE INTO wide_folders (folder, created_at) VALUES (?, ?)"),
  off: db.prepare("DELETE FROM wide_folders WHERE folder = ?"),
  addSite: db.prepare("INSERT OR IGNORE INTO job_sites (job_id, turn, host, refused) SELECT id, ?, ?, ? FROM jobs WHERE id = ?"),
  sites: db.prepare("SELECT turn, host, refused FROM job_sites WHERE job_id = ? ORDER BY rowid"),
};

/** 这个项目有没有打开“放开干活”。 */
export const isWide = (folder: string) => wideStatements.get.get(folder) !== undefined;
export const listWide = () => wideStatements.list.all().map((row) => String(row.folder));

export function saveWide(folder: string, on: boolean): void {
  if (on) wideStatements.on.run(folder, new Date().toISOString());
  else wideStatements.off.run(folder);
}

export function addJobSite(jobId: string, { turn, host, refused }: Site): void {
  wideStatements.addSite.run(turn, host, refused ? 1 : 0, jobId);
}

export const listJobSites = (jobId: string): Site[] =>
  wideStatements.sites.all(jobId).map(({ turn, host, refused }) => ({ turn: Number(turn), host: String(host), refused: Boolean(refused) }));

/** app 上次退出时还在做的任务，标成中断。 */
export function markInterrupted(): void {
  jobStatements.interrupted.run();
}

// ---------- 干活时遇到的问题 ----------

export interface Problem {
  id: string;
  /** 哪件事报告的；那件事收起后为 null，名字还留在 source 里。 */
  job_id: string | null;
  /** 正在处理它的那件事。 */
  handler_id: string | null;
  source: string;
  model: string;
  /** 做不下去、要用户决定、发现了别的毛病。 */
  kind: "stuck" | "decide" | "found";
  title: string;
  detail: string;
  /** 还没处理、派了 AI 在处理、处理好了、不用管。 */
  status: "open" | "doing" | "done" | "dropped";
  created_at: string;
}

const problemStatements = {
  list: db.prepare(`
    SELECT id, job_id, handler_id, source, model, kind, title, detail, status, created_at
    FROM problems WHERE board_id = ? ORDER BY rowid`),
  add: db.prepare(`
    INSERT INTO problems (id, board_id, job_id, source, model, kind, title, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`),
  set: db.prepare("UPDATE problems SET status = ?, handler_id = ? WHERE id = ?"),
  setHandled: db.prepare("UPDATE problems SET status = ? WHERE handler_id = ? AND status <> 'dropped'"),
  // 那次的成果不要了，它提的“做不下去”“要你决定”也就不用管了；它发现的别的毛病还在。
  dropWithJob: db.prepare("UPDATE problems SET status = 'dropped' WHERE job_id = ? AND kind <> 'found' AND status = 'open'"),
};

export const listProblems = (boardId: string) => problemStatements.list.all(boardId) as unknown as Problem[];

export function addProblem(job: Job, { kind, title, detail }: Pick<Problem, "kind" | "title" | "detail">): void {
  problemStatements.add.run(randomUUID(), job.board_id, job.id, job.title, job.model, kind, title, detail, new Date().toISOString());
}

export function setProblem(id: string, status: Problem["status"], handlerId: string | null): void {
  problemStatements.set.run(status, handlerId, id);
}

/** 一件事的进展变了，它在处理的问题跟着变。 */
export function setHandledProblems(jobId: string, status: Problem["status"]): void {
  problemStatements.setHandled.run(status, jobId);
}

export function dropProblemsOf(jobId: string): void {
  problemStatements.dropWithJob.run(jobId);
}

// ---------- 项目：概况和历史版本 ----------
// 按文件夹存，几场头脑风暴选了同一个文件夹时共用。

/** AI 看过项目后写的概况。 */
export interface Overview {
  text: string;
  /** 当时项目内容的编号，和现在的一样就不用重新看。 */
  tree: string;
  created_at: string;
}

export interface Version {
  id: string;
  folder: string;
  /** 项目内容在 git 仓库里的编号。 */
  tree: string;
  /** 第一次采用之前、用户自己改过、采用、撤销、退回。 */
  kind: "start" | "own" | "apply" | "undo" | "restore";
  /** 采用和撤销时是那件事的名字，退回时是目标版本的时间。 */
  title: string;
  created_at: string;
}

const projectStatements = {
  boards: db.prepare("SELECT id FROM boards WHERE folder = ?"),
  overview: db.prepare("SELECT text, tree, created_at FROM overviews WHERE folder = ?"),
  saveOverview: db.prepare("INSERT OR REPLACE INTO overviews (folder, text, tree, created_at) VALUES (?, ?, ?, ?)"),
  deleteOverview: db.prepare("DELETE FROM overviews WHERE folder = ?"),
  versions: db.prepare("SELECT * FROM versions WHERE folder = ? ORDER BY rowid DESC"),
  version: db.prepare("SELECT * FROM versions WHERE id = ?"),
  addVersion: db.prepare("INSERT INTO versions (id, folder, tree, kind, title, created_at) VALUES (?, ?, ?, ?, ?, ?)"),
  deleteVersions: db.prepare("DELETE FROM versions WHERE folder = ?"),
};

/** 还有没有头脑风暴在用这个文件夹。 */
export const boardsUsing = (folder: string) => projectStatements.boards.all(folder).map((row) => String(row.id));
export const folderInUse = (folder: string) => boardsUsing(folder).length > 0;

export const getOverview = (folder: string) => projectStatements.overview.get(folder) as unknown as Overview | undefined;

export function saveOverview(folder: string, text: string, tree: string): void {
  projectStatements.saveOverview.run(folder, text, tree, new Date().toISOString());
}

export function deleteOverview(folder: string): void {
  projectStatements.deleteOverview.run(folder);
}

/** 从新到旧。 */
export const listVersions = (folder: string) => projectStatements.versions.all(folder) as unknown as Version[];
export const getVersion = (id: string) => projectStatements.version.get(id) as unknown as Version | undefined;

export function addVersion(folder: string, tree: string, kind: Version["kind"], title: string): void {
  projectStatements.addVersion.run(randomUUID(), folder, tree, kind, title, new Date().toISOString());
}

/** 忘掉一个文件夹的概况、版本记录和“放开干活”。以后再选回来，要重新打开。 */
export function forgetFolder(folder: string): void {
  deleteOverview(folder);
  saveWide(folder, false);
  projectStatements.deleteVersions.run(folder);
  db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
}
