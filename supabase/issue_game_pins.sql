-- ============================================================
-- 새 게임 PIN 일괄 발급 (6자리, 무작위)
-- Supabase Dashboard > SQL Editor 에서 직접 실행하세요.
-- 결과 표(입주번호, PIN)는 이때 한 번만 보입니다. 비공개로 보관하고, 저장소·채팅에 붙이지 마세요.
-- 다시 실행하면 모든 세대 PIN 이 새로 바뀌고 기존 로그인은 끊깁니다.
-- 한 세대만 바꾸려면 맨 아래 where 줄의 주석을 풀고 입주번호를 넣으세요.
-- ============================================================
with p as (
  select u.resident_no as code,
         lpad(((('x' || encode(extensions.gen_random_bytes(4), 'hex'))::bit(32)::bigint) % 1000000)::text, 6, '0') as pin
    from public.units u
   where u.status = 'CONFIRMED' and u.resident_no is not null
   -- and u.resident_no = '10K-0001'
),
saved as (
  insert into public.game_pins (resident_code, pin_hash)
  select code, extensions.crypt(pin, extensions.gen_salt('bf')) from p
  on conflict (resident_code) do update
     set pin_hash = excluded.pin_hash, failed = 0, locked_until = null
  returning resident_code
),
logout as (
  delete from public.game_sessions s using saved where s.resident_code = saved.resident_code
)
select p.code as "입주번호", p.pin as "새 PIN" from p order by p.code;
