/* ============================================================
   최후의 아파트 1만 · 설정 파일
   ------------------------------------------------------------
   backend 하나만 바꾸면 저장소가 교체됩니다.
     'mock'     : 브라우저 localStorage. 서버 없이 100% 동작 (데모/미리보기)
     'local'    : server/local_server.py 의 /api (같은 오리진 또는 baseUrl)
     'supabase' : Supabase REST + RLS (무료 플랜 권장)
     'gas'      : Google Apps Script 웹앱 + Google Sheets
   ?backend=local 처럼 주소 뒤에 붙이면 이 파일보다 우선합니다. (테스트용)
   ============================================================ */
window.LASTAPT_CONFIG = {
  backend: 'supabase',

  local: {
    // 서버와 같은 도메인에서 열면 '' (예: http://localhost:8081/)
    // GitHub Pages에서 따로 띄운 서버를 쓸 때는 'https://내서버주소'
    baseUrl: ''
  },

  supabase: {
    url: 'https://bdcqbzhqoigeolybwbbe.supabase.co',
    anonKey: 'sb_publishable_CAyvMVJN0etcCr2m_rZrFg_MIpsELQ3'  // Supabase Settings > API > publishable key
  },

  gas: {
    // 예: 'https://script.google.com/macros/s/AKfycb.../exec'
    url: ''
  },

  mock: {
    // 데모용 관리자 비밀번호. 실제 배포에서는 절대 쓰지 말고
    // Supabase/GAS/로컬 서버 쪽 비밀키를 사용하세요.
    adminKey: 'lastapt1010'
  }
};
