-- Store trusted approval evidence on object recreation lifecycle events.
-- Apply after 0013_mapping_server_restart_reconciliation.sql.

ALTER TABLE samp_ai_mapping_server_object_events
    ADD COLUMN approval_request_id UUID,
    ADD COLUMN approval_id UUID,
    ADD COLUMN approved_by TEXT;

ALTER TABLE samp_ai_mapping_server_object_events
    DROP CONSTRAINT IF EXISTS samp_ai_mapping_server_object_events_operation_kind_check;
ALTER TABLE samp_ai_mapping_server_object_events
    ADD CONSTRAINT samp_ai_mapping_server_object_events_operation_kind_check
    CHECK (operation_kind IN (
        'create_requested', 'created', 'create_not_applied',
        'destroy_requested', 'destroyed', 'restore_requested',
        'restored', 'outcome_unknown', 'reconciled',
        'server_restart_observed', 'recreation_approved'
    ));

ALTER TABLE samp_ai_mapping_server_object_events
    ADD CONSTRAINT samp_ai_mapping_server_object_events_approval_pair_check
    CHECK ((approval_request_id IS NULL) = (approval_id IS NULL)
        AND (approval_id IS NULL) = (approved_by IS NULL));

ALTER TABLE samp_ai_mapping_server_object_events
    ADD CONSTRAINT samp_ai_mapping_server_object_events_recreation_approval_check
    CHECK (
        (operation_kind = 'recreation_approved'
            AND approval_request_id IS NOT NULL AND approval_id IS NOT NULL
            AND approved_by IS NOT NULL AND length(approved_by) BETWEEN 1 AND 128)
        OR
        (operation_kind <> 'recreation_approved'
            AND approval_request_id IS NULL AND approval_id IS NULL)
    );

CREATE UNIQUE INDEX samp_ai_mapping_server_object_events_approval_request_idx
    ON samp_ai_mapping_server_object_events (server_instance_id, approval_request_id)
    WHERE approval_request_id IS NOT NULL;
