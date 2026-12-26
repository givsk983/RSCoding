PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('c5ddc197-aad9-43b1-98ee-c91770c6467f','升级前说的话','2026-12-26T17:12:36.773Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('40400e91-0dd2-4d92-b85d-9bfaa09ebaab','c5ddc197-aad9-43b1-98ee-c91770c6467f','user',NULL,'升级前说的话',1,'2026-12-26T17:12:36.773Z',0);
INSERT INTO messages VALUES('1519793a-eaa3-4cce-9292-a69b6ca29a20','c5ddc197-aad9-43b1-98ee-c91770c6467f','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-26T17:12:37.813Z',0);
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
INSERT INTO boards VALUES('68c24468-f954-442d-9247-80ece66518e4','T','','2026-12-26T17:12:37.815Z','{{HOME}}/p',1);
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
INSERT INTO board_messages VALUES('ee89bba3-3442-4b3d-8b1b-1e5995c90bd5','68c24468-f954-442d-9247-80ece66518e4',NULL,NULL,'说过的话',1,1,'2026-12-26T17:12:38.080Z');
INSERT INTO board_messages VALUES('3f8aceda-983a-4eb6-9e5f-0d5e5b466468','68c24468-f954-442d-9247-80ece66518e4','claude-sonnet-5-6','wide',unistr('**claude-sonnet-5-6** 接着说：我想把“T”反过来想。\u000a\u000a- 现在有 1 条点子\u000a- 讨论里有 1 条发言\u000a\u000a先做一个最小的版本试试。<img src=x onerror=alert(1)>'),1,1,'2026-12-26T17:12:38.489Z');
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
INSERT INTO ideas VALUES('9d928fa5-4860-429d-92a7-a3934ebf8f5e','68c24468-f954-442d-9247-80ece66518e4',NULL,'一','','doing',NULL,'2026-12-26T17:12:37.816Z',NULL);
INSERT INTO ideas VALUES('11815302-c69d-438c-aa2d-9a803bd68628','68c24468-f954-442d-9247-80ece66518e4',NULL,'点子记录','','idea','ee89bba3-3442-4b3d-8b1b-1e5995c90bd5','2026-12-26T17:12:39.218Z',NULL);
INSERT INTO ideas VALUES('7d23fa55-3e4e-4c39-94c0-ba65bfc8c97e','68c24468-f954-442d-9247-80ece66518e4','11815302-c69d-438c-aa2d-9a803bd68628','自动合并重复点子','两个人说的是同一件事时只留一条','todo','ee89bba3-3442-4b3d-8b1b-1e5995c90bd5','2026-12-26T17:12:39.218Z',NULL);
INSERT INTO ideas VALUES('c0c977ab-a96b-4cb7-b589-538f713f04d0','68c24468-f954-442d-9247-80ece66518e4','7d23fa55-3e4e-4c39-94c0-ba65bfc8c97e','合并前让用户看一眼','','idea','ee89bba3-3442-4b3d-8b1b-1e5995c90bd5','2026-12-26T17:12:39.218Z',NULL);
INSERT INTO ideas VALUES('cd2766ec-654f-45fc-bd00-41052add79fa','68c24468-f954-442d-9247-80ece66518e4',NULL,'和别人一起用','','idea','3f8aceda-983a-4eb6-9e5f-0d5e5b466468','2026-12-26T17:12:39.218Z',NULL);
INSERT INTO ideas VALUES('f248a366-2531-40e3-b298-6095ff610da7','68c24468-f954-442d-9247-80ece66518e4','cd2766ec-654f-45fc-bd00-41052add79fa','把导图发给朋友','生成一张长图','idea','3f8aceda-983a-4eb6-9e5f-0d5e5b466468','2026-12-26T17:12:39.218Z',NULL);
INSERT INTO ideas VALUES('e7895c9d-cbe2-4c91-a017-7b381fa952e1','68c24468-f954-442d-9247-80ece66518e4',NULL,'上级不存在','','idea',NULL,'2026-12-26T17:12:39.218Z',NULL);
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
INSERT INTO jobs VALUES('99e58cfe-d936-4eb3-a848-648359d491ea','68c24468-f954-442d-9247-80ece66518e4','9d928fa5-4860-429d-92a7-a3934ebf8f5e','一','','claude-sonnet-5-6','{{HOME}}/p','ready','[{"request":"","summary":"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题","model":"claude-sonnet-5-6","own":true,"heard":true}]','[{"path":"index.html","kind":"modified"}]',NULL,'2026-12-26T17:12:39.222Z','[]','medium',346);
CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO overviews VALUES('{{HOME}}/p',unistr('### 已经做好的\u000a- 概况编号1\u000a- 按钮'),'fd3721b5f31c35b29835f87209a3e0e80caee038','2026-12-26T17:12:38.298Z');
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
INSERT INTO job_logs VALUES('99e58cfe-d936-4eb3-a848-648359d491ea',0,'[{"kind":"read","detail":"index.html"},{"kind":"edit","detail":"index.html","add":1,"del":1}]');
CREATE TABLE job_images (
      id TEXT PRIMARY KEY,
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      jpeg BLOB NOT NULL
    );
CREATE TABLE wide_folders (folder TEXT PRIMARY KEY, created_at TEXT NOT NULL);
CREATE TABLE job_sites (
      job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
      turn INTEGER NOT NULL,
      host TEXT NOT NULL,
      refused INTEGER NOT NULL,
      PRIMARY KEY (job_id, turn, host, refused)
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
PRAGMA user_version = 11;
