-- Krok 1 (bezpieczny, można uruchomić od razu): limity częstotliwości dla Edge Functions.
-- Tabela i funkcja dostępne WYŁĄCZNIE dla service_role (Edge Functions).
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket text NOT NULL,
  window_start timestamptz NOT NULL,
  count int NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, window_start)
);
ALTER TABLE rate_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON rate_limits FROM anon, authenticated;

-- Zwraca true, jeśli wolno (licznik w oknie nie przekroczył max), i zwiększa licznik.
CREATE OR REPLACE FUNCTION rl_hit(p_bucket text, p_window_seconds int, p_max int)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  w timestamptz := to_timestamp(floor(extract(epoch FROM now()) / p_window_seconds) * p_window_seconds);
  c int;
BEGIN
  INSERT INTO rate_limits(bucket, window_start, count) VALUES (p_bucket, w, 1)
  ON CONFLICT (bucket, window_start) DO UPDATE SET count = rate_limits.count + 1
  RETURNING count INTO c;
  DELETE FROM rate_limits WHERE window_start < now() - interval '3 days';
  RETURN c <= p_max;
END;
$$;
REVOKE ALL ON FUNCTION rl_hit(text, int, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION rl_hit(text, int, int) TO service_role;
