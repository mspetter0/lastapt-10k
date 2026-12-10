-- ============================================================
-- 최후의 아파트 1만 · 관리자 입주민 정보 수정 (역할 변경 + 호실 이동)
-- ------------------------------------------------------------
-- Supabase Dashboard > SQL Editor 에 이 파일 전체를 붙여 실행하세요.
--  1) admin_update_resident(p_key, p_id, p_role, p_unit_code) RPC 추가
--  2) 관리자 키 인증(public.is_admin) 유지 · anon 은 RPC 실행 권한만
--
-- 동작
--  · 역할만 바꾸기     : p_unit_code 를 비우고 p_role 만 준다.
--  · 호실(이사) 바꾸기 : p_unit_code 에 'E-72-3' 형태를 준다. 목표 호실이 비어 있어야 한다.
--  · 한 트랜잭션 안에서 한 행만 UPDATE → 입주번호·상태·확정일·아이디는 그대로 유지된다.
--  · game_scores 는 resident_no(입주번호) 기준이라 호실을 옮겨도 순위가 끊기지 않는다.
-- ============================================================

create or replace function public.admin_update_resident(
  p_key       text,
  p_id        uuid,
  p_role      text default null,
  p_unit_code text default null
) returns jsonb
language plpgsql security definer set search_path = public
as $_admin_update_resident$
declare
  v_old      public.units;
  v_rec      public.units;
  v_role     text;
  v_code     text;
  v_dong     text;
  v_floor    int;
  v_unit     int;
  v_moved    boolean := false;
begin
  if not public.is_admin(p_key) then
    raise exception 'ADMIN_DENIED';
  end if;

  if p_id is null then
    raise exception 'NOT_FOUND';
  end if;

  -- 같은 세대를 두 관리자가 동시에 옮겨도 한 번만 통과하도록 행 잠금
  select * into v_old from public.units where id = p_id for update;
  if v_old.id is null then
    raise exception 'NOT_FOUND';
  end if;
  if v_old.status = 'REVOKED' then
    raise exception 'NOT_ACTIVE';
  end if;

  -- 역할 — 비우면 기존 값 유지, 주면 공백 정리 후 2~60자 검증
  v_role := case
              when p_role is null then v_old.role
              else btrim(regexp_replace(p_role, '\s+', ' ', 'g'))
            end;
  if char_length(coalesce(v_role, '')) < 2 or char_length(v_role) > 60 then
    raise exception 'INVALID_ROLE';
  end if;

  -- 호실 — 비우거나 지금 호실과 같으면 이동 없음
  v_code := nullif(upper(btrim(coalesce(p_unit_code, ''))), '');
  if v_code = v_old.unit_code then
    v_code := null;
  end if;

  if v_code is not null then
    if v_code !~ '^[A-J]-(100|[1-9][0-9]?)-(10|[1-9])$' then
      raise exception 'INVALID_UNIT';
    end if;
    v_dong  := split_part(v_code, '-', 1);
    v_floor := split_part(v_code, '-', 2)::int;
    v_unit  := split_part(v_code, '-', 3)::int;

    -- 목표 호실은 비어 있어야 한다(공실 = 살아있는 PENDING/CONFIRMED 세대가 없음)
    if exists (
      select 1 from public.units u
       where u.unit_code = v_code
         and u.id <> p_id
         and u.status in ('PENDING', 'CONFIRMED')
    ) then
      raise exception 'UNIT_TAKEN';
    end if;
  end if;

  begin
    update public.units u
       set role      = v_role,
           unit_code = coalesce(v_code, u.unit_code),
           dong      = coalesce(v_dong, u.dong),
           floor     = coalesce(v_floor, u.floor),
           unit      = coalesce(v_unit, u.unit),
           grade     = case
                         when v_floor is null then u.grade
                         when v_floor >= 90 then 'ROYAL'
                         when v_floor >= 50 then 'MIDDLE'
                         else 'BASE'
                       end
     where u.id = p_id
    returning * into v_rec;
  exception
    when unique_violation then
      -- 다른 요청이 그 호실을 먼저 채 간 경우
      raise exception 'UNIT_TAKEN';
  end;

  if v_rec.id is null then
    raise exception 'NOT_FOUND';
  end if;

  return jsonb_build_object(
    'ok', true,
    'unit', to_jsonb(v_rec),
    'moved', (v_code is not null),
    'from_unit', v_old.unit_code,
    'role_changed', (v_rec.role is distinct from v_old.role)
  );
end;
$_admin_update_resident$;

revoke all on function public.admin_update_resident(text, uuid, text, text) from public;
grant execute on function public.admin_update_resident(text, uuid, text, text) to anon, authenticated;

-- PostgREST 스키마 캐시 갱신
notify pgrst, 'reload schema';
