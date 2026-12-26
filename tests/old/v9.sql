PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('45b1472b-d968-4181-b924-c8c657d5d30b','升级前说的话','2026-12-26T10:05:25.916Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('b3482ada-e5fc-406a-a164-16a3147bee65','45b1472b-d968-4181-b924-c8c657d5d30b','user',NULL,'升级前说的话',1,'2026-12-26T10:05:25.916Z',0);
INSERT INTO messages VALUES('3a7f1d62-49eb-4ad7-b5a4-be6309d8808f','45b1472b-d968-4181-b924-c8c657d5d30b','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-26T10:05:27.010Z',0);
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
CREATE TABLE images (
      id TEXT PRIMARY KEY,
      message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
      jpeg BLOB NOT NULL
    );
CREATE TABLE boards (
      id TEXT PRIMARY KEY,
      topic TEXT NOT NULL,
      background TEXT NOT NULL,
      created_at TEXT NOT NULL
    , folder TEXT, look INTEGER NOT NULL DEFAULT 1);
INSERT INTO boards VALUES('3d2c93f8-cd36-46c8-9745-dab8bb867b46','T','','2026-12-26T10:05:27.013Z','{{HOME}}/p',1);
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
INSERT INTO board_messages VALUES('e34ef1ac-1773-4789-9488-68f9d6e34c80','3d2c93f8-cd36-46c8-9745-dab8bb867b46',NULL,NULL,'说过的话',1,1,'2026-12-26T10:05:27.278Z');
INSERT INTO board_messages VALUES('94cd0a8b-65f8-487a-b203-170e1a77fd71','3d2c93f8-cd36-46c8-9745-dab8bb867b46','claude-sonnet-5-6','wide',unistr('**claude-sonnet-5-6** 接着说：我想把“T”反过来想。\u000a\u000a- 现在有 1 条点子\u000a- 讨论里有 1 条发言\u000a\u000a先做一个最小的版本试试。<img src=x onerror=alert(1)>'),1,1,'2026-12-26T10:05:27.700Z');
CREATE TABLE ideas (
      id TEXT PRIMARY KEY,
      board_id TEXT NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
      parent_id TEXT REFERENCES ideas(id) ON DELETE CASCADE,
      text TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'todo', 'doing', 'done', 'dropped')),
      message_id TEXT REFERENCES board_messages(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    , merged_into TEXT REFERENCES ideas(id) ON DELETE CASCADE);
INSERT INTO ideas VALUES('9928d992-966f-4ea5-ab92-ebe7cac3f16a','3d2c93f8-cd36-46c8-9745-dab8bb867b46',NULL,'一','','doing',NULL,'2026-12-26T10:05:27.014Z',NULL);
INSERT INTO ideas VALUES('df2ee659-e403-4097-aac0-fa7181d3a955','3d2c93f8-cd36-46c8-9745-dab8bb867b46',NULL,'点子记录','','idea','e34ef1ac-1773-4789-9488-68f9d6e34c80','2026-12-26T10:05:28.445Z',NULL);
INSERT INTO ideas VALUES('0f8b614f-4638-4e7c-9678-5f13bca2950d','3d2c93f8-cd36-46c8-9745-dab8bb867b46','df2ee659-e403-4097-aac0-fa7181d3a955','自动合并重复点子','两个人说的是同一件事时只留一条','todo','e34ef1ac-1773-4789-9488-68f9d6e34c80','2026-12-26T10:05:28.445Z',NULL);
INSERT INTO ideas VALUES('79dbf266-6d2b-414f-a530-3f2b574b015f','3d2c93f8-cd36-46c8-9745-dab8bb867b46','0f8b614f-4638-4e7c-9678-5f13bca2950d','合并前让用户看一眼','','idea','e34ef1ac-1773-4789-9488-68f9d6e34c80','2026-12-26T10:05:28.445Z',NULL);
INSERT INTO ideas VALUES('86acbf49-162c-4e17-9ae0-57eabe7b2957','3d2c93f8-cd36-46c8-9745-dab8bb867b46',NULL,'和别人一起用','','idea','94cd0a8b-65f8-487a-b203-170e1a77fd71','2026-12-26T10:05:28.445Z',NULL);
INSERT INTO ideas VALUES('1cfba425-64b2-4d71-a604-81ea43f55cc7','3d2c93f8-cd36-46c8-9745-dab8bb867b46','86acbf49-162c-4e17-9ae0-57eabe7b2957','把导图发给朋友','生成一张长图','idea','94cd0a8b-65f8-487a-b203-170e1a77fd71','2026-12-26T10:05:28.445Z',NULL);
INSERT INTO ideas VALUES('b9ae2827-23b1-4e3e-ba86-ea32f9a33bee','3d2c93f8-cd36-46c8-9745-dab8bb867b46',NULL,'上级不存在','','idea',NULL,'2026-12-26T10:05:28.445Z',NULL);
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
    , overlap TEXT NOT NULL DEFAULT '[]', effort TEXT NOT NULL DEFAULT 'medium', spent INTEGER);
INSERT INTO jobs VALUES('2e906edd-64a0-4384-8ef8-3296d63fa788','3d2c93f8-cd36-46c8-9745-dab8bb867b46','9928d992-966f-4ea5-ab92-ebe7cac3f16a','一','','claude-sonnet-5-6','{{HOME}}/p','ready','[{"request":"","summary":"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题"}]','[{"path":"index.html","kind":"modified"}]',NULL,'2026-12-26T10:05:28.455Z','[]','medium',254);
CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO overviews VALUES('{{HOME}}/p',unistr('### 已经做好的\u000a- 概况编号1\u000a- 按钮'),'fd3721b5f31c35b29835f87209a3e0e80caee038','2026-12-26T10:05:27.502Z');
CREATE TABLE versions (
      id TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      tree TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('start', 'own', 'apply', 'undo', 'restore')),
      title TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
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
CREATE INDEX messages_by_conversation ON messages (conversation_id);
CREATE INDEX evidence_by_message ON evidence (message_id);
CREATE INDEX images_by_message ON images (message_id);
CREATE INDEX board_messages_by_board ON board_messages (board_id);
CREATE INDEX ideas_by_board ON ideas (board_id);
CREATE INDEX ideas_by_parent ON ideas (parent_id);
CREATE INDEX ideas_by_message ON ideas (message_id);
CREATE INDEX jobs_by_board ON jobs (board_id);
CREATE INDEX jobs_by_idea ON jobs (idea_id);
CREATE INDEX versions_by_folder ON versions (folder);
CREATE INDEX problems_by_board ON problems (board_id);
CREATE INDEX problems_by_job ON problems (job_id);
CREATE INDEX problems_by_handler ON problems (handler_id);
CREATE INDEX ideas_by_merged ON ideas (merged_into);
CREATE INDEX idea_edits_by_board ON idea_edits (board_id);
CREATE INDEX idea_edits_by_idea ON idea_edits (idea_id);
CREATE INDEX idea_edits_by_message ON idea_edits (message_id);
COMMIT;
PRAGMA user_version = 9;
