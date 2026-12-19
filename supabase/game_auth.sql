-- ============================================================
-- 최후의 아파트 · 게임 로그인과 점수 저장을 서버에서 검증
-- ------------------------------------------------------------
-- 적용 순서 (중간에 게임이 멈추지 않음):
--   1) 이 파일 실행: 로그인 테이블·함수와 새 저장 함수 submit_game_score_v2 추가.
--      옛 submit_game_score 는 그대로 두므로 지금 게임은 계속 동작한다.
--   2) issue_game_pins.sql 을 SQL Editor 에서 직접 실행해 새 PIN 발급 (결과는 비공개로 보관)
--   3) 새 game/index.html 배포 (로그인은 game_login, 저장은 submit_game_score_v2 사용)
--   4) 새 화면이 잘 되는지 확인한 뒤 game_auth_cleanup.sql 로 옛 submit_game_score 삭제
-- ============================================================

-- ------------------------------------------------------------
-- 1. PIN 해시 테이블 (클라이언트에서 읽을 수 없음)
-- ------------------------------------------------------------
create table if not exists public.game_pins (
  resident_code text primary key check (resident_code ~ '^10K-[0-9]{4}$'),
  pin_hash      text not null,                 -- extensions.crypt(pin, gen_salt('bf'))
  failed        smallint not null default 0,
  locked_until  timestamptz
);
alter table public.game_pins enable row level security;
revoke all on public.game_pins from anon, authenticated;

-- ------------------------------------------------------------
-- 2. 로그인 세션 토큰 (원문은 브라우저에만, 서버엔 해시만)
-- ------------------------------------------------------------
create table if not exists public.game_sessions (
  token_hash    bytea primary key,
  resident_code text not null references public.game_pins(resident_code) on delete cascade,
  created_at    timestamptz not null default now(),
  expires_at    timestamptz not null
);
create index if not exists game_sessions_code_idx on public.game_sessions (resident_code);
alter table public.game_sessions enable row level security;
revoke all on public.game_sessions from anon, authenticated;

-- ------------------------------------------------------------
-- 3. 로그인 RPC: PIN 확인 → 토큰 발급
--    같은 입주번호로 5번 틀리면 15분 잠금.
--    실패는 예외 대신 반환값으로 알린다(예외는 실패 횟수 기록까지 되돌리므로).
-- ------------------------------------------------------------
create or replace function public.game_login(p_code text, p_pin text)
returns jsonb
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code  text := upper(btrim(coalesce(p_code, '')));
  v_pin   text := btrim(coalesce(p_pin, ''));
  v_row   public.game_pins;
  v_token text;
begin
  if v_code !~ '^10K-[0-9]{4}$' or v_pin = '' then
    return jsonb_build_object('ok', false, 'error', 'LOGIN_FAILED');
  end if;

  select * into v_row from public.game_pins where resident_code = v_code for update;
  if not found then
    perform pg_sleep(0.3);
    return jsonb_build_object('ok', false, 'error', 'LOGIN_FAILED');
  end if;

  if v_row.locked_until is not null and v_row.locked_until > now() then
    return jsonb_build_object('ok', false, 'error', 'LOGIN_LOCKED');
  end if;

  if v_row.pin_hash <> crypt(v_pin, v_row.pin_hash) then
    update public.game_pins
       set failed       = case when failed + 1 >= 5 then 0 else failed + 1 end,
           locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' else locked_until end
     where resident_code = v_code;
    return jsonb_build_object('ok', false, 'error', 'LOGIN_FAILED');
  end if;

  if not exists (select 1 from public.units where resident_no = v_code and status = 'CONFIRMED') then
    return jsonb_build_object('ok', false, 'error', 'UNKNOWN_RESIDENT');
  end if;

  update public.game_pins set failed = 0, locked_until = null where resident_code = v_code;
  delete from public.game_sessions where expires_at < now();

  v_token := encode(gen_random_bytes(32), 'hex');
  insert into public.game_sessions (token_hash, resident_code, expires_at)
  values (digest(v_token, 'sha256'), v_code, now() + interval '30 days');

  return jsonb_build_object('ok', true, 'code', v_code, 'token', v_token);
end;
$$;

revoke all on function public.game_login(text, text) from public;
grant execute on function public.game_login(text, text) to anon, authenticated;

-- ------------------------------------------------------------
-- 4. 점수 저장 RPC (토큰 필수)
--    · 토큰이 그 입주번호의 유효한 세션이어야 함
--    · 최고 점수만 유지(낮은 점수로 덮어쓰기 불가)
--    · 같은 세대는 3초에 한 번까지만 반영
-- ------------------------------------------------------------
create or replace function public.submit_game_score_v2(
  p_token      text,
  p_day        smallint,
  p_score      integer,
  p_hp         smallint,
  p_mental     smallint,
  p_res_sum    smallint,
  p_item_value integer
)
returns public.game_scores
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_code text;
  v_row  public.game_scores;
begin
  select s.resident_code into v_code
    from public.game_sessions s
   where s.token_hash = digest(coalesce(p_token, ''), 'sha256')
     and s.expires_at > now();
  if v_code is null then
    raise exception 'SESSION_INVALID';
  end if;

  if p_day is null or p_day < 1 or p_day > 5 then
    raise exception 'INVALID_DAY';
  end if;

  insert into public.game_scores as g
    (resident_code, day, score, hp, mental, res_sum, item_value, updated_at)
  values (
    v_code, p_day,
    least(greatest(coalesce(p_score, 0), 0), 100000),
    least(greatest(coalesce(p_hp, 0), 0), 100),
    least(greatest(coalesce(p_mental, 0), 0), 100),
    least(greatest(coalesce(p_res_sum, 0), 0), 400),
    least(greatest(coalesce(p_item_value, 0), 0), 10000),
    now()
  )
  on conflict (resident_code) do update
    set day = excluded.day, score = excluded.score, hp = excluded.hp,
        mental = excluded.mental, res_sum = excluded.res_sum,
        item_value = excluded.item_value, updated_at = now()
    where excluded.score >= g.score
      and g.updated_at < now() - interval '3 seconds'
  returning * into v_row;

  if v_row.resident_code is null then
    -- 갱신 조건에 걸려 바뀌지 않은 경우: 현재 행을 그대로 돌려준다.
    select * into v_row from public.game_scores where resident_code = v_code;
  end if;
  return v_row;
end;
$$;

revoke all on function public.submit_game_score_v2(text, smallint, integer, smallint, smallint, smallint, integer) from public, anon, authenticated;
grant execute on function public.submit_game_score_v2(text, smallint, integer, smallint, smallint, smallint, integer) to anon, authenticated;
