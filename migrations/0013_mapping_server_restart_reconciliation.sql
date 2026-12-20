-- Host-authorized observation of a full game-server restart.
-- Apply after 0012_mapping_server_object_inventory.sql.
ALTER TABLE samp_ai_mapping_server_objects
    DROP CONSTRAINT IF EXISTS samp_ai_mapping_server_objects_status_check;
ALTER TABLE samp_ai_mapping_server_objects
    ADD CONSTRAINT samp_ai_mapping_server_objects_status_check
    CHECK (status IN ('create_pending','active','destroy_pending','destroyed','restore_pending',
      'outcome_unknown','not_created','missing_after_restart'));

ALTER TABLE samp_ai_mapping_server_objects
    DROP CONSTRAINT IF EXISTS samp_ai_mapping_server_object_runtime_state_check;
ALTER TABLE samp_ai_mapping_server_objects
    ADD CONSTRAINT samp_ai_mapping_server_object_runtime_state_check
    CHECK (
      (status = 'active' AND runtime_object_id IS NOT NULL)
      OR (status = 'destroy_pending' AND runtime_object_id IS NOT NULL)
      OR (status IN ('create_pending','destroyed','restore_pending','not_created','missing_after_restart')
          AND runtime_object_id IS NULL)
      OR status = 'outcome_unknown'
    );

ALTER TABLE samp_ai_mapping_server_object_events
    DROP CONSTRAINT IF EXISTS samp_ai_mapping_server_object_events_operation_kind_check;
ALTER TABLE samp_ai_mapping_server_object_events
    ADD CONSTRAINT samp_ai_mapping_server_object_events_operation_kind_check
    CHECK (operation_kind IN ('create_requested','created','create_not_applied',
      'destroy_requested','destroyed','restore_requested','restored','outcome_unknown',
      'reconciled','server_restart_observed'));

ALTER TABLE samp_ai_mapping_server_object_events
    DROP CONSTRAINT IF EXISTS samp_ai_mapping_server_object_events_previous_status_check;
ALTER TABLE samp_ai_mapping_server_object_events
    ADD CONSTRAINT samp_ai_mapping_server_object_events_previous_status_check
    CHECK (previous_status IS NULL OR previous_status IN ('create_pending','active',
      'destroy_pending','destroyed','restore_pending','outcome_unknown','not_created','missing_after_restart'));

ALTER TABLE samp_ai_mapping_server_object_events
    DROP CONSTRAINT IF EXISTS samp_ai_mapping_server_object_events_next_status_check;
ALTER TABLE samp_ai_mapping_server_object_events
    ADD CONSTRAINT samp_ai_mapping_server_object_events_next_status_check
    CHECK (next_status IN ('create_pending','active','destroy_pending','destroyed',
      'restore_pending','outcome_unknown','not_created','missing_after_restart'));

CREATE TABLE IF NOT EXISTS samp_ai_mapping_server_restart_events (
    server_instance_id TEXT NOT NULL CHECK (length(server_instance_id) BETWEEN 1 AND 128),
    project_id TEXT NOT NULL CHECK (length(project_id) BETWEEN 1 AND 128),
    runtime_instance_id UUID NOT NULL,
    payload_hash TEXT NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
    missing_object_ids JSONB NOT NULL CHECK (jsonb_typeof(missing_object_ids) = 'array'),
    uncertain_object_ids JSONB NOT NULL CHECK (jsonb_typeof(uncertain_object_ids) = 'array'),
    actor_id TEXT NOT NULL CHECK (length(actor_id) BETWEEN 1 AND 128),
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 2048),
    observed_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    PRIMARY KEY (server_instance_id, project_id, runtime_instance_id)
);
CREATE INDEX IF NOT EXISTS samp_ai_mapping_server_restart_events_history_idx
  ON samp_ai_mapping_server_restart_events (server_instance_id, project_id, observed_at DESC);
