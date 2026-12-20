-- ============================================================
-- 최후의 아파트 · 관리자 로그인 정리 단계
-- ------------------------------------------------------------
-- admin_auth.sql 적용 + 새 관리자 화면(db.js·admin.js) 배포 후,
-- 새 화면으로 로그인되는 것을 확인한 다음 실행한다.
--
-- 실행 후: admin_* 함수는 admin_login 이 준 세션 토큰으로만 통과한다.
-- 비밀번호를 직접 넣어 맞혀 보는 길이 닫히고, 비밀번호는 admin_login
-- (5회/15분 IP별, 20회/15분 전체 제한)에서만 확인된다.
-- 옛 화면을 열어 둔 브라우저는 한 번 "세션 만료"가 뜨고 다시 로그인하면 된다.
-- ============================================================

create or replace function public.is_admin(p_key text)
returns boolean
language sql stable security definer
set search_path = public, extensions
as $$
  select coalesce(p_key, '') <> ''
     and exists (select 1 from public.admin_sessions
                  where token_hash = digest(p_key, 'sha256') and expires_at > now());
$$;

revoke all on function public.is_admin(text) from public;
revoke all on function public.is_admin(text) from anon;
revoke all on function public.is_admin(text) from authenticated;
