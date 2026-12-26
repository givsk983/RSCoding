PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('da8a922d-41d1-4f12-b453-66a9c9cb9db0','升级前说的话','2026-12-26T10:56:48.679Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('2725b80e-173c-4f39-a393-2b134f159ffe','da8a922d-41d1-4f12-b453-66a9c9cb9db0','user',NULL,'升级前说的话',1,'2026-12-26T10:56:48.679Z',0);
INSERT INTO messages VALUES('d34241b5-514e-46d1-9593-f1359880c1cf','da8a922d-41d1-4f12-b453-66a9c9cb9db0','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-26T10:56:49.633Z',0);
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
INSERT INTO boards VALUES('09607aea-2632-4879-8a8a-4e95e780c396','T','','2026-12-26T10:56:49.635Z','{{HOME}}/p',1);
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
INSERT INTO board_messages VALUES('4329e41a-02f6-4ed4-b2e9-9a738180db76','09607aea-2632-4879-8a8a-4e95e780c396',NULL,NULL,'说过的话',1,1,'2026-12-26T10:56:49.900Z');
INSERT INTO board_messages VALUES('2b25746f-3ce1-4e52-9612-afd3b62d81b0','09607aea-2632-4879-8a8a-4e95e780c396','claude-sonnet-5-6','wide',unistr('**claude-sonnet-5-6** 接着说：我想把“T”反过来想。\u000a\u000a- 现在有 1 条点子\u000a- 讨论里有 1 条发言\u000a\u000a先做一个最小的版本试试。<img src=x onerror=alert(1)>'),1,1,'2026-12-26T10:56:50.327Z');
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
INSERT INTO ideas VALUES('502128b4-8e0f-42d6-a608-d63dc7ba3f13','09607aea-2632-4879-8a8a-4e95e780c396',NULL,'一','','doing',NULL,'2026-12-26T10:56:49.637Z',NULL);
INSERT INTO ideas VALUES('a12fae9b-72f9-4545-9578-4d9ea000c57b','09607aea-2632-4879-8a8a-4e95e780c396',NULL,'点子记录','','idea','4329e41a-02f6-4ed4-b2e9-9a738180db76','2026-12-26T10:56:51.073Z',NULL);
INSERT INTO ideas VALUES('18a5638a-1220-4bf2-8276-bce82d55a188','09607aea-2632-4879-8a8a-4e95e780c396','a12fae9b-72f9-4545-9578-4d9ea000c57b','自动合并重复点子','两个人说的是同一件事时只留一条','todo','4329e41a-02f6-4ed4-b2e9-9a738180db76','2026-12-26T10:56:51.073Z',NULL);
INSERT INTO ideas VALUES('fb44a9ab-2e0f-40ff-a43e-39c157ef7d4b','09607aea-2632-4879-8a8a-4e95e780c396','18a5638a-1220-4bf2-8276-bce82d55a188','合并前让用户看一眼','','idea','4329e41a-02f6-4ed4-b2e9-9a738180db76','2026-12-26T10:56:51.073Z',NULL);
INSERT INTO ideas VALUES('7939be0b-9fb0-477c-8b69-97658fcbe576','09607aea-2632-4879-8a8a-4e95e780c396',NULL,'和别人一起用','','idea','2b25746f-3ce1-4e52-9612-afd3b62d81b0','2026-12-26T10:56:51.073Z',NULL);
INSERT INTO ideas VALUES('067f95d6-9a90-4042-bfec-09d6078e66db','09607aea-2632-4879-8a8a-4e95e780c396','7939be0b-9fb0-477c-8b69-97658fcbe576','把导图发给朋友','生成一张长图','idea','2b25746f-3ce1-4e52-9612-afd3b62d81b0','2026-12-26T10:56:51.073Z',NULL);
INSERT INTO ideas VALUES('6baa8b75-d6e7-4798-ba3f-c5f54a527e72','09607aea-2632-4879-8a8a-4e95e780c396',NULL,'上级不存在','','idea',NULL,'2026-12-26T10:56:51.073Z',NULL);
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
INSERT INTO jobs VALUES('b83d30f8-8eb3-4a35-a008-bbcb787be80d','09607aea-2632-4879-8a8a-4e95e780c396','502128b4-8e0f-42d6-a608-d63dc7ba3f13','一','','claude-sonnet-5-6','{{HOME}}/p','ready','[{"request":"","summary":"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题","model":"claude-sonnet-5-6","heard":true}]','[{"path":"index.html","kind":"modified"}]',NULL,'2026-12-26T10:56:51.079Z','[]','medium',256);
CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO overviews VALUES('{{HOME}}/p',unistr('### 已经做好的\u000a- 概况编号1\u000a- 按钮'),'fd3721b5f31c35b29835f87209a3e0e80caee038','2026-12-26T10:56:50.127Z');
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
CREATE TABLE job_logs (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      log TEXT NOT NULL,
      PRIMARY KEY (job_id, turn)
    );
INSERT INTO job_logs VALUES('b83d30f8-8eb3-4a35-a008-bbcb787be80d',0,'[{"kind":"read","detail":"index.html"},{"kind":"edit","detail":"index.html"}]');
CREATE TABLE job_images (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      jpeg BLOB NOT NULL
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
CREATE INDEX job_images_by_job ON job_images (job_id);
COMMIT;
PRAGMA user_version = 10;
