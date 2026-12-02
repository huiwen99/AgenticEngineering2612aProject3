-- Failed-attempt counters used to throttle /api/login and /api/register.
-- key examples: 'login-ip:<ip>', 'login-user:<username>', 'register-ip:<ip>'. Times are epoch milliseconds.
CREATE TABLE login_attempts (
  key TEXT PRIMARY KEY,
  failures INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  locked_until INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX idx_login_attempts_updated ON login_attempts(updated_at);
