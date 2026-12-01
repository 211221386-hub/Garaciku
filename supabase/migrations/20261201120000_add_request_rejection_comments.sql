ALTER TABLE public.rental_records
  ADD COLUMN IF NOT EXISTS rejection_comment text;

ALTER TABLE public.daily_notes
  ADD COLUMN IF NOT EXISTS rejection_comment text;

DROP FUNCTION IF EXISTS public.reject_rental_cycle_unit(uuid, uuid, integer);

CREATE FUNCTION public.reject_rental_cycle_unit(
  _rental_id uuid,
  _rejected_by uuid,
  _user_role integer,
  _rejection_comment text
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
    RAISE EXCEPTION 'Hanya Role 1 atau 2 yang dapat menolak rental.';
  END IF;
  IF length(btrim(COALESCE(_rejection_comment, ''))) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Alasan penolakan Transportation wajib diisi dan maksimal 500 karakter.';
  END IF;

  UPDATE public.rental_records
  SET status = 'rejected',
      rejection_comment = btrim(_rejection_comment),
      approved_by = _rejected_by,
      approved_at = now()
  WHERE id = _rental_id
    AND status = 'pending'
  RETURNING * INTO _rental;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permintaan rental tidak ditemukan atau sudah diproses.';
  END IF;

  RETURN _rental;
END;
$$;

DROP FUNCTION IF EXISTS public.review_daily_note(uuid, uuid, integer, text);

CREATE FUNCTION public.review_daily_note(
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
      reviewed_at = now()
  WHERE id = _note_id
    AND status = 'pending_approval'
  RETURNING * INTO _updated_note;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Investigation tidak ditemukan atau sudah direview.';
  END IF;

  RETURN _updated_note;
END;
$$;

REVOKE ALL ON FUNCTION public.reject_rental_cycle_unit(uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.reject_rental_cycle_unit(uuid, uuid, integer, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.review_daily_note(uuid, uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.review_daily_note(uuid, uuid, integer, text, text)
  TO service_role;
