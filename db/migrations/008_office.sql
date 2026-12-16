ALTER TABLE payments
  ADD COLUMN resolved_at DATETIME(3),
  ADD COLUMN resolved_by BIGINT UNSIGNED,
  ADD COLUMN resolution_note VARCHAR(500),
  ADD FOREIGN KEY (resolved_by) REFERENCES staff(id),
  ADD CHECK (resolved_at IS NULL OR (issue IS NOT NULL AND resolved_by IS NOT NULL AND resolution_note IS NOT NULL));

ALTER TABLE audit_log
  ADD COLUMN hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  ADD FOREIGN KEY (hold_id) REFERENCES bookings(hold_id);
