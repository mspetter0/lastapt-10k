-- ============================================================
-- 최후의 아파트: 100층의 겨울 · 생존 게임 실시간 랭킹
-- ------------------------------------------------------------
-- Supabase Dashboard > SQL Editor 에 이 파일 전체를 붙여 실행하세요.
--  1) public.game_scores 테이블 (세대당 1행, 최신 상태)
--  2) 공개(anon) 읽기 전용 SELECT + RLS
--  3) 점수 저장 RPC submit_game_score (SECURITY DEFINER, 값 검증)
--
-- 프런트(game/index.html · 미니앱)는
--   GET  /rest/v1/game_scores?select=*          → 전체 순위
--   POST /rest/v1/rpc/submit_game_score         → 내 세대 점수 upsert
-- 로만 접근합니다. direct INSERT/UPDATE/DELETE 권한은 주지 않습니다.
-- ============================================================

-- ------------------------------------------------------------
-- 1. 점수 테이블
-- ------------------------------------------------------------
create table if not exists public.game_scores (
  resident_code text primary key check (resident_code ~ '^10K-[0-9]{4}$'),
  day           smallint  not null default 1  check (day between 1 and 5),
  score         integer   not null default 0  check (score between 0 and 100000),
  hp            smallint  not null default 0  check (hp between 0 and 100),
  mental        smallint  not null default 0  check (mental between 0 and 100),
  res_sum       smallint  not null default 0  check (res_sum between 0 and 400),
  item_value    integer   not null default 0  check (item_value between 0 and 10000),
  updated_at    timestamptz not null default now()
);

comment on table public.game_scores is '최후의 아파트 생존 게임 · 세대별 최신 점수(1세대 1행). 미참여 세대는 행이 없다.';

create index if not exists game_scores_rank_idx
  on public.game_scores (score desc, resident_code);

alter table public.game_scores enable row level security;

-- 공개 사이트·미니앱은 순위를 누구나 읽을 수 있어야 한다.
drop policy if exists game_scores_read on public.game_scores;
create policy game_scores_read
  on public.game_scores
  for select
  to anon, authenticated
  using (true);

grant select on public.game_scores to anon, authenticated;
-- 순위표 조작을 막기 위해 직접 쓰기 권한은 회수한다(쓰기는 아래 RPC만).
revoke insert, update, delete, truncate on public.game_scores from anon, authenticated;

-- ------------------------------------------------------------
-- 2. 점수 저장 RPC
--    입주번호·일차·점수 범위를 서버에서 검증하고,
--    정식 입주(CONFIRMED) 세대의 입주번호만 받는다.
-- ------------------------------------------------------------
create or replace function public.submit_game_score(
  p_code       text,
  p_day        smallint,
  p_score      integer,
  p_hp         smallint,
  p_mental     smallint,
  p_res_sum    smallint,
  p_item_value integer
) returns public.game_scores
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text := upper(btrim(coalesce(p_code, '')));
  v_row  public.game_scores;
begin
  if v_code !~ '^10K-[0-9]{4}$' then
    raise exception 'INVALID_RESIDENT_CODE';
  end if;

  if not exists (
    select 1 from public.units
     where resident_no = v_code and status = 'CONFIRMED'
  ) then
    raise exception 'UNKNOWN_RESIDENT';
  end if;

  if p_day is null or p_day < 1 or p_day > 5 then
    raise exception 'INVALID_DAY';
  end if;

  insert into public.game_scores as g
    (resident_code, day, score, hp, mental, res_sum, item_value, updated_at)
  values (
    v_code,
    p_day,
    least(greatest(coalesce(p_score, 0), 0), 100000),
    least(greatest(coalesce(p_hp, 0), 0), 100),
    least(greatest(coalesce(p_mental, 0), 0), 100),
    least(greatest(coalesce(p_res_sum, 0), 0), 400),
    least(greatest(coalesce(p_item_value, 0), 0), 10000),
    now()
  )
  on conflict (resident_code) do update
    set day        = excluded.day,
        score      = excluded.score,
        hp         = excluded.hp,
        mental     = excluded.mental,
        res_sum    = excluded.res_sum,
        item_value = excluded.item_value,
        updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

revoke all on function public.submit_game_score(text, smallint, integer, smallint, smallint, smallint, integer) from public;
grant execute on function public.submit_game_score(text, smallint, integer, smallint, smallint, smallint, integer) to anon, authenticated;

-- ------------------------------------------------------------
-- 3. 확인
-- ------------------------------------------------------------
select count(*) as scored_units from public.game_scores;
