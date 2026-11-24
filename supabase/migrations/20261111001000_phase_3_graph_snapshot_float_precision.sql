BEGIN;

-- Serialize float8 coordinates with a lossless text representation even when
-- the caller uses extra_float_digits=0. Scope the setting to snapshot reads
-- so the exact relocation check still catches real changes.
ALTER FUNCTION public.phase_3_graph_snapshot(text, text, uuid)
  SET extra_float_digits TO 3;

COMMIT;
