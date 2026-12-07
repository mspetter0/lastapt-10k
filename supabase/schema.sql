-- ============================================================
-- 최후의 아파트 1만 · Supabase 스키마 (무료 플랜 기준)
-- ------------------------------------------------------------
-- Supabase Dashboard > SQL Editor 에 이 파일 전체를 붙여 실행하세요.
--  1) 아래 'CHANGE-ME...' 를 관리자 비밀번호로 바꾸세요.
--  2) assets/js/config.js 의 backend='supabase', url, anonKey 를 채우세요.
--  3) 관리자 페이지(admin.html)에서 같은 비밀번호로 로그인합니다.
-- ============================================================

create extension if not exists pgcrypto;

-- ------------------------------------------------------------
-- 1. 설정 (관리자 키) — RLS 정책 없음 = 외부에서 직접 읽기 불가
-- ------------------------------------------------------------
create table if not exists public.app_config (
  id        smallint primary key default 1 check (id = 1),
  admin_key text not null
);

insert into public.app_config (id, admin_key)
values (1, 'CHANGE-ME-admin-key')
on conflict (id) do nothing;

-- 같은 IP에서 최근 24시간 안에 받을 수 있는 임시 입주권 수 (0 = 제한 없음)
alter table public.app_config add column if not exists apply_max_per_day smallint not null default 3;

alter table public.app_config enable row level security;

-- ------------------------------------------------------------
-- 2. 입주 세대
-- ------------------------------------------------------------
create sequence if not exists public.resident_seq start with 1;

create table if not exists public.units (
  id           uuid primary key default gen_random_uuid(),
  unit_code    text not null,                       -- 'A-99-3'
  dong         text not null check (dong ~ '^[A-J]$'),
  floor        smallint not null check (floor between 1 and 100),
  unit         smallint not null check (unit between 1 and 10),
  handle       text not null,                       -- '@minsu54' (소문자 정규화)
  role         text not null default '' check (char_length(role) <= 60),
  grade        text not null check (grade in ('ROYAL','MIDDLE','BASE')), -- 저장용 3값(기존 데이터 호환). 화면 등급은 프런트에서 층 기준 4단계로 계산
  status       text not null default 'PENDING' check (status in ('PENDING','CONFIRMED','REVOKED')),
  resident_no  text,                                -- '10K-0001' (승인 시 발급)
  created_at   timestamptz not null default now(),
  confirmed_at timestamptz,
  revoked_at   timestamptz
);

-- 같은 호수·같은 아이디는 '살아있는' 신청(PENDING/CONFIRMED) 1건만 허용
create unique index if not exists units_active_unit_idx
  on public.units (unit_code) where status in ('PENDING','CONFIRMED');

create unique index if not exists units_active_handle_idx
  on public.units (handle) where status in ('PENDING','CONFIRMED');

create index if not exists units_status_idx on public.units (status);
create index if not exists units_handle_idx on public.units (handle);

alter table public.units enable row level security;

-- 공개 읽기: 살아있는 세대만 (지도·명단 표시용). 쓰기는 정책 없음 = 차단.
drop policy if exists units_public_read on public.units;
create policy units_public_read on public.units
  for select to anon, authenticated
  using (status in ('PENDING','CONFIRMED'));

-- 테이블 권한: Supabase 신규 프로젝트는 RLS 정책만으로는 부족하고 GRANT 가 따로 필요합니다.
-- (없으면 REST 조회가 42501 "permission denied for table units" 로 막힙니다)
grant usage on schema public to anon, authenticated;
grant select on public.units to anon, authenticated;
revoke insert, update, delete on public.units from anon, authenticated;
revoke all on public.app_config from anon, authenticated;

-- ------------------------------------------------------------
-- 3. 관리자 키 확인 (외부에서 직접 호출 금지)
-- ------------------------------------------------------------
create or replace function public.is_admin(p_key text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select coalesce(p_key, '') <> ''
     and exists (select 1 from public.app_config where id = 1 and admin_key = p_key);
$$;

revoke all on function public.is_admin(text) from public;
revoke all on function public.is_admin(text) from anon;
revoke all on function public.is_admin(text) from authenticated;

-- ------------------------------------------------------------
-- 3b. 신청 시도 로그 (IP 제한용 · 외부 비공개)
-- ------------------------------------------------------------
-- 성공한 신청만 1건씩 기록합니다. RLS 정책 없음 + 권한 회수 = anon/authenticated 접근 불가.
create table if not exists public.apply_attempts (
  id         bigserial primary key,
  ip         inet not null,
  handle     text not null,
  unit_code  text not null,
  created_at timestamptz not null default now()
);

create index if not exists apply_attempts_ip_idx on public.apply_attempts (ip, created_at desc);
create index if not exists apply_attempts_created_idx on public.apply_attempts (created_at);

alter table public.apply_attempts enable row level security;
revoke all on public.apply_attempts from anon, authenticated;
revoke all on sequence public.apply_attempts_id_seq from anon, authenticated;

-- ------------------------------------------------------------
-- 3c. 요청한 사람의 IP (Supabase 프록시가 붙여 주는 헤더만 신뢰)
-- ------------------------------------------------------------
--  sb-forwarded-for  : Supabase 게이트웨이가 넣는 실제 접속 IP (클라이언트가 위조 불가)
--  cf-connecting-ip  : Cloudflare가 넣는 접속 IP (fallback)
--  x-forwarded-for   : 있으면 마지막 홉(프록시가 덧붙인 값)만 사용 (fallback)
create or replace function public.request_client_ip()
returns inet
language plpgsql stable
as $$
declare
  h jsonb;
  v text;
  p text[];
begin
  begin
    h := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::jsonb;
  exception when others then
    h := '{}'::jsonb;
  end;

  v := nullif(btrim(coalesce(h ->> 'sb-forwarded-for', '')), '');
  if v is null then
    v := nullif(btrim(coalesce(h ->> 'cf-connecting-ip', '')), '');
  end if;

  if v is not null then
    p := string_to_array(v, ',');
    v := btrim(p[1]);
  else
    v := nullif(btrim(coalesce(h ->> 'x-forwarded-for', '')), '');
    if v is not null then
      p := string_to_array(v, ',');
      v := btrim(p[array_length(p, 1)]);
    end if;
  end if;

  if v is null then
    return null;
  end if;
  begin
    return v::inet;
  exception when others then
    return null;
  end;
end;
$$;

revoke all on function public.request_client_ip() from public, anon, authenticated;

-- ------------------------------------------------------------
-- 4. 입주 신청 (누구나 호출, 규칙은 여기서 강제)
-- ------------------------------------------------------------
--  실제 IP 확인은 공개 함수 apply_unit 이 하고, 규칙은 apply_unit_core 한 곳에 모읍니다.
create or replace function public.apply_unit(
  p_dong text, p_floor int, p_unit int, p_handle text, p_role text
) returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  return public.apply_unit_core(
    public.request_client_ip(), p_dong, p_floor, p_unit, p_handle, p_role
  );
end;
$$;

-- 내부 구현 — 클라이언트가 직접 호출할 수 없습니다(아래 grant 회수).
create or replace function public.apply_unit_core(
  p_ip inet, p_dong text, p_floor int, p_unit int, p_handle text, p_role text
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_dong   text := upper(btrim(coalesce(p_dong, '')));
  v_handle text := lower(regexp_replace(coalesce(p_handle, ''), '\s', '', 'g'));
  v_role   text := btrim(regexp_replace(coalesce(p_role, ''), '\s+', ' ', 'g'));
  v_grade  text;
  v_code   text;
  v_max    int;
  v_used   int;
  v_rec    public.units;
begin
  if v_handle <> '' and left(v_handle, 1) <> '@' then
    v_handle := '@' || v_handle;
  end if;

  if v_dong !~ '^[A-J]$' or p_floor not between 1 and 100 or p_unit not between 1 and 10 then
    raise exception 'INVALID_UNIT';
  end if;
  if v_handle !~ '^@[a-z0-9._]{2,30}$' then
    raise exception 'INVALID_HANDLE';
  end if;
  if char_length(v_role) < 2 or char_length(v_role) > 60 then
    raise exception 'INVALID_ROLE';
  end if;

  v_grade := case when p_floor >= 90 then 'ROYAL' when p_floor >= 50 then 'MIDDLE' else 'BASE' end;
  v_code  := v_dong || '-' || p_floor || '-' || p_unit;

  if exists (select 1 from public.units
              where unit_code = v_code and status in ('PENDING','CONFIRMED')) then
    raise exception 'UNIT_TAKEN';
  end if;

  if exists (select 1 from public.units
              where handle = v_handle and status in ('PENDING','CONFIRMED')) then
    raise exception 'HANDLE_TAKEN';
  end if;

  -- IP 연속 신청 제한 — 같은 IP에서 최근 24시간 성공 신청이 apply_max_per_day 건이면 막는다.
  -- 가족·매장처럼 한 와이파이를 같이 쓰는 경우를 위해 하루 3건(기본)으로 넉넉히 둡니다.
  select coalesce(apply_max_per_day, 3) into v_max from public.app_config where id = 1;
  if p_ip is not null and coalesce(v_max, 3) > 0 then
    -- 같은 IP의 동시 요청이 한도를 넘겨 함께 통과하지 않도록 직렬화
    perform pg_advisory_xact_lock(hashtextextended('lastapt10k-ip:' || host(p_ip), 0));
    delete from public.apply_attempts where created_at < now() - interval '7 days';
    select count(*) into v_used from public.apply_attempts
     where ip = p_ip and created_at > now() - interval '24 hours';
    if v_used >= v_max then
      raise exception 'IP_LIMIT';
    end if;
  end if;

  insert into public.units (unit_code, dong, floor, unit, handle, role, grade, status)
  values (v_code, v_dong, p_floor, p_unit, v_handle, v_role, v_grade, 'PENDING')
  returning * into v_rec;

  if p_ip is not null then
    insert into public.apply_attempts (ip, handle, unit_code) values (p_ip, v_handle, v_code);
  end if;

  return to_jsonb(v_rec);
exception
  when unique_violation then
    raise exception 'UNIT_TAKEN';
end;
$$;

-- IP 한도 현황 — 내 접속 IP로 몇 건 신청했는지 (신청 화면 안내용, 개인정보 아님)
create or replace function public.apply_quota()
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_ip  inet := public.request_client_ip();
  v_max int;
  v_used int;
begin
  select coalesce(apply_max_per_day, 3) into v_max from public.app_config where id = 1;
  if v_ip is null then
    return jsonb_build_object('ip', null, 'limit', coalesce(v_max, 3), 'used', null, 'remaining', null);
  end if;
  select count(*) into v_used from public.apply_attempts
   where ip = v_ip and created_at > now() - interval '24 hours';
  return jsonb_build_object(
    'ip', host(v_ip),
    'limit', coalesce(v_max, 3),
    'used', v_used,
    'remaining', greatest(coalesce(v_max, 3) - v_used, 0)
  );
end;
$$;

-- ------------------------------------------------------------
-- 5. 내 입주권 조회 (아이디 기준, 회수 기록까지)
-- ------------------------------------------------------------
create or replace function public.lookup_unit(p_handle text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_handle text := lower(regexp_replace(coalesce(p_handle, ''), '\s', '', 'g'));
  v_rec    public.units;
begin
  if v_handle <> '' and left(v_handle, 1) <> '@' then
    v_handle := '@' || v_handle;
  end if;
  if v_handle !~ '^@[a-z0-9._]{2,30}$' then
    raise exception 'INVALID_HANDLE';
  end if;

  select * into v_rec from public.units
   where handle = v_handle
   order by (status in ('PENDING','CONFIRMED')) desc, created_at desc
   limit 1;

  if v_rec.id is null then
    raise exception 'NOT_FOUND';
  end if;
  return to_jsonb(v_rec);
end;
$$;

-- ------------------------------------------------------------
-- 6. 관리자 기능
-- ------------------------------------------------------------
create or replace function public.admin_list(p_key text, p_status text)
returns setof public.units
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin(p_key) then
    raise exception 'ADMIN_DENIED';
  end if;

  return query
    select * from public.units u
     where p_status is null or p_status = 'ALL' or u.status = p_status
     order by u.created_at desc;
end;
$$;

create or replace function public.admin_approve(p_key text, p_ids uuid[])
returns setof public.units
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin(p_key) then
    raise exception 'ADMIN_DENIED';
  end if;

  return query
  with updated as (
    update public.units u
       set status = 'CONFIRMED',
           confirmed_at = now(),
           resident_no = '10K-' || lpad(nextval('public.resident_seq')::text, 4, '0')
     where u.id = any(p_ids)
       and u.status = 'PENDING'
    returning u.*
  )
  select * from updated;
end;
$$;

create or replace function public.admin_revoke(p_key text, p_ids uuid[], p_mode text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_count int := 0;
begin
  if not public.is_admin(p_key) then
    raise exception 'ADMIN_DENIED';
  end if;

  if coalesce(p_mode, 'revoke') = 'clear' then
    delete from public.units where id = any(p_ids);
    get diagnostics v_count = row_count;
  else
    update public.units
       set status = 'REVOKED', revoked_at = now()
     where id = any(p_ids) and status <> 'REVOKED';
    get diagnostics v_count = row_count;
  end if;

  return jsonb_build_object('ok', true, 'mode', coalesce(p_mode, 'revoke'), 'count', v_count);
end;
$$;

-- IP 한도 초기화 — 같은 와이파이를 쓰는 가족이 막혔을 때 관리자가 그 IP의 기록을 지운다.
create or replace function public.admin_reset_ip_limit(p_key text, p_ip text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_count int := 0;
  v_ip inet;
begin
  if not public.is_admin(p_key) then
    raise exception 'ADMIN_DENIED';
  end if;

  begin
    v_ip := nullif(btrim(coalesce(p_ip, '')), '')::inet;
  exception when others then
    raise exception 'INVALID_IP';
  end;
  if v_ip is null then
    raise exception 'INVALID_IP';
  end if;

  delete from public.apply_attempts where ip = v_ip;
  get diagnostics v_count = row_count;
  return jsonb_build_object('ok', true, 'ip', host(v_ip), 'deleted', v_count);
end;
$$;

create or replace function public.admin_stats(p_key text)
returns jsonb
language plpgsql security definer set search_path = public
as $$
begin
  if not public.is_admin(p_key) then
    raise exception 'ADMIN_DENIED';
  end if;

  return jsonb_build_object(
    'total',     (select count(*) from public.units),
    'confirmed', (select count(*) from public.units where status = 'CONFIRMED'),
    'pending',   (select count(*) from public.units where status = 'PENDING'),
    'revoked',   (select count(*) from public.units where status = 'REVOKED')
  );
end;
$$;

-- 공개 RPC 실행 권한
grant execute on function public.apply_unit(text, int, int, text, text) to anon, authenticated;
grant execute on function public.lookup_unit(text) to anon, authenticated;
grant execute on function public.admin_list(text, text) to anon, authenticated;
grant execute on function public.admin_approve(text, uuid[]) to anon, authenticated;
grant execute on function public.admin_revoke(text, uuid[], text) to anon, authenticated;
grant execute on function public.admin_stats(text) to anon, authenticated;
grant execute on function public.admin_reset_ip_limit(text, text) to anon, authenticated;

grant execute on function public.apply_unit(text, int, int, text, text) to anon, authenticated;
grant execute on function public.apply_quota() to anon, authenticated;

-- 내부 구현·IP 헬퍼는 클라이언트가 직접 호출할 수 없습니다.
revoke all on function public.apply_unit_core(inet, text, int, int, text, text) from public, anon, authenticated;
revoke all on function public.request_client_ip() from public, anon, authenticated;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';
