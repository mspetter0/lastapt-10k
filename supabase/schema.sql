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
-- 4. 입주 신청 (누구나 호출, 규칙은 여기서 강제)
-- ------------------------------------------------------------
create or replace function public.apply_unit(
  p_dong text, p_floor int, p_unit int, p_handle text, p_role text
) returns jsonb
language plpgsql security definer set search_path = public
as $$
declare
  v_dong   text := upper(btrim(coalesce(p_dong, '')));
  v_handle text := lower(regexp_replace(coalesce(p_handle, ''), '\s', '', 'g'));
  v_role   text := btrim(regexp_replace(coalesce(p_role, ''), '\s+', ' ', 'g'));
  v_grade  text;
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

  if exists (select 1 from public.units
              where unit_code = v_dong || '-' || p_floor || '-' || p_unit
                and status in ('PENDING','CONFIRMED')) then
    raise exception 'UNIT_TAKEN';
  end if;

  if exists (select 1 from public.units
              where handle = v_handle and status in ('PENDING','CONFIRMED')) then
    raise exception 'HANDLE_TAKEN';
  end if;

  insert into public.units (unit_code, dong, floor, unit, handle, role, grade, status)
  values (v_dong || '-' || p_floor || '-' || p_unit, v_dong, p_floor, p_unit, v_handle, v_role, v_grade, 'PENDING')
  returning * into v_rec;

  return to_jsonb(v_rec);
exception
  when unique_violation then
    raise exception 'UNIT_TAKEN';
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

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';
