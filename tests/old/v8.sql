PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('2d850f05-abb1-4eb7-ba2d-1d71824d1c03','升级前说的话','2026-12-26T09:21:22.169Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('ef7a43e9-07a2-430e-8c02-a6bdc3c117ea','2d850f05-abb1-4eb7-ba2d-1d71824d1c03','user',NULL,'升级前说的话',1,'2026-12-26T09:21:22.169Z',0);
INSERT INTO messages VALUES('a61f4eaf-b40f-4464-80ff-96f32dcc27d3','2d850f05-abb1-4eb7-ba2d-1d71824d1c03','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-26T09:21:22.443Z',0);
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
INSERT INTO boards VALUES('f77b46d6-68c3-42bb-b7e4-0b2538e767c7','T','','2026-12-26T09:21:22.446Z','{{HOME}}/p',1);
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
INSERT INTO board_messages VALUES('ee3ad7ae-84b0-485b-8fb5-05d9eae75961','f77b46d6-68c3-42bb-b7e4-0b2538e767c7',NULL,NULL,'说过的话',1,1,'2026-12-26T09:21:22.658Z');
INSERT INTO board_messages VALUES('03a9cab3-296f-4589-b6cf-258d4452963c','f77b46d6-68c3-42bb-b7e4-0b2538e767c7','claude-sonnet-5-6','wide',unistr('**claude-sonnet-5-6** 接着说：我想把“T”反过来想。\u000a\u000a- 现在有 1 条点子\u000a- 讨论里有 1 条发言\u000a\u000a先做一个最小的版本试试。<img src=x onerror=alert(1)>'),1,1,'2026-12-26T09:21:23.078Z');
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
INSERT INTO ideas VALUES('d3d1e0e0-cda6-4066-9b67-f1157ed23bbe','f77b46d6-68c3-42bb-b7e4-0b2538e767c7',NULL,'一','','doing',NULL,'2026-12-26T09:21:22.448Z',NULL);
INSERT INTO ideas VALUES('ae097a61-f5aa-41da-bd33-48f821e16ddf','f77b46d6-68c3-42bb-b7e4-0b2538e767c7',NULL,'点子记录','','idea','ee3ad7ae-84b0-485b-8fb5-05d9eae75961','2026-12-26T09:21:23.822Z',NULL);
INSERT INTO ideas VALUES('036f1d1e-37ab-4319-97cf-4eac99b6be2b','f77b46d6-68c3-42bb-b7e4-0b2538e767c7','ae097a61-f5aa-41da-bd33-48f821e16ddf','自动合并重复点子','两个人说的是同一件事时只留一条','todo','ee3ad7ae-84b0-485b-8fb5-05d9eae75961','2026-12-26T09:21:23.822Z',NULL);
INSERT INTO ideas VALUES('0c864a01-a85e-44a4-9a7b-52ffdaa090a0','f77b46d6-68c3-42bb-b7e4-0b2538e767c7','036f1d1e-37ab-4319-97cf-4eac99b6be2b','合并前让用户看一眼','','idea','ee3ad7ae-84b0-485b-8fb5-05d9eae75961','2026-12-26T09:21:23.822Z',NULL);
INSERT INTO ideas VALUES('575d1e67-e85c-47a3-b578-5cd580ef16eb','f77b46d6-68c3-42bb-b7e4-0b2538e767c7',NULL,'和别人一起用','','idea','03a9cab3-296f-4589-b6cf-258d4452963c','2026-12-26T09:21:23.822Z',NULL);
INSERT INTO ideas VALUES('341cd2d1-7556-455a-a858-9c22a6b11cf9','f77b46d6-68c3-42bb-b7e4-0b2538e767c7','575d1e67-e85c-47a3-b578-5cd580ef16eb','把导图发给朋友','生成一张长图','idea','03a9cab3-296f-4589-b6cf-258d4452963c','2026-12-26T09:21:23.822Z',NULL);
INSERT INTO ideas VALUES('b8551e7b-c268-4f89-a146-3d836488210f','f77b46d6-68c3-42bb-b7e4-0b2538e767c7',NULL,'上级不存在','','idea',NULL,'2026-12-26T09:21:23.822Z',NULL);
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
INSERT INTO jobs VALUES('905fa789-8a13-472c-821d-f08de71b93bf','f77b46d6-68c3-42bb-b7e4-0b2538e767c7','d3d1e0e0-cda6-4066-9b67-f1157ed23bbe','一','','claude-sonnet-5-6','{{HOME}}/p','ready','[{"request":"","summary":"**做好了**：标题换掉了。\n\n1. 打开 index.html\n2. 会看到新标题"}]','[{"path":"index.html","kind":"modified"}]',NULL,'2026-12-26T09:21:23.825Z','[]','medium');
CREATE TABLE overviews (
      folder TEXT PRIMARY KEY,
      text TEXT NOT NULL,
      tree TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
INSERT INTO overviews VALUES('{{HOME}}/p',unistr('### 已经做好的\u000a- 概况编号1\u000a- 按钮'),'fd3721b5f31c35b29835f87209a3e0e80caee038','2026-12-26T09:21:22.881Z');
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
PRAGMA user_version = 8;
