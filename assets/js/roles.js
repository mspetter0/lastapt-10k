/* ============================================================
   최후의 아파트 1만 · 자유 역할 분류기
   ------------------------------------------------------------
   입주자가 직접 적은 role 문자열을 키워드로 분류해 집계합니다.
   (DB 스키마는 건드리지 않고 프런트엔드에서만 계산)
   ============================================================ */
(function (global) {
  'use strict';

  // 순서가 곧 우선순위 — 위쪽 분류가 먼저 잡습니다.
  var CATEGORIES = [
    {
      key: 'command', name: '지휘·정치', hint: '대통령 · 회장 · 관리소장',
      words: ['대통령', '왕', '여왕', '황제', '시장', '도지사', '주지사', '회장', '사장', '총장', '의장', '국장', '부장', '팀장', '과장', '반장', '동장', '통장',
        '지휘', '감독', '관리소장', '경비', '경찰', '소방', '군인', '대위', '중위', '장군', '기장', '선장', '정치', '대변인', '비서', '총리', '국회의원', '시의원',
        '촌장', '교주', '교황', '족장', '왕자', '공주', '귀족', '집사', '비서실장', '운영자', '총괄']
    },
    {
      key: 'food', name: '음식·디저트', hint: '삼겹살집 · 제과 · 바리스타',
      words: ['요리', '요리사', '셰프', '주방', '식당', '국밥', '삼겹살', '고기', '불판', '빵', '제과', '제빵', '케이크', '디저트', '바리스타', '커피', '카페',
        '술', '주류', '바텐더', '소믈리에', '편의점', '분식', '김밥', '라면', '국수', '칼국수', '치킨', '피자', '버거', '햄버거', '급식', '조리', '식품',
        '반찬', '김치', '떡', '과자', '초콜릿', '초코', '아이스크림', '삼계탕', '찌개', '만두', '샌드위치', '샐러드', '와인', '맥주',
        '음식', '배달', '푸드', '농부', '텃밭', '간식', '과일', '음료', '주스', '도시락', '떡볶이', '빈츠', '제과점', '빵집', '분식집']
    },
    {
      key: 'tech', name: '기술·수리', hint: '엔지니어 · 전기 · 개발',
      words: ['수리', '기술', '엔지니어', '정비', '전기', '전자', '배관', '용접', '기계', '공장', '설비', '시설', '개발', '프로그래머', '코딩', '해커', '네트워크',
        '통신', '로봇', '인공지능', 'AI', '서버', '발전', '태양광', '엘리베이터', '보일러', '냉동', '에어컨', '드론', '정밀', '반도체', '과학', '연구', '박사',
        '발명', '장인', '목수', '건축', '토목', '철근', '도장', '공구']
    },
    {
      key: 'care', name: '생활·돌봄', hint: '육아 · 미용 · 반려동물',
      words: ['엄마', '아빠', '보육', '교사', '선생', '선생님', '유치원', '간병', '요양', '돌봄', '복지', '사회복지', '주부', '가사', '청소', '세탁', '미용',
        '이발', '네일', '반려', '강아지', '고양이', '햄스터', '토끼', '애완', '정원', '가드닝', '원예', '꽃', '육아', '아이', '아이돌봄', '수녀', '봉사',
        '이웃', '노인', '어르신', '가족', '부모', '손주', '식모']
    },
    {
      key: 'medical', name: '의료·건강', hint: '의사 · 간호 · 약사',
      words: ['의사', '간호', '간호사', '약사', '치료', '치과', '한의', '물리', '재활', '영양', '병원', '응급', '수의', '백신', '헌혈', '심리', '상담', '멘탈', '구급']
    },
    {
      key: 'art', name: '예술·창작', hint: '작가 · 유튜버 · 디자이너',
      words: ['작가', '소설', '시인', '화가', '그림', '미술', '음악', '작곡', '가수', '보컬', '연주', '피아노', '기타', '밴드', '배우', '연기', '영화', '감독',
        '유튜버', '크리에이터', '인플루언서', '스트리머', '방송', '디자이너', '디자인', '사진', '영상', '만화', '웹툰', '애니', '무용', '댄스', '춤', '공예',
        '도예', '조각', '서예', '성우', '작사', '래퍼', '힙합', '클래식', '오케스트라']
    },
    {
      key: 'sport', name: '운동·게임', hint: '선수 · 코치 · 프로게이머',
      words: ['선수', '코치', '감독대행', '프로게이머', '게이머', '게임', 'e스포츠', '운동', '헬스', '트레이너', '축구', '야구', '농구', '배구', '수영', '등산',
        '클라이밍', '복싱', '격투', '태권도', '유도', '양궁', '마라톤', '사이클', '스키', '서핑', '볼링', '탁구', '테니스', '골프']
    },
    {
      key: 'mystery', name: '미스터리·기타', hint: '0번 · ??? · 분류 밖',
      words: ['0번', '???', '미스터리', '비밀', '유령', '귀신', '좀비', '외계', '스파이', '탐정', '음모', '예언', '시간', '차원', '마법', '마법사',
        '드래곤', '히어로', '슈퍼', '괴물', '빌런', '악당', '저주', '성문', '관리소장실', '정체불명', '미지', '도둑', '사냥꾼', '추적자']
    }
  ];

  var FALLBACK = 'mystery';

  function normalize(role) {
    return String(role == null ? '' : role).toLowerCase().replace(/\s+/g, ' ').trim();
  }

  /**
   * 역할 문자열 → 분류 key
   * 키워드 길이를 점수로 더해 가장 많이 걸린 분류를 고릅니다.
   * ("옥상 삼겹살집 사장" → 음식 3점 vs 지휘 2점 → 음식)
   */
  function classify(role) {
    var s = normalize(role);
    if (!s) return FALLBACK;
    var bestKey = FALLBACK, bestScore = 0;
    for (var c = 0; c < CATEGORIES.length; c++) {
      var cat = CATEGORIES[c];
      var score = 0;
      for (var w = 0; w < cat.words.length; w++) {
        var key = String(cat.words[w]).toLowerCase();
        if (key && s.indexOf(key) !== -1) score += Math.max(1, Math.min(3, key.length));
      }
      if (score > bestScore) { bestScore = score; bestKey = cat.key; }
    }
    return bestScore > 0 ? bestKey : FALLBACK;
  }

  /**
   * 입주 목록 → 분류별 집계
   * @param {Array} list  DB.listUnits() 형태 ([{role, status, ...}])
   * @param {number} topN 분류별로 보여줄 역할 개수
   */
  function aggregate(list, topN) {
    var limit = topN || 8;
    var byCat = {};
    var seenRole = {};
    var total = 0;

    CATEGORIES.forEach(function (c) { byCat[c.key] = { key: c.key, name: c.name, hint: c.hint, count: 0, roles: {} }; });

    (list || []).forEach(function (u) {
      if (!u || !u.role) return;
      if (u.status === 'REVOKED') return;
      var role = normalize(u.role);
      if (!role) return;
      var key = classify(role);
      var bucket = byCat[key] || byCat[FALLBACK];
      bucket.count++;
      bucket.roles[role] = (bucket.roles[role] || 0) + 1;
      seenRole[role] = true;
      total++;
    });

    var cats = CATEGORIES.map(function (c) {
      var b = byCat[c.key];
      var roles = Object.keys(b.roles).map(function (r) { return { role: r, count: b.roles[r] }; })
        .sort(function (a, b2) { return b2.count - a.count || a.role.localeCompare(b2.role); });
      return {
        key: b.key, name: b.name, hint: b.hint,
        count: b.count,
        roleCount: roles.length,
        roles: roles.slice(0, limit),
        moreRoles: Math.max(0, roles.length - limit)
      };
    }).sort(function (a, b) { return b.count - a.count || a.name.localeCompare(b.name); });

    return {
      total: total,
      roleKinds: Object.keys(seenRole).length,
      categories: cats
    };
  }

  global.LastAptRoles = {
    CATEGORIES: CATEGORIES,
    classify: classify,
    aggregate: aggregate
  };
})(typeof window !== 'undefined' ? window : this);
