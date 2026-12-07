ALTER TABLE public.rental_records
  ADD COLUMN IF NOT EXISTS key_handover_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS key_handed_over_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS key_handed_over_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

ALTER TABLE public.daily_notes
  ADD COLUMN IF NOT EXISTS key_handover_required boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS key_handed_over_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS key_handed_over_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancelled_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

ALTER TABLE public.daily_notes
  DROP CONSTRAINT IF EXISTS daily_notes_status_check,
  ADD CONSTRAINT daily_notes_status_check
    CHECK (status IN ('pending_approval', 'active', 'completed', 'rejected', 'cancelled'));

CREATE OR REPLACE FUNCTION public.require_key_handover_before_rental_return()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.return_confirmed_at IS NOT NULL
    AND NEW.key_handover_required
    AND NEW.key_handed_over_at IS NULL THEN
    RAISE EXCEPTION 'Serah-terima kunci harus dikonfirmasi sebelum menerima kembali unit.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.require_key_handover_before_investigation_return()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.return_confirmed_at IS NOT NULL
    AND NEW.key_handover_required
    AND NEW.key_handed_over_at IS NULL THEN
    RAISE EXCEPTION 'Serah-terima kunci harus dikonfirmasi sebelum menerima kembali unit.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.require_key_handover_before_rental_itinerary_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.submitted_at IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.rental_records
    WHERE id = NEW.rental_id
      AND key_handover_required
      AND key_handed_over_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Admin harus mengonfirmasi serah-terima kunci sebelum itinerary akhir dikirim.';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.require_key_handover_before_investigation_itinerary_submission()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NEW.submitted_at IS NOT NULL AND EXISTS (
    SELECT 1
    FROM public.daily_notes
    WHERE id = NEW.note_id
      AND key_handover_required
      AND key_handed_over_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Admin harus mengonfirmasi serah-terima kunci sebelum itinerary akhir dikirim.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS rental_key_handover_before_return ON public.rental_records;
CREATE TRIGGER rental_key_handover_before_return
  BEFORE UPDATE OF return_confirmed_at ON public.rental_records
  FOR EACH ROW
  EXECUTE FUNCTION public.require_key_handover_before_rental_return();

DROP TRIGGER IF EXISTS investigation_key_handover_before_return ON public.daily_notes;
CREATE TRIGGER investigation_key_handover_before_return
  BEFORE UPDATE OF return_confirmed_at ON public.daily_notes
  FOR EACH ROW
  EXECUTE FUNCTION public.require_key_handover_before_investigation_return();

DROP TRIGGER IF EXISTS rental_key_handover_before_itinerary_submission ON public.rental_return_itineraries;
CREATE TRIGGER rental_key_handover_before_itinerary_submission
  BEFORE INSERT OR UPDATE OF submitted_at ON public.rental_return_itineraries
  FOR EACH ROW
  EXECUTE FUNCTION public.require_key_handover_before_rental_itinerary_submission();

DROP TRIGGER IF EXISTS investigation_key_handover_before_itinerary_submission ON public.daily_note_return_itineraries;
CREATE TRIGGER investigation_key_handover_before_itinerary_submission
  BEFORE INSERT OR UPDATE OF submitted_at ON public.daily_note_return_itineraries
  FOR EACH ROW
  EXECUTE FUNCTION public.require_key_handover_before_investigation_itinerary_submission();

CREATE OR REPLACE FUNCTION public.approve_rental_cycle_unit(
  _rental_id uuid,
  _car_id uuid,
  _approved_by uuid,
  _user_role integer
)
RETURNS public.rental_records
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _rental public.rental_records;
  _start_at timestamptz;
  _end_at timestamptz;
BEGIN
  IF _user_role NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Hanya Role 1 atau 2 yang dapat menyetujui rental.';
  END IF;

  SELECT * INTO _rental
  FROM public.rental_records
  WHERE id = _rental_id AND status = 'pending'
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permintaan rental tidak ditemukan atau sudah diproses.';
  END IF;

  _start_at := (_rental.start_date + COALESCE(_rental.start_time, time '00:00')) AT TIME ZONE 'Asia/Jakarta';
  _end_at := CASE
    WHEN _rental.end_date IS NULL THEN 'infinity'::timestamptz
    ELSE (_rental.end_date + COALESCE(_rental.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta'
  END;
  PERFORM public.assert_unit_schedule_available_at(_car_id, _start_at, _end_at, _rental_id);

  UPDATE public.rental_records
  SET status = 'approved',
      car_id = _car_id,
      approved_by = _approved_by,
      approved_at = now(),
      key_handover_required = true
  WHERE id = _rental_id
  RETURNING * INTO _rental;

  RETURN _rental;
END;
$$;

CREATE OR REPLACE FUNCTION public.review_daily_note(
  _note_id uuid,
  _reviewed_by uuid,
  _user_role integer,
  _decision text,
  _rejection_comment text
)
RETURNS public.daily_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _updated_note public.daily_notes;
BEGIN
  IF _user_role NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Hanya Role 1 atau 2 yang dapat mereview Investigation.';
  END IF;
  IF _decision NOT IN ('approved', 'rejected') THEN
    RAISE EXCEPTION 'Keputusan review tidak valid.';
  END IF;
  IF _decision = 'rejected'
    AND length(btrim(COALESCE(_rejection_comment, ''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Alasan penolakan Investigation wajib diisi dan maksimal 500 karakter.';
  END IF;

  UPDATE public.daily_notes
  SET status = CASE WHEN _decision = 'approved' THEN 'active' ELSE 'rejected' END,
      rejection_comment = CASE WHEN _decision = 'rejected' THEN btrim(_rejection_comment) ELSE NULL END,
      reviewed_by = _reviewed_by,
      reviewed_at = now(),
      key_handover_required = (_decision = 'approved')
  WHERE id = _note_id
    AND status = 'pending_approval'
  RETURNING * INTO _updated_note;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Investigation tidak ditemukan atau sudah direview.';
  END IF;

  RETURN _updated_note;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_rental_key_handover(
  _rental_id uuid,
  _confirmed_by uuid,
  _user_role integer
)
RETURNS public.rental_records
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _rental public.rental_records;
BEGIN
  IF _user_role NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Hanya Role 1 atau 2 yang dapat mengonfirmasi serah-terima kunci.';
  END IF;

  UPDATE public.rental_records
  SET status = 'active',
      key_handed_over_by = _confirmed_by,
      key_handed_over_at = now()
  WHERE id = _rental_id
    AND status = 'approved'
    AND key_handover_required
    AND key_handed_over_at IS NULL
  RETURNING * INTO _rental;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transportation tidak menunggu serah-terima kunci atau sudah diproses.';
  END IF;

  RETURN _rental;
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_investigation_key_handover(
  _note_id uuid,
  _confirmed_by uuid,
  _user_role integer
)
RETURNS public.daily_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _note public.daily_notes;
BEGIN
  IF _user_role NOT IN (1, 2) THEN
    RAISE EXCEPTION 'Hanya Role 1 atau 2 yang dapat mengonfirmasi serah-terima kunci.';
  END IF;

  UPDATE public.daily_notes
  SET key_handed_over_by = _confirmed_by,
      key_handed_over_at = now()
  WHERE id = _note_id
    AND status = 'active'
    AND key_handover_required
    AND key_handed_over_at IS NULL
  RETURNING * INTO _note;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Investigation tidak menunggu serah-terima kunci atau sudah diproses.';
  END IF;

  RETURN _note;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_rental_request(
  _rental_id uuid,
  _user_id uuid,
  _user_role integer,
  _reason text
)
RETURNS public.rental_records
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _rental public.rental_records;
BEGIN
  IF _user_role NOT IN (1, 2, 3, 4)
    OR length(btrim(COALESCE(_reason, ''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Alasan pembatalan Transportation wajib diisi dan maksimal 500 karakter.';
  END IF;

  UPDATE public.rental_records
  SET status = 'cancelled',
      cancelled_by = _user_id,
      cancelled_at = now(),
      cancellation_reason = btrim(_reason)
  WHERE id = _rental_id
    AND user_id = _user_id::text
    AND key_handed_over_at IS NULL
    AND (
      status = 'pending'
      OR (status = 'approved' AND key_handover_required)
    )
  RETURNING * INTO _rental;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Transportation tidak dapat dibatalkan: hanya pemohon yang dapat membatalkan sebelum kunci diserahkan.';
  END IF;

  RETURN _rental;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_investigation_request(
  _note_id uuid,
  _user_id uuid,
  _user_role integer,
  _reason text
)
RETURNS public.daily_notes
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _note public.daily_notes;
BEGIN
  IF _user_role NOT IN (1, 2, 3, 4)
    OR length(btrim(COALESCE(_reason, ''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Alasan pembatalan Investigation wajib diisi dan maksimal 500 karakter.';
  END IF;

  UPDATE public.daily_notes
  SET status = 'cancelled',
      cancelled_by = _user_id,
      cancelled_at = now(),
      cancellation_reason = btrim(_reason)
  WHERE id = _note_id
    AND created_by = _user_id
    AND key_handed_over_at IS NULL
    AND (
      status = 'pending_approval'
      OR (status = 'active' AND key_handover_required)
    )
  RETURNING * INTO _note;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Investigation tidak dapat dibatalkan: hanya pemohon yang dapat membatalkan sebelum kunci diserahkan.';
  END IF;

  RETURN _note;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_rental_cycle_unit(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_rental_cycle_unit(uuid, uuid, uuid, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.review_daily_note(uuid, uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_daily_note(uuid, uuid, integer, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.confirm_rental_key_handover(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_rental_key_handover(uuid, uuid, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.confirm_investigation_key_handover(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_investigation_key_handover(uuid, uuid, integer)
  TO service_role;
REVOKE ALL ON FUNCTION public.cancel_rental_request(uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_rental_request(uuid, uuid, integer, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.cancel_investigation_request(uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cancel_investigation_request(uuid, uuid, integer, text)
  TO service_role;
