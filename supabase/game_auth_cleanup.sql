-- ============================================================
-- 새 게임 화면(game_login + submit_game_score_v2)이 배포되고 잘 동작하는 걸 확인한 뒤에만 실행.
-- 입주번호만으로 점수를 쓰던 옛 함수를 지운다. 이후 옛 화면과 미니앱 api/score 의 옛 방식 저장은 실패한다.
-- ============================================================
drop function if exists public.submit_game_score(text, smallint, integer, smallint, smallint, smallint, integer);
