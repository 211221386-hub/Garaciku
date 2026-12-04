CREATE TABLE public.rental_delay_reminders (
  rental_id uuid PRIMARY KEY REFERENCES public.rental_records(id) ON DELETE CASCADE,
  last_sent_date date,
  last_sent_at timestamptz,
  claimed_date date,
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  claimed_at timestamptz,
  last_error text
);

ALTER TABLE public.rental_delay_reminders ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.rental_delay_reminders FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.rental_delay_reminders TO service_role;

CREATE OR REPLACE FUNCTION public.claim_rental_delay_reminder(
  _rental_id uuid,
  _reminder_date date
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _claimed_id uuid;
BEGIN
  INSERT INTO public.rental_delay_reminders (
    rental_id, claimed_date, status, attempt_count, claimed_at, last_error
  )
  VALUES (_rental_id, _reminder_date, 'sending', 1, now(), NULL)
  ON CONFLICT (rental_id) DO UPDATE
  SET claimed_date = EXCLUDED.claimed_date,
      status = 'sending',
      attempt_count = CASE
        WHEN rental_delay_reminders.claimed_date = EXCLUDED.claimed_date
          THEN rental_delay_reminders.attempt_count + 1
        ELSE 1
      END,
      claimed_at = now(),
      last_error = NULL
  WHERE rental_delay_reminders.last_sent_date IS DISTINCT FROM _reminder_date
    AND (
      rental_delay_reminders.claimed_date IS DISTINCT FROM _reminder_date
      OR (
        rental_delay_reminders.status IN ('failed', 'sending')
        AND rental_delay_reminders.attempt_count < 3
        AND rental_delay_reminders.claimed_at <= now() - interval '15 minutes'
      )
    )
  RETURNING rental_id INTO _claimed_id;

  RETURN _claimed_id IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.claim_rental_delay_reminder(uuid, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_rental_delay_reminder(uuid, date) TO service_role;

CREATE OR REPLACE FUNCTION public.complete_rental_delay_reminder(
  _rental_id uuid,
  _reminder_date date,
  _status text,
  _error text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _updated_count integer;
BEGIN
  IF _status NOT IN ('sent', 'failed') THEN
    RAISE EXCEPTION 'Invalid rental reminder status.';
  END IF;

  UPDATE public.rental_delay_reminders
  SET status = _status,
      last_sent_date = CASE WHEN _status = 'sent' THEN _reminder_date ELSE last_sent_date END,
      last_sent_at = CASE WHEN _status = 'sent' THEN now() ELSE last_sent_at END,
      last_error = CASE WHEN _status = 'failed' THEN left(_error, 500) ELSE NULL END
  WHERE rental_id = _rental_id
    AND claimed_date = _reminder_date
    AND status = 'sending';

  GET DIAGNOSTICS _updated_count = ROW_COUNT;
  RETURN _updated_count > 0;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_rental_delay_reminder(uuid, date, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.complete_rental_delay_reminder(uuid, date, text, text) TO service_role;
