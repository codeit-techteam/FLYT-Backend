-- Assistance history query performance: closed timestamp + escalation join path
CREATE INDEX IF NOT EXISTS "safety_assistance_sessions_closed_at_idx"
  ON "safety_assistance_sessions" ("closed_at");

CREATE INDEX IF NOT EXISTS "safety_assistance_sessions_status_closed_at_idx"
  ON "safety_assistance_sessions" ("status", "closed_at");
