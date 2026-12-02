CREATE TABLE public.password_reset_challenges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  used_at timestamptz
);

CREATE INDEX idx_password_reset_challenges_user_created
  ON public.password_reset_challenges(user_id, created_at DESC);

ALTER TABLE public.password_reset_challenges ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.password_reset_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.password_reset_challenges TO service_role;

CREATE OR REPLACE FUNCTION public.issue_password_reset(
  _username text,
  _code text
)
RETURNS TABLE (email text, recipient_name text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  _user public.users;
  _recent_requests integer;
BEGIN
  IF _username IS NULL OR btrim(_username) !~ '^[A-Za-z0-9._-]{3,30}$'
    OR _code IS NULL OR _code !~ '^[0-9]{6}$' THEN
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(lower(btrim(_username)), 0));
  DELETE FROM public.password_reset_challenges
  WHERE created_at < now() - interval '7 days';

  SELECT * INTO _user
  FROM public.users
  WHERE username = btrim(_username)
    AND is_active = true
  FOR UPDATE;

  IF NOT FOUND OR btrim(COALESCE(_user.email, '')) !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN
    RETURN;
  END IF;

  SELECT count(*) INTO _recent_requests
  FROM public.password_reset_challenges
  WHERE user_id = _user.id
    AND created_at >= now() - interval '1 hour';

  IF _recent_requests >= 5 OR EXISTS (
    SELECT 1
    FROM public.password_reset_challenges
    WHERE user_id = _user.id
      AND created_at >= now() - interval '1 minute'
  ) THEN
    RETURN;
  END IF;

  UPDATE public.password_reset_challenges
  SET used_at = now()
  WHERE user_id = _user.id
    AND used_at IS NULL;

  INSERT INTO public.password_reset_challenges (user_id, code_hash, expires_at)
  VALUES (
    _user.id,
    extensions.crypt(_code, extensions.gen_salt('bf', 12)),
    now() + interval '10 minutes'
  );

  RETURN QUERY SELECT _user.email, NULLIF(btrim(_user.full_name), '');
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_password_reset(
  _username text,
  _code text,
  _new_password text
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  _user_id uuid;
  _challenge public.password_reset_challenges;
BEGIN
  IF _username IS NULL OR btrim(_username) !~ '^[A-Za-z0-9._-]{3,30}$'
    OR _code IS NULL OR _code !~ '^[0-9]{6}$'
    OR _new_password IS NULL OR length(_new_password) NOT BETWEEN 8 AND 128 THEN
    RETURN false;
  END IF;

  SELECT id INTO _user_id
  FROM public.users
  WHERE username = btrim(_username)
    AND is_active = true
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  SELECT * INTO _challenge
  FROM public.password_reset_challenges
  WHERE user_id = _user_id
    AND used_at IS NULL
  ORDER BY created_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF _challenge.expires_at <= now() OR _challenge.attempts >= 5 THEN
    UPDATE public.password_reset_challenges
    SET used_at = COALESCE(used_at, now())
    WHERE id = _challenge.id;
    RETURN false;
  END IF;

  IF extensions.crypt(_code, _challenge.code_hash) <> _challenge.code_hash THEN
    UPDATE public.password_reset_challenges
    SET attempts = attempts + 1,
        used_at = CASE WHEN attempts + 1 >= 5 THEN now() ELSE used_at END
    WHERE id = _challenge.id;
    RETURN false;
  END IF;

  UPDATE public.users
  SET password_hash = extensions.crypt(_new_password, extensions.gen_salt('bf', 12))
  WHERE id = _user_id;

  UPDATE public.password_reset_challenges
  SET used_at = now()
  WHERE id = _challenge.id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.issue_password_reset(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_password_reset(text, text) TO service_role;
REVOKE ALL ON FUNCTION public.complete_password_reset(text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_password_reset(text, text, text) TO service_role;
