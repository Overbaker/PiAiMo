// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
import type { DatabaseSync } from 'node:sqlite';

export function installExecutionIdentitySchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS host_execution_identity (
      identity_key TEXT PRIMARY KEY NOT NULL,
      execution_id TEXT NOT NULL UNIQUE,
      command_digest TEXT NOT NULL,
      link_state TEXT NOT NULL CHECK (link_state IN ('pending', 'linked', 'orphaned'))
    );
    INSERT INTO host_execution_identity
      SELECT json_extract(data, '$.identityKey'), json_extract(data, '$.executionId'),
        json_extract(data, '$.commandDigest'), json_extract(data, '$.linkState')
      FROM records WHERE bucket = 'execution_identity'
      ON CONFLICT(identity_key) DO UPDATE SET execution_id = excluded.execution_id,
        command_digest = excluded.command_digest, link_state = excluded.link_state;
    CREATE TRIGGER IF NOT EXISTS host_identity_insert AFTER INSERT ON records
      WHEN NEW.bucket = 'execution_identity' BEGIN
      INSERT INTO host_execution_identity VALUES (json_extract(NEW.data, '$.identityKey'),
        json_extract(NEW.data, '$.executionId'), json_extract(NEW.data, '$.commandDigest'),
        json_extract(NEW.data, '$.linkState'))
      ON CONFLICT(identity_key) DO UPDATE SET execution_id = excluded.execution_id,
        command_digest = excluded.command_digest, link_state = excluded.link_state;
    END;
    CREATE TRIGGER IF NOT EXISTS host_identity_update AFTER UPDATE ON records
      WHEN NEW.bucket = 'execution_identity' BEGIN
      UPDATE host_execution_identity SET execution_id = json_extract(NEW.data, '$.executionId'),
        command_digest = json_extract(NEW.data, '$.commandDigest'), link_state = json_extract(NEW.data, '$.linkState')
        WHERE identity_key = json_extract(NEW.data, '$.identityKey');
    END;
    CREATE TRIGGER IF NOT EXISTS host_identity_delete AFTER DELETE ON records
      WHEN OLD.bucket = 'execution_identity' BEGIN
      DELETE FROM host_execution_identity WHERE identity_key = json_extract(OLD.data, '$.identityKey');
    END;
  `);
}
