CREATE OR REPLACE FUNCTION public.assert_unit_schedule_available_at(
  _car_id uuid,
  _start_at timestamptz,
  _end_at timestamptz,
  _exclude_rental_id uuid DEFAULT NULL,
  _exclude_note_id uuid DEFAULT NULL,
  _exclude_service_id uuid DEFAULT NULL,
  _allow_maintenance boolean DEFAULT false
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _car public.cars;
  _start_date date;
  _end_date date;
BEGIN
  IF _start_at IS NULL OR _end_at IS NULL OR _end_at <= _start_at THEN
    RAISE EXCEPTION 'Rentang tanggal dan jam tidak valid.';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended(_car_id::text, 1));

  SELECT * INTO _car
  FROM public.cars
  WHERE id = _car_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unit tidak ditemukan.';
  END IF;

  IF _car.operational_status = 'inactive' THEN
    RAISE EXCEPTION 'Unit berstatus Inactive dan tidak dapat digunakan.';
  END IF;
  IF _car.operational_status = 'under_maintenance' AND NOT _allow_maintenance THEN
    RAISE EXCEPTION 'Unit sedang dalam perawatan dan tidak dapat digunakan.';
  END IF;

  _start_date := (_start_at AT TIME ZONE 'Asia/Jakarta')::date;
  _end_date := ((_end_at - interval '1 microsecond') AT TIME ZONE 'Asia/Jakarta')::date;

  IF NOT _allow_maintenance AND (
    (_car.annual_tax_due_date IS NOT NULL AND (
      (_car.annual_tax_due_date <= CURRENT_DATE AND _end_date >= CURRENT_DATE)
      OR _car.annual_tax_due_date BETWEEN _start_date AND _end_date
    ))
    OR (_car.plate_tax_due_date IS NOT NULL AND (
      (_car.plate_tax_due_date <= CURRENT_DATE AND _end_date >= CURRENT_DATE)
      OR _car.plate_tax_due_date BETWEEN _start_date AND _end_date
    ))
  ) THEN
    RAISE EXCEPTION 'Pajak kendaraan jatuh tempo dan unit tidak dapat digunakan sampai pajak dikonfirmasi.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.rental_records rental
    WHERE rental.car_id = _car_id
      AND rental.id IS DISTINCT FROM _exclude_rental_id
      AND rental.status IN ('pending', 'approved', 'active', 'overdue')
      AND (rental.start_date + COALESCE(rental.start_time, time '00:00')) AT TIME ZONE 'Asia/Jakarta' < _end_at
      AND CASE
        WHEN rental.end_date IS NULL THEN 'infinity'::timestamptz
        WHEN rental.status IN ('approved', 'active', 'overdue')
          AND rental.return_confirmed_at IS NULL
          AND (rental.end_date + COALESCE(rental.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta' <= now()
          THEN 'infinity'::timestamptz
        ELSE (rental.end_date + COALESCE(rental.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta'
      END > _start_at
  ) THEN
    RAISE EXCEPTION 'Unit sudah terbooking pada rentang tanggal dan jam tersebut.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.daily_notes note
    WHERE note.car_id = _car_id
      AND note.id IS DISTINCT FROM _exclude_note_id
      AND note.status IN ('pending_approval', 'active')
      AND (note.start_date + COALESCE(note.start_time, time '00:00')) AT TIME ZONE 'Asia/Jakarta' < _end_at
      AND CASE
        WHEN note.status = 'active'
          AND note.return_confirmed_at IS NULL
          AND (note.end_date + COALESCE(note.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta' <= now()
          THEN 'infinity'::timestamptz
        ELSE (note.end_date + COALESCE(note.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta'
      END > _start_at
  ) THEN
    RAISE EXCEPTION 'Unit sedang digunakan untuk Investigation pada rentang tanggal dan jam tersebut.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.service_records service
    WHERE service.car_id = _car_id
      AND service.id IS DISTINCT FROM _exclude_service_id
      AND service.status IN ('scheduled', 'in_progress')
      AND (service.service_date::timestamp AT TIME ZONE 'Asia/Jakarta') < _end_at
      AND CASE
        WHEN service.status = 'in_progress' THEN 'infinity'::timestamptz
        ELSE ((service.service_date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
      END > _start_at
  ) THEN
    RAISE EXCEPTION 'Unit memiliki jadwal Service pada rentang tanggal dan jam tersebut.';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_daily_note_schedule_conflict()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _start_at timestamptz;
  _end_at timestamptz;
BEGIN
  IF NEW.status IN ('pending_approval', 'active') THEN
    _start_at := (NEW.start_date + COALESCE(NEW.start_time, time '00:00')) AT TIME ZONE 'Asia/Jakarta';
    _end_at := (NEW.end_date + COALESCE(NEW.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta';
    PERFORM public.assert_unit_schedule_available_at(
      NEW.car_id, _start_at, _end_at, NULL, NEW.id, NULL
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_service_schedule_conflict()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _start_at timestamptz;
  _end_at timestamptz;
BEGIN
  IF NEW.status IN ('scheduled', 'in_progress') THEN
    _start_at := (NEW.service_date::timestamp AT TIME ZONE 'Asia/Jakarta');
    _end_at := CASE
      WHEN NEW.status = 'in_progress' THEN 'infinity'::timestamptz
      ELSE ((NEW.service_date + 1)::timestamp AT TIME ZONE 'Asia/Jakarta')
    END;
    PERFORM public.assert_unit_schedule_available_at(
      NEW.car_id, _start_at, _end_at, NULL, NULL, NEW.id, true
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.check_rental_schedule_conflict()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _start_at timestamptz;
  _end_at timestamptz;
BEGIN
  IF NEW.status IN ('pending', 'approved', 'active', 'overdue') THEN
    _start_at := (NEW.start_date + COALESCE(NEW.start_time, time '00:00')) AT TIME ZONE 'Asia/Jakarta';
    _end_at := CASE
      WHEN NEW.end_date IS NULL THEN 'infinity'::timestamptz
      ELSE (NEW.end_date + COALESCE(NEW.end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta'
    END;
    PERFORM public.assert_unit_schedule_available_at(
      NEW.car_id, _start_at, _end_at, NEW.id, NULL, NULL
    );
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_rental_cycle(
  _user_id uuid,
  _user_role integer,
  _car_ids uuid[],
  _renter_name text,
  _renter_email text,
  _renter_phone text,
  _start_date date,
  _start_time time,
  _end_date date,
  _end_time time,
  _purpose text,
  _notes text
)
RETURNS SETOF public.rental_records
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  _cycle_id uuid := gen_random_uuid();
  _car_id uuid;
  _unique_car_count integer;
  _status text;
  _start_at timestamptz;
  _end_at timestamptz;
BEGIN
  IF _user_role NOT IN (1, 2, 3, 4) THEN
    RAISE EXCEPTION 'Role tidak diizinkan membuat peminjaman.';
  END IF;
  IF _car_ids IS NULL OR cardinality(_car_ids) = 0 THEN
    RAISE EXCEPTION 'Pilih minimal satu unit.';
  END IF;

  SELECT count(DISTINCT selected.car_id)
  INTO _unique_car_count
  FROM unnest(_car_ids) AS selected(car_id);
  IF _unique_car_count <> cardinality(_car_ids) THEN
    RAISE EXCEPTION 'Unit yang sama tidak boleh dipilih lebih dari sekali.';
  END IF;
  IF _start_date IS NULL OR (_end_date IS NOT NULL AND _end_date < _start_date) THEN
    RAISE EXCEPTION 'Rentang tanggal dan jam peminjaman tidak valid.';
  END IF;

  _start_at := (_start_date + COALESCE(_start_time, time '00:00')) AT TIME ZONE 'Asia/Jakarta';
  _end_at := CASE
    WHEN _end_date IS NULL THEN 'infinity'::timestamptz
    ELSE (_end_date + COALESCE(_end_time, time '23:59:59')) AT TIME ZONE 'Asia/Jakarta'
  END;
  IF _end_at <= _start_at THEN
    RAISE EXCEPTION 'Jam selesai harus setelah jam mulai.';
  END IF;

  IF _user_role IN (3, 4) THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(_user_id::text, 0));
    IF EXISTS (
      SELECT 1
      FROM public.rental_records
      WHERE user_id = _user_id
        AND status IN ('pending', 'approved', 'active', 'overdue')
    ) THEN
      RAISE EXCEPTION 'Siklus peminjaman sebelumnya belum selesai. Tunggu sampai semua unit dikonfirmasi diterima.';
    END IF;
  END IF;

  FOR _car_id IN
    SELECT selected.car_id
    FROM unnest(_car_ids) AS selected(car_id)
    ORDER BY selected.car_id
  LOOP
    PERFORM public.assert_unit_schedule_available_at(_car_id, _start_at, _end_at);
  END LOOP;

  _status := CASE WHEN _user_role IN (3, 4) THEN 'pending' ELSE 'active' END;
  RETURN QUERY
  INSERT INTO public.rental_records (
    cycle_id, car_id, user_id, renter_name, renter_email, renter_phone,
    start_date, start_time, end_date, end_time, purpose, notes, status
  )
  SELECT
    _cycle_id, selected.car_id, _user_id, _renter_name, _renter_email, _renter_phone,
    _start_date, _start_time, _end_date, _end_time,
    COALESCE(_purpose, ''), COALESCE(_notes, ''), _status
  FROM unnest(_car_ids) AS selected(car_id)
  RETURNING *;
END;
$$;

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
  IF _user_role <> 1 THEN
    RAISE EXCEPTION 'Hanya Super Admin (Role 1) yang dapat menyetujui rental.';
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
      approved_at = now()
  WHERE id = _rental_id
  RETURNING * INTO _rental;

  RETURN _rental;
END;
$$;

REVOKE ALL ON FUNCTION public.assert_unit_schedule_available_at(uuid, timestamptz, timestamptz, uuid, uuid, uuid, boolean)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_daily_note_schedule_conflict()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_service_schedule_conflict()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.check_rental_schedule_conflict()
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.create_rental_cycle(uuid, integer, uuid[], text, text, text, date, time, date, time, text, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_rental_cycle(uuid, integer, uuid[], text, text, text, date, time, date, time, text, text)
  TO service_role;
REVOKE ALL ON FUNCTION public.approve_rental_cycle_unit(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.approve_rental_cycle_unit(uuid, uuid, uuid, integer)
  TO service_role;
