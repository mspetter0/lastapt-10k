-- ============================================================
-- 최후의 아파트 · 관리자 로그인 시도 제한 + 세션 토큰
-- ------------------------------------------------------------
-- 지금까지는 모든 admin_* 함수가 비밀번호를 그대로 받아 is_admin 으로 비교했고,
-- 틀려도 기록이 남지 않아 몇 번이든 맞혀 볼 수 있었다.
--
-- 바뀌는 점
--   · 비밀번호는 새 admin_login 함수에서만 확인한다.
--     같은 IP에서 15분 안에 5번 틀리면 그 IP는 15분 잠금,
--     모든 IP를 합쳐 15분 안에 20번 틀리면 전체 15분 잠금.
--   · 맞히면 12시간짜리 무작위 세션 토큰을 준다(서버엔 해시만 저장).
--     나머지 admin_* 함수는 이 토큰으로만 통과한다(정리 단계 이후).
--
-- 적용 순서 (중간에 관리자 화면이 멈추지 않음):
--   1) 이 파일 실행: admin_login·세션 테이블 추가.
--      is_admin 은 당분간 "토큰 또는 옛 비밀번호" 둘 다 받는다.
--   2) 새 assets/js/db.js·admin.js 배포 (로그인은 admin_login, 이후 요청은 토큰).
--   3) 새 화면으로 로그인되는지 확인한 뒤 admin_auth_cleanup.sql 실행
--      → is_admin 이 토큰만 받음. 이때부터 비밀번호 무제한 시도 경로가 닫힌다.
-- ============================================================

-- ------------------------------------------------------------
-- 1. 실패 기록 (외부 비공개)
-- ------------------------------------------------------------
create table if not exists public.admin_login_failures (
  id         bigserial primary key,
  ip         inet,                                  -- 알 수 없으면 null
  created_at timestamptz not null default now()
);
create index if not exists admin_login_failures_time_idx on public.admin_login_failures (created_at);
create index if not exists admin_login_failures_ip_idx   on public.admin_login_failures (ip, created_at);
alter table public.admin_login_failures enable row level security;
revoke all on public.admin_login_failures from anon, authenticated;

-- ------------------------------------------------------------
-- 2. 관리자 세션 (토큰 원문은 브라우저에만, 서버엔 sha256 해시만)
-- ------------------------------------------------------------
create table if not exists public.admin_sessions (
  token_hash bytea primary key,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists admin_sessions_exp_idx on public.admin_sessions (expires_at);
alter table public.admin_sessions enable row level security;
revoke all on public.admin_sessions from anon, authenticated;

-- ------------------------------------------------------------
-- 3. 로그인 RPC
--    실패는 예외 대신 반환값으로 알린다(예외는 실패 기록까지 되돌리므로).
-- ------------------------------------------------------------
create or replace function public.admin_login(p_key text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  c_window    constant interval := interval '15 minutes';
  c_ip_max    constant int := 5;
  c_total_max constant int := 20;
  v_ip     inet := public.request_client_ip();
  v_ip_n   int;
  v_all_n  int;
  v_oldest timestamptz;
  v_token  text;
begin
  -- 동시에 여러 번 들어와도 횟수 계산이 어긋나지 않게 직렬화
  perform pg_advisory_xact_lock(hashtextextended('lastapt10k-admin-login', 0));

  delete from public.admin_login_failures where created_at < now() - interval '1 day';

  select count(*) into v_ip_n from public.admin_login_failures
   where ip is not distinct from v_ip and created_at > now() - c_window;
  select count(*) into v_all_n from public.admin_login_failures
   where created_at > now() - c_window;

  if v_ip_n >= c_ip_max or v_all_n >= c_total_max then
    -- 잠금이 풀리는 시각: 기준 횟수를 넘긴 가장 오래된 실패 + 15분
    if v_ip_n >= c_ip_max then
      select created_at into v_oldest from public.admin_login_failures
       where ip is not distinct from v_ip and created_at > now() - c_window
       order by created_at desc offset c_ip_max - 1 limit 1;
    else
      select created_at into v_oldest from public.admin_login_failures
       where created_at > now() - c_window
       order by created_at desc offset c_total_max - 1 limit 1;
    end if;
    return jsonb_build_object(
      'ok', false, 'error', 'ADMIN_LOCKED',
      'retry_after', greatest(ceil(extract(epoch from (v_oldest + c_window - now()))), 1)::int
    );
  end if;

  if coalesce(p_key, '') = ''
     or not exists (select 1 from public.app_config where id = 1 and admin_key = p_key) then
    insert into public.admin_login_failures (ip) values (v_ip);
    return jsonb_build_object(
      'ok', false, 'error', 'ADMIN_DENIED',
      'remaining', greatest(least(c_ip_max - v_ip_n, c_total_max - v_all_n) - 1, 0)
    );
  end if;

  -- 성공: 이 IP의 실패 기록을 지우고 토큰 발급
  delete from public.admin_login_failures where ip is not distinct from v_ip;
  delete from public.admin_sessions where expires_at < now();

  v_token := encode(gen_random_bytes(32), 'hex');
  insert into public.admin_sessions (token_hash, expires_at)
  values (digest(v_token, 'sha256'), now() + interval '12 hours');

  return jsonb_build_object(
    'ok', true,
    'token', v_token,
    'stats', jsonb_build_object(
      'total',     (select count(*) from public.units),
      'confirmed', (select count(*) from public.units where status = 'CONFIRMED'),
      'pending',   (select count(*) from public.units where status = 'PENDING'),
      'revoked',   (select count(*) from public.units where status = 'REVOKED')
    )
  );
end;
$$;

revoke all on function public.admin_login(text) from public;
grant execute on function public.admin_login(text) to anon, authenticated;

-- 로그아웃: 그 토큰의 세션을 지운다 (틀린 토큰이면 아무 일도 없음)
create or replace function public.admin_logout(p_token text)
returns void
language sql
security definer
set search_path = public, extensions
as $$
  delete from public.admin_sessions where token_hash = digest(coalesce(p_token, ''), 'sha256');
$$;

revoke all on function public.admin_logout(text) from public;
grant execute on function public.admin_logout(text) to anon, authenticated;

-- ------------------------------------------------------------
-- 4. 관리자 확인 (전환 기간): 유효한 세션 토큰 또는 옛 비밀번호
--    admin_auth_cleanup.sql 에서 토큰만 받도록 바꾼다.
-- ------------------------------------------------------------
create or replace function public.is_admin(p_key text)
returns boolean
language sql stable security definer
set search_path = public, extensions
as $$
  select coalesce(p_key, '') <> ''
     and (
       exists (select 1 from public.admin_sessions
                where token_hash = digest(p_key, 'sha256') and expires_at > now())
       or exists (select 1 from public.app_config where id = 1 and admin_key = p_key)
     );
$$;

revoke all on function public.is_admin(text) from public;
revoke all on function public.is_admin(text) from anon;
revoke all on function public.is_admin(text) from authenticated;
