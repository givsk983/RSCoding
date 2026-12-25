PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('5b56df95-f17a-4f9b-8a7d-1284ebc043ed','升级前说的话','2026-12-25T16:27:39.869Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('02f6ab72-33de-4795-a3f4-3d92c81832a6','5b56df95-f17a-4f9b-8a7d-1284ebc043ed','user',NULL,'升级前说的话',1,'2026-12-25T16:27:39.869Z',0);
INSERT INTO messages VALUES('d503877a-08be-404a-ae85-b3c8d4dac12f','5b56df95-f17a-4f9b-8a7d-1284ebc043ed','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-25T16:27:40.138Z',0);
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
INSERT INTO boards VALUES('7dedaa65-6650-44eb-95b5-fa41595a01f5','T','','2026-12-25T16:27:40.140Z','{{HOME}}/p',1);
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
INSERT INTO board_messages VALUES('41c912c5-a545-4465-8d7e-4ab7f4ff1ead','7dedaa65-6650-44eb-95b5-fa41595a01f5',NULL,NULL,'说过的话',1,1,'2026-12-25T16:27:40.351Z');
INSERT INTO board_messages VALUES('2b1952c8-7be7-4e65-b01c-6b2b096f7580','7dedaa65-6650-44eb-95b5-fa41595a01f5','claude-sonnet-5-6','wide',unistr('**claude-sonnet-5-6** 接着说：我想把“T”反过来想。\u000a\u000a- 现在有 1 条点子\u000a- 讨论里有 1 条发言\u000a\u000a先做一个最小的版本试试。<img src=x onerror=alert(1)>'),1,1,'2026-12-25T16:27:40.774Z');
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
INSERT INTO ideas VALUES('b1262af4-3495-4d2a-8367-133c1589e035','7dedaa65-6650-44eb-95b5-fa41595a01f5',NULL,'一','','doing',NULL,'2026-12-25T16:27:40.142Z');
INSERT INTO ideas VALUES('24fe5d79-c692-4843-8300-bbd854fa324f','7dedaa65-6650-44eb-95b5-fa41595a01f5',NULL,'点子记录','','idea','41c912c5-a545-4465-8d7e-4ab7f4ff1ead','2026-12-25T16:27:41.516Z');
INSERT INTO ideas VALUES('ee4bf616-198f-4c43-8c27-64eeb52981e1','7dedaa65-6650-44eb-95b5-fa41595a01f5','24fe5d79-c692-4843-8300-bbd854fa324f','自动合并重复点子','两个人说的是同一件事时只留一条','todo','41c912c5-a545-4465-8d7e-4ab7f4ff1ead','2026-12-25T16:27:41.516Z');
INSERT INTO ideas VALUES('7b48b2f7-56b1-4d78-b610-c92d81308a64','7dedaa65-6650-44eb-95b5-fa41595a01f5','ee4bf616-198f-4c43-8c27-64eeb52981e1','合并前让用户看一眼','','idea','41c912c5-a545-4465-8d7e-4ab7f4ff1ead','2026-12-25T16:27:41.516Z');
INSERT INTO ideas VALUES('c0e9f9e3-d0f3-43ae-874e-9f8edd62d5e8','7dedaa65-6650-44eb-95b5-fa41595a01f5',NULL,'和别人一起用','','idea','2b1952c8-7be7-4e65-b01c-6b2b096f7580','2026-12-25T16:27:41.516Z');
INSERT INTO ideas VALUES('f63d8ce2-0752-45f1-92bf-4651f892291b','7dedaa65-6650-44eb-95b5-fa41595a01f5','c0e9f9e3-d0f3-43ae-874e-9f8edd62d5e8','把导图发给朋友','生成一张长图','idea','2b1952c8-7be7-4e65-b01c-6b2b096f7580','2026-12-25T16:27:41.516Z');
INSERT INTO ideas VALUES('2264d83c-69b9-42a9-a282-a5da629619ac','7dedaa65-6650-44eb-95b5-fa41595a01f5',NULL,'上级不存在','','idea',NULL,'2026-12-25T16:27:41.516Z');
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
    , overlap TEXT NOT NULL DEFAULT '[]', effort TEXT NOT NULL DEFAULT 'medium');
INSERT INTO jobs VALUES('ef64ff0b-46a8-4c2e-825d-e0bbd1e7e2f8','7dedaa65-6650-44eb-95b5-fa41595a01f5','b1262af4-3495-4d2a-8367-133c1589e035','一','','claude-sonnet-5-6','{{HOME}}/p','ready','[{"request":"","summary":"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题"}]','[{"path":"index.html","kind":"modified"}]',NULL,'2026-12-25T16:27:41.525Z','[]','medium');
CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO overviews VALUES('{{HOME}}/p',unistr('### 已经做好的\u000a- 概况编号1\u000a- 按钮'),'fd3721b5f31c35b29835f87209a3e0e80caee038','2026-12-25T16:27:40.574Z');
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
COMMIT;
PRAGMA user_version = 7;
