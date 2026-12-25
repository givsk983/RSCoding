PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('3e275083-0bcf-4d15-9189-f151d8146caa','升级前说的话','2026-12-25T16:20:59.532Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('4e71d585-01c1-4f2c-b7d0-075bf3aa15db','3e275083-0bcf-4d15-9189-f151d8146caa','user',NULL,'升级前说的话',1,'2026-12-25T16:20:59.532Z',0);
INSERT INTO messages VALUES('9e85c3c7-8efa-4c33-82a5-2c52634d6726','3e275083-0bcf-4d15-9189-f151d8146caa','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-25T16:21:00.654Z',0);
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
INSERT INTO boards VALUES('58a68ca1-0894-422e-9b75-95291c8f2006','T','','2026-12-25T16:21:00.657Z','{{HOME}}/p',1);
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
INSERT INTO board_messages VALUES('16ff564d-ded7-49b6-91cf-43d88be4f259','58a68ca1-0894-422e-9b75-95291c8f2006',NULL,NULL,'说过的话',1,1,'2026-12-25T16:21:00.864Z');
INSERT INTO board_messages VALUES('0c4a788b-01a0-48b0-8350-bc301e7323f5','58a68ca1-0894-422e-9b75-95291c8f2006','claude-sonnet-5-6','wide',unistr('**claude-sonnet-5-6** 接着说：我想把“T”反过来想。\u000a\u000a- 现在有 1 条点子\u000a- 讨论里有 1 条发言\u000a\u000a先做一个最小的版本试试。<img src=x onerror=alert(1)>'),1,1,'2026-12-25T16:21:01.275Z');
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
INSERT INTO ideas VALUES('18662dc1-862c-455d-bb2a-5416a26807e7','58a68ca1-0894-422e-9b75-95291c8f2006',NULL,'一','','doing',NULL,'2026-12-25T16:21:00.660Z');
INSERT INTO ideas VALUES('a753b769-010d-4b13-88a8-156acd50b8f9','58a68ca1-0894-422e-9b75-95291c8f2006',NULL,'点子记录','','idea','16ff564d-ded7-49b6-91cf-43d88be4f259','2026-12-25T16:21:02.011Z');
INSERT INTO ideas VALUES('bfcffee8-8f3a-4dbf-b225-f222839f839e','58a68ca1-0894-422e-9b75-95291c8f2006','a753b769-010d-4b13-88a8-156acd50b8f9','自动合并重复点子','两个人说的是同一件事时只留一条','todo','16ff564d-ded7-49b6-91cf-43d88be4f259','2026-12-25T16:21:02.011Z');
INSERT INTO ideas VALUES('194dfec1-ecaa-4e2d-b82c-ae61fe46cabe','58a68ca1-0894-422e-9b75-95291c8f2006','bfcffee8-8f3a-4dbf-b225-f222839f839e','合并前让用户看一眼','','idea','16ff564d-ded7-49b6-91cf-43d88be4f259','2026-12-25T16:21:02.011Z');
INSERT INTO ideas VALUES('717d441b-9646-46f8-b223-2ab6a2a44ee7','58a68ca1-0894-422e-9b75-95291c8f2006',NULL,'和别人一起用','','idea','0c4a788b-01a0-48b0-8350-bc301e7323f5','2026-12-25T16:21:02.011Z');
INSERT INTO ideas VALUES('b7aba4b2-32b9-4c8a-bb58-4badd334a907','58a68ca1-0894-422e-9b75-95291c8f2006','717d441b-9646-46f8-b223-2ab6a2a44ee7','把导图发给朋友','生成一张长图','idea','0c4a788b-01a0-48b0-8350-bc301e7323f5','2026-12-25T16:21:02.011Z');
INSERT INTO ideas VALUES('7a04fcb2-f8b4-4233-8c64-5314286e2ce3','58a68ca1-0894-422e-9b75-95291c8f2006',NULL,'上级不存在','','idea',NULL,'2026-12-25T16:21:02.011Z');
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
INSERT INTO jobs VALUES('555dc0da-3afb-41a9-9714-475e063f99cf','58a68ca1-0894-422e-9b75-95291c8f2006','18662dc1-862c-455d-bb2a-5416a26807e7','一','','claude-sonnet-5-6','{{HOME}}/p','ready','[{"request":"","summary":"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题"}]','[{"path":"index.html","kind":"modified"}]',NULL,'2026-12-25T16:21:02.015Z');
CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO overviews VALUES('{{HOME}}/p',unistr('### 已经做好的\u000a- 概况编号1\u000a- 按钮'),'fd3721b5f31c35b29835f87209a3e0e80caee038','2026-12-25T16:21:01.079Z');
CREATE TABLE versions (
      id TEXT PRIMARY KEY,
      folder TEXT NOT NULL,
      tree TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('start', 'own', 'apply', 'undo', 'restore')),
      title TEXT NOT NULL,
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
COMMIT;
PRAGMA user_version = 5;
