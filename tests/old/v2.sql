PRAGMA foreign_keys=OFF;
BEGIN TRANSACTION;
CREATE TABLE conversations (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
INSERT INTO conversations VALUES('3a57049b-c606-4456-a9c4-cf3791f9f540','升级前说的话','2026-12-25T16:20:59.447Z');
CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    model TEXT,
    content TEXT NOT NULL,
    complete INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  , extracted INTEGER NOT NULL DEFAULT 0);
INSERT INTO messages VALUES('c7b4542a-74df-4a08-86d0-748401dd8f4f','3a57049b-c606-4456-a9c4-cf3791f9f540','user',NULL,'升级前说的话',1,'2026-12-25T16:20:59.447Z',0);
INSERT INTO messages VALUES('768b1762-6412-4193-98c8-d05cd6026913','3a57049b-c606-4456-a9c4-cf3791f9f540','assistant','claude-sonnet-5-6','这是普通聊天的回答。',1,'2026-12-25T16:21:00.654Z',0);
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
CREATE INDEX messages_by_conversation ON messages (conversation_id);
CREATE INDEX evidence_by_message ON evidence (message_id);
CREATE INDEX images_by_message ON images (message_id);
COMMIT;
PRAGMA user_version = 2;
