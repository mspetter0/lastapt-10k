#!/usr/bin/env python3
"""
최후의 아파트 1만 · E2E 전수 검증 (Playwright / Chromium)

  python3 tests/e2e.py                 # mock + local 두 백엔드 모두
  python3 tests/e2e.py --backend mock  # 하나만

검증 항목
  1) 임시 신청 → 임시 입주권 카드 PNG 생성/다운로드
  2) 중복 호수·중복 아이디 차단 (중복 아이디는 기존 동·호수·상태를 안내)
  3) 관리자 로그인(오답/정답) → 대기 목록 → 아이디 복사/인스타 링크
  4) 클릭 1번 승인 → 입주번호 발급 → 정식 카드 조회/다운로드
  5) CSV 내보내기
  6) 회수(REVOKED) → 빈 호수 복원 → 조회 불가
  7) 모바일 390×844 / PC 1440×900 레이아웃 겹침 0, 가로 넘침 0
  8) 내 호수 찾기 부분 검색(자동완성) — 이름·역할 일부, 탭/키보드 선택, 정확 일치 없을 때 안내
  9) 역할·가져올 것 둘 다 미입력 → 안내 창 표시 · 신청 차단
"""
import argparse
import os
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
from contextlib import contextmanager
from pathlib import Path

# Playwright가 쓰는 Chromium이 필요한 공유 라이브러리를 찾도록 (워크스페이스 환경)
_LIBS = '/workspace/.chromedeps/root/usr/lib/x86_64-linux-gnu'
if os.path.isdir(_LIBS):
    os.environ['LD_LIBRARY_PATH'] = _LIBS + (':' + os.environ.get('LD_LIBRARY_PATH', '') if os.environ.get('LD_LIBRARY_PATH') else '')

from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SHOTS = Path(__file__).resolve().parent / 'shots'
SHOTS.mkdir(parents=True, exist_ok=True)
ADMIN_PW = 'lastapt1010'
HANDLE = '@e2e_tester'
HANDLE2 = '@e2e_second'

RESULTS = []


def check(name, cond, detail=''):
    ok = bool(cond)
    RESULTS.append((name, ok, detail))
    print(('  PASS  ' if ok else '  FAIL  ') + name + (('  · ' + str(detail)) if detail else ''))
    return ok


@contextmanager
def local_server(port, data_path, extra_env=None):
    env = os.environ.copy()
    env['LASTAPT_DATA'] = str(data_path)
    env['PORT'] = str(port)
    if extra_env:
        env.update(extra_env)
    proc = subprocess.Popen(
        [sys.executable, str(ROOT / 'server' / 'local_server.py'), '--port', str(port)],
        env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    url = 'http://127.0.0.1:%d/api/health' % port
    for _ in range(60):
        try:
            with urllib.request.urlopen(url, timeout=0.5) as r:
                if r.status == 200:
                    break
        except Exception:
            time.sleep(0.15)
    try:
        yield 'http://127.0.0.1:%d' % port
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except Exception:
            proc.kill()


def shot(page, name):
    path = SHOTS / (name + '.png')
    page.screenshot(path=str(path), full_page=True)
    return str(path)


def png_size(path):
    data = Path(path).read_bytes()
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        return None
    w, h = struct.unpack('>II', data[16:24])
    return {'w': w, 'h': h, 'bytes': len(data)}


def index_url(base, backend):
    # 배포 기본값이 supabase 로 바뀌어도 테스트가 백엔드를 직접 지정하도록 항상 붙인다.
    return base + '/index.html?backend=' + backend


def open_index(page, base, backend):
    page.goto(index_url(base, backend), wait_until='domcontentloaded')
    page.wait_for_selector('#floors-wrap .unit', timeout=20000)
    page.wait_for_function("document.body.dataset.ready === '1'", timeout=20000)


def open_admin(page, base, backend):
    page.goto(base + '/admin.html?backend=' + backend, wait_until='domcontentloaded')
    page.wait_for_function("document.body.dataset.ready === '1'", timeout=20000)


def wait_text(page, selector, text, timeout=15000):
    page.wait_for_function(
        "([sel, txt]) => { const el = document.querySelector(sel); return el && el.textContent.trim() === txt; }",
        arg=[selector, text], timeout=timeout,
    )


def cell(page, unit_no):
    """100F 의 unit_no 호 셀 (기본 로열층 뷰 첫 줄)"""
    return page.locator('.floor-row').first.locator('.unit').nth(unit_no - 1)


def apply_unit(page, unit_no, handle, role):
    cell(page, unit_no).click()
    page.wait_for_selector('#apply-modal.open')
    page.fill('#inp-handle', handle)
    page.fill('#inp-role', role)
    page.click('#btn-apply')


def login(page, password):
    page.fill('#admin-pw', password)
    page.click('#btn-login')


def layout_report(page, selectors):
    return page.evaluate(
        """(sels) => sels.map(s => {
            const el = document.querySelector(s);
            if (!el) return { s, missing: true };
            const r = el.getBoundingClientRect();
            return { s, x: r.x, y: r.y, w: r.width, h: r.height,
                     sw: el.scrollWidth, cw: el.clientWidth };
        })""", selectors)


def check_layout(page, selectors, label, expect_side_by_side=None):
    data = layout_report(page, selectors)
    missing = [d['s'] for d in data if d.get('missing')]
    check(label + ' · 주요 섹션 모두 존재', not missing, missing)

    overflow = [d['s'] for d in data if not d.get('missing') and d['sw'] > d['cw'] + 1]
    check(label + ' · 섹션 가로 넘침 없음', not overflow, overflow)

    doc = page.evaluate("() => ({sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth})")
    check(label + ' · 문서 가로 스크롤 없음', doc['sw'] <= doc['cw'] + 1, doc)

    overlaps = []
    items = [d for d in data if not d.get('missing')]
    for i in range(len(items)):
        for j in range(i + 1, len(items)):
            a, b = items[i], items[j]
            ix = min(a['x'] + a['w'], b['x'] + b['w']) - max(a['x'], b['x'])
            iy = min(a['y'] + a['h'], b['y'] + b['h']) - max(a['y'], b['y'])
            if ix > 1 and iy > 1:
                overlaps.append((a['s'], b['s'], round(ix, 1), round(iy, 1)))
    check(label + ' · 섹션 겹침 0', not overlaps, overlaps)

    if expect_side_by_side:
        a = next(d for d in items if d['s'] == expect_side_by_side[0])
        b = next(d for d in items if d['s'] == expect_side_by_side[1])
        check(label + ' · 배치도/명단 나란히 배치', a['x'] + a['w'] <= b['x'] + 1 or b['x'] + b['w'] <= a['x'] + 1,
              (a['x'], a['w'], b['x'], b['w']))
    return doc


# ------------------------------------------------------------
# 메인 시나리오
# ------------------------------------------------------------
def run_flow(pw, base, backend):
    print('\n=== [%s] 모바일 390×844 시나리오 ===' % backend)
    browser = pw.chromium.launch(args=['--no-sandbox'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844}, permissions=['clipboard-read', 'clipboard-write'])
    ctx.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
    page = ctx.new_page()
    page.on('dialog', lambda d: d.accept())

    # ---- 1. 공개 사이트 ----
    open_index(page, base, backend)
    check('[%s] 총 세대 10,000 표기' % backend, '10,000' in page.inner_text('.stats-top'), page.inner_text('.stats-top').replace('\n', ' '))
    check('[%s] 채널명 표기' % backend, '최후의 아파트 1만' in page.inner_text('.brand'))
    check('[%s] 초기 정식 0세대' % backend, page.inner_text('#confirmed-count').strip() == '0')
    rows = page.locator('.floor-row').count()
    check('[%s] 로열층 11개 층 렌더' % backend, rows == 11, rows)
    cells = page.locator('.floor-row').first.locator('.unit').count()
    check('[%s] 한 층 10호 렌더' % backend, cells == 10, cells)

    # 첫 화면(스크롤 없이)에서 배치도 호수를 누를 수 있어야 한다
    first = page.evaluate("""() => {
        const hero = document.querySelector('.hero').getBoundingClientRect();
        const card = document.querySelector('#seatgrid').getBoundingClientRect();
        const cell = document.querySelector('.floor-row .unit').getBoundingClientRect();
        return {heroH: hero.height, cardTop: card.top, cellTop: cell.top,
                cellBottom: cell.bottom, vh: window.innerHeight};
    }""")
    check('[%s] 히어로가 짧다 (첫 화면 확보)' % backend, first['heroH'] < 340, first['heroH'])
    check('[%s] 첫 화면에 배치도 호수 노출' % backend, first['cellTop'] < first['vh'] * 0.92,
          'cellTop=%d vh=%d' % (first['cellTop'], first['vh']))
    order = page.evaluate("""() => ['.hero', '.mystery-bar', '#seatgrid', '.apm-card', '#milestones',
        '#grades', '#feed', '#role-section'].map(s => {
            const el = document.querySelector(s);
            return el ? Math.round(el.getBoundingClientRect().top + window.scrollY) : -1;
        })""")
    check('[%s] 섹션 순서 (히어로→배치도→지도→마일스톤→등급→명단→역할)' % backend,
          order == sorted(order) and -1 not in order, order)

    # 구간 전환 (4단계) / 101F 미스터리
    zone_labels = page.eval_on_selector_all('.zone-btn', 'els => els.map(e => e.textContent.trim())')
    check('[%s] 층 구간 탭 4단계' % backend,
          len(zone_labels) == 4 and '고층 65~89F' in zone_labels and '중층 35~64F' in zone_labels
          and '저층 1~34F' in zone_labels, zone_labels)
    page.click('.zone-btn[data-zone="high"]')
    check('[%s] 고층 25개 층 렌더' % backend, page.locator('.floor-row').count() == 25,
          page.locator('.floor-row').count())
    page.click('.zone-btn[data-zone="mid"]')
    check('[%s] 중층 30개 층 렌더' % backend, page.locator('.floor-row').count() == 30,
          page.locator('.floor-row').count())
    cell(page, 1).click()
    page.wait_for_selector('#apply-modal.open')
    check('[%s] 신청 모달 등급 4단계 (중층 35~64F)' % backend,
          page.inner_text('#apply-grade').strip() == 'MIDDLE · 중층 (35~64F)',
          page.inner_text('#apply-grade'))
    check('[%s] 신청 모달 부제에 중층 표기' % backend, page.inner_text('#apply-sub').strip().startswith('중층'),
          page.inner_text('#apply-sub'))
    page.click('#apply-modal .icon-btn')
    page.click('.zone-btn[data-zone="low"]')
    check('[%s] 저층 34개 층 렌더' % backend, page.locator('.floor-row').count() == 34,
          page.locator('.floor-row').count())
    page.click('.zone-btn[data-zone="royal"]')
    tiers = page.evaluate("() => [1, 34, 35, 64, 65, 89, 90, 100].map(f => DB.tierOf(f))")
    check('[%s] 등급 경계 4단계 (1/34/35/64/65/89/90/100F)' % backend,
          tiers == ['LOW', 'LOW', 'MIDDLE', 'MIDDLE', 'HIGH', 'HIGH', 'ROYAL', 'ROYAL'], tiers)
    notice = page.inner_text('.notice-card')
    check('[%s] 입주 안내 4단계 문구' % backend,
          '로열 90~100F / 고층 65~89F / 중층 35~64F / 저층 1~34F' in notice, notice[:120])
    page.click('#mystery-btn')
    page.wait_for_selector('#apply-modal.open')
    check('[%s] 101F 0호 미스터리 칸' % backend, '101층' in page.inner_text('#apply-title'), page.inner_text('#apply-title'))
    page.click('#apply-modal .icon-btn')

    # ---- 1b. 역할·가져올 것 둘 다 미입력 → 안내 창 ----
    cell(page, 5).click()
    page.wait_for_selector('#apply-modal.open')
    page.fill('#inp-handle', '@e2e_blank')
    page.fill('#inp-role', '')
    page.click('#btn-apply')
    page.wait_for_selector('#role-required-modal.open', timeout=5000)
    alert_text = page.inner_text('#role-required-modal')
    check('[%s] 역할·가져올 것 미입력 안내 창' % backend,
          '역할' in alert_text and '가져올' in alert_text, alert_text.replace('\n', ' | '))
    check('[%s] 안내 창이 신청 모달 위(z-index)에 뜨고 배경 덮음' % backend, page.evaluate("""() => {
        const a = document.getElementById('role-required-modal');
        const p = document.getElementById('apply-modal');
        return a.classList.contains('open') && parseInt(getComputedStyle(a).zIndex, 10) > parseInt(getComputedStyle(p).zIndex, 10);
    }"""))
    check('[%s] 빈 값 제출 차단 (카드 없음 · 신청 0건)' % backend,
          not page.is_visible('#card-modal') and page.is_visible('#apply-modal')
          and page.inner_text('#pending-count').strip() == '0' and page.inner_text('#confirmed-count').strip() == '0',
          page.inner_text('#pending-count') + ' / ' + page.inner_text('#confirmed-count'))
    check('[%s] 역할 칸 빨간 테두리 표시' % backend,
          'invalid' in page.evaluate("() => document.querySelector('#inp-role').closest('.field').className"))
    abox = page.evaluate("""() => {
        const r = document.querySelector('#role-required-modal .alert-modal').getBoundingClientRect();
        return {top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
                vw: window.innerWidth, vh: window.innerHeight};
    }""")
    check('[%s] 모바일 안내 창이 화면 안에 표시' % backend,
          abox['top'] >= 0 and abox['bottom'] <= abox['vh'] and abox['left'] >= 0 and abox['right'] <= abox['vw'], abox)
    shot(page, 'role-required-%s' % backend)

    page.click('#role-required-ok')
    page.wait_for_selector('#role-required-modal.open', state='hidden')
    check('[%s] 확인 후 신청 모달 유지 + 역할 칸으로 이동' % backend,
          page.is_visible('#apply-modal')
          and page.evaluate("() => document.activeElement && document.activeElement.id") == 'inp-role',
          page.evaluate("() => document.activeElement && document.activeElement.id"))

    # 구분자만 적은 경우('/' '·' 등)도 '둘 다 미입력'으로 본다
    page.fill('#inp-role', ' / ')
    page.click('#btn-apply')
    page.wait_for_selector('#role-required-modal.open', timeout=5000)
    check('[%s] 구분자만 입력해도 안내 창' % backend, page.is_visible('#role-required-modal'))
    page.click('#role-required-ok')
    page.wait_for_selector('#role-required-modal.open', state='hidden')
    # 키보드 입력이 들어오면 빨간 표시 해제
    page.fill('#inp-role', '경찰 / 권총')
    check('[%s] 입력을 시작하면 역할 칸 경고 해제' % backend,
          'invalid' not in page.evaluate("() => document.querySelector('#inp-role').closest('.field').className"))
    page.click('#apply-modal .icon-btn')
    page.wait_for_selector('#apply-modal.open', state='hidden')
    check('[%s] 미입력 테스트 후에도 신청 0건' % backend,
          page.inner_text('#pending-count').strip() == '0' and page.inner_text('#confirmed-count').strip() == '0')

    # ---- 2. 임시 신청 ----
    apply_unit(page, 1, HANDLE, '옥상 삼계탕집 사장')
    page.wait_for_selector('#card-modal.open', timeout=15000)
    check('[%s] 임시 입주권 카드 모달' % backend, page.inner_text('#card-title').strip() == '임시 입주권',
          page.inner_text('#card-title'))
    check('[%s] 카드에 세대 표기' % backend, 'A동 100층 1호' in page.inner_text('#card-sub'), page.inner_text('#card-sub'))
    canvas_len = page.evaluate("() => document.getElementById('card-canvas').toDataURL('image/png').length")
    check('[%s] 카드 캔버스 렌더(픽셀 존재)' % backend, canvas_len > 50000, canvas_len)
    shot(page, 'card-pending-%s' % backend)

    with page.expect_download(timeout=20000) as dl:
        page.click('#btn-download')
    dl = dl.value
    p1 = SHOTS / ('card-pending-%s.png' % backend)
    dl.save_as(str(p1))
    size = png_size(p1)
    check('[%s] 임시 카드 PNG 다운로드' % backend, size is not None and size['w'] == 1080 and size['h'] == 1440, size)
    check('[%s] 임시 카드 파일 크기 적정' % backend, size and size['bytes'] > 20000, size and size['bytes'])

    page.click('#card-modal .icon-btn')
    page.wait_for_selector('#card-modal.open', state='hidden')
    check('[%s] 임시 대기 카운트 1' % backend, page.inner_text('#pending-count').strip() == '1', page.inner_text('#pending-count'))
    check('[%s] 신청 호수 pending 표시' % backend, 'pending' in (cell(page, 1).get_attribute('class') or ''),
          cell(page, 1).get_attribute('class'))

    # ---- 3. 중복 차단 (+ 이미 신청한 동·호수 안내) ----
    apply_unit(page, 2, HANDLE.upper(), '두 번째 역할')
    page.wait_for_selector('#apply-error:not([hidden])', timeout=15000)
    dup_text = page.inner_text('#apply-error')
    check('[%s] 중복 아이디 차단' % backend, '이미 신청한 세대가 있어요' in dup_text, dup_text)
    check('[%s] 중복 시 기존 동·층·호수 안내' % backend, 'A동 100층 1호' in dup_text, dup_text)
    check('[%s] 중복 시 기존 상태(임시 대기) 안내' % backend, '임시 입주권 대기' in dup_text, dup_text)
    page.click('#apply-modal .icon-btn')

    # '@' 생략 + 대소문자 혼용 변형도 같은 기존 호수로 안내
    apply_unit(page, 3, 'E2E_Tester', '세 번째 역할')
    page.wait_for_selector('#apply-error:not([hidden])', timeout=15000)
    dup_text2 = page.inner_text('#apply-error')
    check('[%s] @ 생략·대소문자 변형도 기존 호수 안내' % backend, 'A동 100층 1호' in dup_text2, dup_text2)
    check('[%s] 중복 안내에 「내 입주권 보기」 버튼' % backend, page.is_visible('#btn-show-mine'),
          page.locator('#btn-show-mine').count())
    shot(page, 'dup-handle-hint-%s' % backend)
    page.click('#btn-show-mine')
    page.wait_for_selector('#card-modal.open', timeout=15000)
    check('[%s] 「내 입주권 보기」로 기존 카드 열기' % backend,
          page.inner_text('#card-title').strip() == '임시 입주권' and 'A동 100층 1호' in page.inner_text('#card-sub'),
          page.inner_text('#card-title') + ' / ' + page.inner_text('#card-sub'))
    page.click('#card-modal .icon-btn')
    page.wait_for_selector('#card-modal.open', state='hidden')
    check('[%s] 중복 시도 후에도 대기 1세대' % backend, page.inner_text('#pending-count').strip() == '1',
          page.inner_text('#pending-count'))

    unit_dup = page.evaluate("""async () => {
        try { await DB.apply({dong:'A', floor:100, unit:1, handle:'@other_user', role:'중복 호수 테스트'}); return 'OK'; }
        catch (e) { return DB.errorCode(e); }
    }""")
    check('[%s] 중복 호수 차단' % backend, unit_dup == 'UNIT_TAKEN', unit_dup)

    bad_handle = page.evaluate("""async () => {
        try { await DB.apply({dong:'A', floor:99, unit:5, handle:'@@', role:'잘못된 아이디'}); return 'OK'; }
        catch (e) { return DB.errorCode(e); }
    }""")
    check('[%s] 잘못된 아이디 차단' % backend, bad_handle == 'INVALID_HANDLE', bad_handle)

    await_layout_index(page, base, backend, '모바일 390', 'A')

    # ---- 4. 관리자 ----
    open_admin(page, base, backend)
    page.wait_for_selector('#login-view:not([hidden])')
    login(page, 'wrong-password')
    page.wait_for_selector('#login-error:not([hidden])', timeout=15000)
    check('[%s] 관리자 오답 거부' % backend, '맞지 않습니다' in page.inner_text('#login-error'), page.inner_text('#login-error'))

    login(page, ADMIN_PW)
    page.wait_for_selector('#dash-view:not([hidden])', timeout=15000)
    wait_text(page, '#st-pending', '1')
    check('[%s] 관리자 대시보드 진입' % backend, page.is_visible('#dash-view'))
    check('[%s] 대기 1건 표시' % backend, page.locator('#admin-list .admin-row').count() == 1,
          page.locator('#admin-list .admin-row').count())
    row_text = page.inner_text('#admin-list .admin-row')
    check('[%s] 대기 행에 아이디/호수' % backend, HANDLE in row_text and 'A동 100층 1호' in row_text, row_text.replace('\n', ' | '))
    grade_chip = page.evaluate("() => { const el = document.querySelector('#admin-list .grade-chip'); return el ? el.textContent.trim() : ''; }")
    check('[%s] 관리자 등급 칩 4단계 (로열)' % backend, grade_chip == '로열', grade_chip)
    href = page.locator('#admin-list .c-handle a').first.get_attribute('href')
    check('[%s] 인스타 바로 열기 링크' % backend, href == 'https://instagram.com/e2e_tester', href)

    page.locator('#admin-list .h-btn').first.click()
    time.sleep(0.4)
    try:
        clip = page.evaluate('() => navigator.clipboard.readText()')
    except Exception as e:
        clip = 'clipboard-error: %s' % e
    check('[%s] 아이디 복사' % backend, clip == HANDLE, clip)

    shot(page, 'admin-pending-%s' % backend)

    # ---- 5. 승인 → 정식 ----
    page.locator('#admin-list .btn-mini.approve').first.click()
    time.sleep(0.2)
    wait_text(page, '#st-confirmed', '1')
    wait_text(page, '#st-pending', '0')
    check('[%s] 클릭 1번 승인' % backend, page.inner_text('#st-confirmed').strip() == '1')
    page.click('[data-tab="CONFIRMED"]')
    page.wait_for_selector('#admin-list .admin-row')
    confirmed_text = page.inner_text('#admin-list .admin-row')
    check('[%s] 입주번호 자동 발급' % backend, '10K-0001' in confirmed_text, confirmed_text.replace('\n', ' | '))

    # CSV
    with page.expect_download(timeout=20000) as csv_dl:
        page.click('#btn-csv')
    csv_path = SHOTS / ('admin-%s.csv' % backend)
    csv_dl.value.save_as(str(csv_path))
    csv_text = csv_path.read_text(encoding='utf-8-sig')
    check('[%s] CSV 내보내기' % backend, '인스타그램' in csv_text and HANDLE in csv_text, csv_text.splitlines()[0] if csv_text else '')
    check('[%s] CSV 등급 4단계 표기 (로열)' % backend, '로열' in csv_text, csv_text.splitlines()[1] if len(csv_text.splitlines()) > 1 else '')

    # ---- 6. 공개 사이트 반영 + 조회 ----
    open_index(page, base, backend)
    wait_text(page, '#confirmed-count', '1')
    check('[%s] 공개 사이트 정식 1세대 반영' % backend, page.inner_text('#confirmed-count').strip() == '1')
    check('[%s] 명단에 입주자 표시' % backend, HANDLE in page.inner_text('#feed-list'), page.inner_text('#feed-list')[:120].replace('\n', ' | '))
    check('[%s] 호수 정식 점등' % backend, 'royal-occ' in (cell(page, 1).get_attribute('class') or ''),
          cell(page, 1).get_attribute('class'))

    page.fill('#search-input', '@e2e_tester')
    page.wait_for_timeout(350)
    check('[%s] 아이디 검색 결과 1세대' % backend, '1세대' in page.inner_text('#feed-cnt'), page.inner_text('#feed-cnt'))
    check('[%s] 검색 시 비해당 호수 흐림' % backend, page.locator('.unit.dim').count() > 0,
          page.locator('.unit.dim').count())
    page.fill('#search-input', 'zzzz-not-found')
    page.wait_for_timeout(350)
    check('[%s] 검색 결과 없음 안내' % backend, '없습니다' in page.inner_text('#feed-list'), page.inner_text('#feed-list')[:60])
    page.fill('#search-input', '')
    page.wait_for_timeout(350)

    page.click('#btn-lookup-open')
    page.wait_for_selector('#lookup-modal.open')
    page.fill('#lookup-handle', HANDLE.upper())
    page.click('#lookup-form button[type="submit"]')
    page.wait_for_selector('#card-modal.open', timeout=15000)
    check('[%s] 아이디 대소문자 무관 조회' % backend, page.inner_text('#card-title').strip() == '정식 입주권',
          page.inner_text('#card-title'))
    check('[%s] 정식 카드에 입주번호' % backend, '10K-0001' in page.inner_text('#card-note'), page.inner_text('#card-note'))

    with page.expect_download(timeout=20000) as dl2:
        page.click('#btn-download')
    p2 = SHOTS / ('card-confirmed-%s.png' % backend)
    dl2.value.save_as(str(p2))
    s2 = png_size(p2)
    check('[%s] 정식 카드 PNG 재발급' % backend, s2 is not None and s2['w'] == 1080, s2)
    shot(page, 'card-confirmed-%s' % backend)
    page.click('#card-modal .icon-btn')

    # ---- 6-1. 히어로 '내 호수 찾기' ----
    page.fill('#hero-handle', HANDLE)
    page.click('#hero-lookup-btn')
    page.wait_for_selector('#hero-msg:not([hidden])', timeout=10000)
    check('[%s] 히어로 내 호수 찾기' % backend, 'A동 100층 1호' in page.inner_text('#hero-msg'),
          page.inner_text('#hero-msg'))
    check('[%s] 내 호수로 배치도 이동' % backend, 'A동' in page.inner_text('#tower-title'), page.inner_text('#tower-title'))
    page.fill('#hero-handle', '@no_such_handle_zz')
    page.click('#hero-lookup-btn')
    page.wait_for_function("() => { const m = document.getElementById('hero-msg'); return m && !m.hidden && m.textContent.indexOf('없') !== -1; }", timeout=10000)
    check('[%s] 히어로 없는 아이디 안내' % backend, '없' in page.inner_text('#hero-msg'), page.inner_text('#hero-msg'))
    page.fill('#search-input', '')
    page.wait_for_timeout(200)

    # ---- 7. 업그레이드 UI (3D 지도 · 마일스톤 · 등급 · 역할 · 안내 봇) ----
    run_upgrade_ui(page, backend)

    # ---- 8. 회수 ----
    open_admin(page, base, backend)
    page.wait_for_selector('#dash-view:not([hidden])')
    page.click('[data-tab="CONFIRMED"]')
    page.wait_for_selector('#admin-list .admin-row')
    page.select_option('#revoke-mode', 'revoke')
    page.locator('#admin-list .btn-mini.danger').first.click()
    time.sleep(0.3)
    wait_text(page, '#st-confirmed', '0')
    wait_text(page, '#st-revoked', '1')
    check('[%s] 회수(REVOKED) 처리' % backend, page.inner_text('#st-revoked').strip() == '1')

    open_index(page, base, backend)
    wait_text(page, '#confirmed-count', '0')
    cls = cell(page, 1).get_attribute('class') or ''
    check('[%s] 회수 후 빈 호수 표시' % backend, 'royal-empty' in cls and 'occupied' not in cls, cls)
    page.click('#btn-lookup-open')
    page.wait_for_selector('#lookup-modal.open')
    page.fill('#lookup-handle', HANDLE)
    page.click('#lookup-form button[type="submit"]')
    page.wait_for_selector('#card-modal.open', timeout=15000)
    check('[%s] 회수 카드 표시' % backend, page.inner_text('#card-title').strip() == '회수된 입주권', page.inner_text('#card-title'))
    page.click('#card-modal .icon-btn')

    # ---- 8. 재신청 → 빈 호수로 복원(clear) ----
    apply_unit(page, 1, HANDLE2, '재입주 테스트')
    page.wait_for_selector('#card-modal.open', timeout=15000)
    page.click('#card-modal .icon-btn')

    open_admin(page, base, backend)
    page.wait_for_selector('#dash-view:not([hidden])')
    wait_text(page, '#st-pending', '1')
    page.click('[data-tab="ALL"]')
    page.fill('#admin-search', 'e2e_second')
    time.sleep(0.4)
    check('[%s] 재신청 검색' % backend, page.locator('#admin-list .admin-row').count() == 1,
          page.locator('#admin-list .admin-row').count())
    page.locator('#admin-list .admin-row input[type="checkbox"]').first.check()
    page.select_option('#revoke-mode', 'clear')
    page.click('#btn-bulk-revoke')
    time.sleep(0.4)
    wait_text(page, '#st-pending', '0')
    check('[%s] 빈 호수로 복원(clear)' % backend, page.inner_text('#st-pending').strip() == '0')

    open_index(page, base, backend)
    wait_text(page, '#pending-count', '0')
    cls = cell(page, 1).get_attribute('class') or ''
    check('[%s] 복원 후 호수 비어 있음' % backend, 'royal-empty' in cls and 'pending' not in cls and 'occupied' not in cls, cls)
    page.click('#btn-lookup-open')
    page.wait_for_selector('#lookup-modal.open')
    page.fill('#lookup-handle', HANDLE2)
    page.click('#lookup-form button[type="submit"]')
    page.wait_for_selector('#lookup-error:not([hidden])', timeout=15000)
    check('[%s] 삭제된 신청 조회 불가' % backend, '없습니다' in page.inner_text('#lookup-error'), page.inner_text('#lookup-error'))
    page.click('#lookup-modal .icon-btn')

    shot(page, 'mobile-index-%s' % backend)
    ctx.close()
    browser.close()


def run_upgrade_ui(page, backend):
    """새 UI — 3D 단지 지도 / 마일스톤 / 등급 카드 / 역할 집계 / 안내 봇"""
    print('\n--- [%s] 업그레이드 UI ---' % backend)
    tag = '[%s] ' % backend

    # 1) 3D 지도 캔버스 렌더
    page.wait_for_selector('#apt-canvas')
    canvas_len = page.evaluate("() => document.getElementById('apt-canvas').toDataURL('image/png').length")
    check(tag + '3D 지도 캔버스 렌더', canvas_len > 20000, canvas_len)
    view = page.evaluate('() => APTMap.getView()')
    check(tag + '3D 지도에 A~J 10개 동', len(view.get('dongs') or []) == 10, view.get('dongs'))

    # 2) 전체 보기 / 101F 관리소장실
    page.click('#apm-101')
    page.wait_for_function('() => APTMap.getView().mystery === true', timeout=5000)
    check(tag + '101F 관리소장실 빨간 점 강조', page.evaluate('() => APTMap.getView().mystery') is True)
    check(tag + '관리소장실 버튼 눌림 표시', page.get_attribute('#apm-101', 'aria-pressed') == 'true',
          page.get_attribute('#apm-101', 'aria-pressed'))
    page.click('#apm-all')
    page.wait_for_function('() => APTMap.getView().mystery === false', timeout=5000)
    check(tag + '전체 보기로 초기화', page.evaluate('() => APTMap.getView().mystery') is False)

    # 3) 드래그 회전
    yaw0 = page.evaluate('() => APTMap.getView().yaw')
    box = page.locator('#apt-canvas').bounding_box()
    page.mouse.move(box['x'] + box['width'] * 0.5, box['y'] + box['height'] * 0.5)
    page.mouse.down()
    for k in range(1, 9):
        page.mouse.move(box['x'] + box['width'] * 0.5 + k * 16, box['y'] + box['height'] * 0.5)
    page.mouse.up()
    time.sleep(0.4)
    yaw1 = page.evaluate('() => APTMap.getView().yaw')
    check(tag + '드래그로 3D 회전', abs(yaw1 - yaw0) > 0.3, '%.2f → %.2f' % (yaw0, yaw1))

    # 4) 호수 검색 → 하이라이트 + 이동
    page.fill('#apm-search', 'F100-4')
    page.click('#apm-search-btn')
    page.wait_for_function("() => APTMap.getView().focus === 'F-100-4'", timeout=5000)
    check(tag + '지도 호수 검색 F100-4', page.evaluate('() => APTMap.getView().focus') == 'F-100-4',
          page.evaluate('() => APTMap.getView().focus'))
    check(tag + '검색한 동 배치도로 이동', 'F동' in page.inner_text('#tower-title'), page.inner_text('#tower-title'))
    check(tag + '검색 결과 안내 문구', 'F동 100층 4호' in page.inner_text('#apm-msg'), page.inner_text('#apm-msg'))

    page.fill('#apm-search', 'zz-999')
    page.click('#apm-search-btn')
    page.wait_for_timeout(200)
    check(tag + '잘못된 호수 입력 안내', '형식' in page.inner_text('#apm-msg'), page.inner_text('#apm-msg'))

    # 5) 등급 카드 → 해당 층 구역 강조
    page.click('.grade-card[data-tier="high"]')
    page.wait_for_function("() => document.querySelectorAll('.floor-row').length === 100", timeout=8000)
    rows = page.locator('.floor-row').count()
    dim = page.locator('.floor-row.tier-dim').count()
    check(tag + '등급 카드 클릭 시 전체 층 보기', rows == 100, rows)
    check(tag + 'HIGH 65~89F 25개 층 강조', rows - dim == 25, 'on=%d dim=%d' % (rows - dim, dim))
    check(tag + '등급 칩 표시', 'HIGH' in page.inner_text('#tier-chip-text'), page.inner_text('#tier-chip-text'))
    check(tag + '등급 카드 선택 상태', page.get_attribute('.grade-card[data-tier="high"]', 'aria-pressed') == 'true')
    page.click('#tier-chip-clear')
    page.wait_for_function("() => document.querySelectorAll('.floor-row').length === 11", timeout=8000)
    check(tag + '등급 보기 해제 시 로열층 복귀', page.locator('.floor-row').count() == 11,
          page.locator('.floor-row').count())

    # 6) 마일스톤
    cards = page.locator('.ms-card').count()
    check(tag + '마일스톤 3단계 카드', cards == 3, cards)
    goals = page.eval_on_selector_all('.ms-card', 'els => els.map(e => e.dataset.goal)')
    check(tag + '1,000 / 5,000 / 10,000 목표', goals == ['1000', '5000', '10000'], goals)
    check(tag + '미달성 마일스톤 잠금 표시', page.locator('.ms-card.locked').count() == 3,
          page.locator('.ms-card.locked').count())
    check(tag + '마일스톤 게이지 수치', '1 / 1,000' in page.inner_text('.ms-card[data-goal="1000"]'),
          page.inner_text('.ms-card[data-goal="1000"]').replace('\n', ' | '))
    fill_w = page.evaluate("() => document.querySelector('.ms-card[data-goal=\"1000\"] .ms-fill').style.width")
    check(tag + '마일스톤 게이지 채워짐', fill_w not in ('', '0%'), fill_w)

    # 7) 역할 자동 분류
    kinds = page.evaluate("() => [LastAptRoles.classify('옥상 삼겹살집 사장'), LastAptRoles.classify('간호사'),"
                         " LastAptRoles.classify('프로게이머'), LastAptRoles.classify('대통령'),"
                         " LastAptRoles.classify('??? 미지의 존재')]")
    check(tag + '역할 키워드 분류', kinds == ['food', 'medical', 'sport', 'command', 'mystery'], kinds)
    agg = page.evaluate("() => LastAptRoles.aggregate([{role:'옥상 삼겹살집 사장',status:'CONFIRMED'},"
                        " {role:'옥상 삼겹살집 사장',status:'PENDING'},{role:'간호사',status:'CONFIRMED'}], 5)")
    top = agg['categories'][0]
    check(tag + '역할 집계(동일 역할 묶음)', agg['total'] == 3 and top['count'] == 2, agg['categories'][0]['name'] + ' ' + str(top['count']))
    check(tag + '역할 명단 탭 렌더', '음식' in page.inner_text('#role-cats'), page.inner_text('#role-sum'))
    page.click('.role-cat-head')
    page.wait_for_timeout(200)
    check(tag + '역할 분류 접기/펼치기', 'open' in (page.locator('.role-cat').first.get_attribute('class') or ''),
          page.locator('.role-cat').first.get_attribute('class'))
    page.click('[data-rtab="rules"]')
    page.wait_for_timeout(150)
    check(tag + '입주 수칙 탭', page.is_visible('#role-panel-rules') and not page.is_visible('#role-panel-roles'))
    page.click('[data-rtab="roles"]')
    page.wait_for_timeout(150)

    # 8) 안내 봇
    check(tag + '안내 봇 표시', page.is_visible('#bot-btn'))
    page.click('#bot-btn')
    page.wait_for_selector('#bot-panel:not([hidden])', timeout=5000)
    check(tag + '봇 패널 열기', page.is_visible('#bot-form'))
    page.fill('#bot-handle', HANDLE)
    page.click('#bot-submit')
    page.wait_for_selector('#bot-result .br-unit', timeout=8000)
    check(tag + '봇이 내 호수로 안내', 'A동 100층 1호' in page.inner_text('#bot-result'),
          page.inner_text('#bot-result').replace('\n', ' | '))
    page.wait_for_function("() => APTMap.getView().focus === 'A-100-1'", timeout=5000)
    check(tag + '봇 안내 후 지도 하이라이트', page.evaluate('() => APTMap.getView().focus') == 'A-100-1')
    check(tag + '봇 안내 후 배치도 이동', 'A동' in page.inner_text('#tower-title'), page.inner_text('#tower-title'))
    page.fill('#bot-handle', '@no_such_user_zz')
    page.click('#bot-submit')
    page.wait_for_selector('#bot-result .br-err', timeout=8000)
    # 로딩 문구(같은 .br-err)가 아니라 실제 결과 문구가 올 때까지 대기
    page.wait_for_function(
        "() => { const el = document.querySelector('#bot-result .br-err'); return el && el.textContent.indexOf('확인하는 중') === -1; }",
        timeout=8000)
    check(tag + '봇 — 없는 아이디 안내', '없' in page.inner_text('#bot-result'),
          page.inner_text('#bot-result').replace('\n', ' | '))
    page.click('#bot-close')

    # 9) 기존 중복 신청 안내가 새 UI 이후에도 유지
    page.fill('#search-input', '')
    page.wait_for_timeout(250)
    apply_unit(page, 5, HANDLE, '중복 확인')
    page.wait_for_selector('#apply-error:not([hidden])', timeout=10000)
    dup = page.inner_text('#apply-error')
    check(tag + '새 UI 이후에도 중복 안내 유지', 'A동 100층 1호' in dup and page.is_visible('#btn-show-mine'),
          dup.replace('\n', ' | '))
    page.click('#apply-modal .icon-btn')


def await_layout_index(page, base, backend, label, dong):
    data = check_layout(
        page,
        ['.topbar', '.hero', '.stats-card', '.apm-card', '.ms-section', '.grade-section', '.mystery-bar',
         '.controls', '.tower-card', '.feed-card', '#role-section', '.notice-card', '.site-footer'],
        '[%s] %s index' % (backend, label))
    # 배치도 셀이 카드 밖으로 넘치지 않는지
    inside = page.evaluate("""() => {
        const card = document.querySelector('.tower-card').getBoundingClientRect();
        const cells = [...document.querySelectorAll('.floor-row')].map(r => r.getBoundingClientRect());
        return cells.every(r => r.right <= card.right + 1 && r.left >= card.left - 1);
    }""")
    check('[%s] %s 배치도 셀 넘침 없음' % (backend, label), inside)
    return data


def run_desktop(pw, base, backend):
    print('\n=== [%s] PC 1440×900 레이아웃 ===' % backend)
    browser = pw.chromium.launch(args=['--no-sandbox'])
    ctx = browser.new_context(viewport={'width': 1440, 'height': 900})
    ctx.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
    page = ctx.new_page()
    page.on('dialog', lambda d: d.accept())

    open_index(page, base, backend)
    check_layout(
        page,
        ['.topbar', '.hero', '.stats-card', '.apm-card', '.ms-section', '.grade-section', '.mystery-bar',
         '.controls', '.tower-card', '.feed-card', '#role-section', '.notice-card', '.site-footer'],
        '[%s] PC index' % backend)
    stacked = page.evaluate("""() => {
        const t = document.querySelector('.tower-card').getBoundingClientRect();
        const f = document.querySelector('.feed-card').getBoundingClientRect();
        return f.top >= t.bottom - 2;
    }""")
    check('[%s] PC 명단은 배치도 아래 전체 폭' % backend, stacked)
    # 새 섹션도 배치도 셀처럼 카드 밖으로 넘치지 않아야 한다
    inside = page.evaluate("""() => {
        const card = document.querySelector('.apm-card').getBoundingClientRect();
        const canvas = document.querySelector('#apt-canvas').getBoundingClientRect();
        const ms = [...document.querySelectorAll('.ms-card')].map(el => el.getBoundingClientRect());
        const gc = [...document.querySelectorAll('.grade-card')].map(el => el.getBoundingClientRect());
        return canvas.right <= card.right + 1 && canvas.left >= card.left - 1 &&
               ms.every(r => r.right <= card.right + 1200) && gc.every(r => r.width > 60);
    }""")
    check('[%s] PC 지도·카드 넘침 없음' % backend, inside)
    shot(page, 'desktop-index-%s' % backend)

    # 미입력 안내 창도 PC 화면 안에 들어오는지
    cell(page, 5).click()
    page.wait_for_selector('#apply-modal.open')
    page.fill('#inp-handle', '@e2e_desk')
    page.click('#btn-apply')
    page.wait_for_selector('#role-required-modal.open', timeout=5000)
    dbox = page.evaluate("""() => {
        const r = document.querySelector('#role-required-modal .alert-modal').getBoundingClientRect();
        return {top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left), right: Math.round(r.right),
                sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth};
    }""")
    check('[%s] PC 안내 창 화면 안에 표시' % backend,
          dbox['top'] >= 0 and dbox['bottom'] <= 900 and dbox['left'] >= 0 and dbox['right'] <= 1440
          and dbox['sw'] <= dbox['cw'] + 1, dbox)
    shot(page, 'desktop-role-required-%s' % backend)
    page.click('#role-required-ok')
    page.wait_for_selector('#role-required-modal.open', state='hidden')
    page.click('#apply-modal .icon-btn')

    open_admin(page, base, backend)
    if page.is_visible('#login-view'):
        login(page, ADMIN_PW)
        page.wait_for_selector('#dash-view:not([hidden])')
    check_layout(
        page,
        ['.admin-head', '.admin-stats', '.admin-toolbar', '.bulk-bar', '.admin-list', '.admin-foot'],
        '[%s] PC admin' % backend)
    shot(page, 'desktop-admin-%s' % backend)
    ctx.close()
    browser.close()


def run_admin_mobile_layout(pw, base, backend):
    print('\n=== [%s] 관리자 모바일 390×844 레이아웃 ===' % backend)
    browser = pw.chromium.launch(args=['--no-sandbox'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    ctx.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
    page = ctx.new_page()
    open_admin(page, base, backend)
    login(page, ADMIN_PW)
    page.wait_for_selector('#dash-view:not([hidden])')
    check_layout(
        page,
        ['.admin-head', '.admin-stats', '.admin-toolbar', '.bulk-bar', '.admin-list', '.admin-foot'],
        '[%s] 모바일 admin' % backend)
    shot(page, 'mobile-admin-%s' % backend)
    ctx.close()
    browser.close()


def run_suggest(pw, base, backend):
    """내 호수 찾기 · 부분 검색(자동완성) — 이름/역할 일부만으로 찾기."""
    print('\n=== [%s] 내 호수 찾기 부분 검색 ===' % backend)
    tag = '[%s] ' % backend
    browser = pw.chromium.launch(args=['--no-sandbox'])
    ctx = browser.new_context(viewport={'width': 390, 'height': 844})
    ctx.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
    page = ctx.new_page()
    page.on('dialog', lambda d: d.accept())
    CSS = ('.hero-lookup-wrap', '.hero-suggest', '.hero-msg', '.hero-counter')

    # 검증용 입주자 2명 (C동 78층 1호 정식 / 2호 임시 대기)
    open_index(page, base, backend)
    seeded = page.evaluate("""async () => {
        const a = await DB.apply({dong:'C', floor:78, unit:1, handle:'@suggest_lim', role:'빵집 사장'});
        const b = await DB.apply({dong:'C', floor:78, unit:2, handle:'@suggest_lim2', role:'바리스타'});
        await DB.adminLogin('lastapt1010');
        const ok = await DB.adminApprove([a.id]);
        return {a: a.handle, b: b.handle, approved: ok.length};
    }""")
    check(tag + '부분 검색용 입주자 시드 2명', bool(seeded) and seeded['approved'] == 1, seeded)

    open_index(page, base, backend)
    page.fill('#search-input', '')
    page.wait_for_timeout(150)

    # 2글자 이상 → 입력창 바로 아래 추천
    page.fill('#hero-handle', 'SUG')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    rows = page.locator('.hero-suggest-item').count()
    texts = page.eval_on_selector_all('.hero-suggest-item', 'els => els.map(e => e.innerText)')
    check(tag + '2글자 입력 시 추천 목록 표시', page.is_visible('#hero-suggest') and rows == 2, rows)
    check(tag + '대소문자·@ 무관 부분 일치', any('@suggest_lim' in t for t in texts), texts)
    check(tag + '추천 행에 동·층·호수 표시', all('C동 78층' in t for t in texts), texts)
    badges = page.eval_on_selector_all('.hero-suggest-item .hs-badge', 'els => els.map(e => e.textContent.trim())')
    check(tag + '정식/대기 뱃지 구분', sorted(badges) == ['대기', '정식'], badges)

    page.fill('#hero-handle', 's')
    page.wait_for_timeout(200)
    check(tag + '1글자에서는 추천 없음', not page.is_visible('#hero-suggest'))

    # 역할명 일부로도 찾기
    page.fill('#hero-handle', '빵집')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    role_rows = page.locator('.hero-suggest-item').count()
    check(tag + '역할명 일부로도 찾기', role_rows == 1 and '@suggest_lim' in page.inner_text('.hero-suggest-item'),
          page.inner_text('.hero-suggest-item').replace('\n', ' | '))

    # 탭 → 입력창 완성 + 즉시 조회 + 배치도 이동
    page.locator('.hero-suggest-item').first.click()
    page.wait_for_selector('#hero-msg:not([hidden])', timeout=10000)
    check(tag + '추천 항목 탭 → 입력창 자동 완성', page.input_value('#hero-handle') == '@suggest_lim',
          page.input_value('#hero-handle'))
    check(tag + '추천 항목 탭 → 바로 조회', 'C동 78층 1호' in page.inner_text('#hero-msg'), page.inner_text('#hero-msg'))
    check(tag + '추천 항목 탭 → 배치도 이동', 'C동' in page.inner_text('#tower-title'), page.inner_text('#tower-title'))
    check(tag + '선택 후 목록 닫힘', not page.is_visible('#hero-suggest'))

    # 찾기 버튼 · 정확 일치가 없어도 부분 일치 1건이면 바로 열림
    page.fill('#hero-handle', '바리스타')
    page.click('#hero-lookup-btn')
    page.wait_for_function(
        "() => { const m = document.getElementById('hero-msg'); return m && !m.hidden && m.textContent.indexOf('C동 78층 2호') !== -1; }",
        timeout=15000)
    check(tag + '부분 일치 1건이면 찾기로 바로 조회', 'C동 78층 2호' in page.inner_text('#hero-msg'), page.inner_text('#hero-msg'))
    check(tag + '헛도는 「없어요」 문구 없음', '없어요' not in page.inner_text('#hero-msg'), page.inner_text('#hero-msg'))

    # 찾기 버튼 · 부분 일치 여러 건이면 추천 목록으로
    page.fill('#hero-handle', 'suggest')
    page.click('#hero-lookup-btn')
    try:
        page.wait_for_function(
            "() => { const h = document.getElementById('hero-suggest-head'); return h && h.textContent.indexOf('골라') !== -1; }",
            timeout=8000)
    except Exception:
        pass
    multi_rows = page.locator('.hero-suggest-item').count()
    head = page.inner_text('#hero-suggest-head')
    check(tag + '부분 일치 여러 건이면 추천 목록 안내', multi_rows == 2 and '골라' in head, head)

    # 키보드 ↓ · Enter 로도 선택
    page.fill('#hero-handle', 'suggest')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    page.press('#hero-handle', 'ArrowDown')
    page.wait_for_timeout(150)
    check(tag + '키보드 ↓ 로 추천 선택', page.get_attribute('.hero-suggest-item >> nth=0', 'aria-selected') == 'true',
          page.get_attribute('.hero-suggest-item >> nth=0', 'aria-selected'))
    page.press('#hero-handle', 'Enter')
    page.wait_for_function(
        "() => { const m = document.getElementById('hero-msg'); return m && !m.hidden && m.textContent.indexOf('C동 78층 1호') !== -1; }",
        timeout=15000)
    check(tag + 'Enter 로 선택 항목 조회', 'C동 78층 1호' in page.inner_text('#hero-msg'), page.inner_text('#hero-msg'))

    # 정확 일치가 있으면 그대로 (대기 입주권)
    page.fill('#hero-handle', '@suggest_lim2')
    page.click('#hero-lookup-btn')
    page.wait_for_function(
        "() => { const m = document.getElementById('hero-msg'); return m && !m.hidden && m.textContent.indexOf('C동 78층 2호') !== -1; }",
        timeout=15000)
    check(tag + '정확 일치 우선 · 임시 입주권 안내', '임시 입주권' in page.inner_text('#hero-msg'), page.inner_text('#hero-msg'))

    # Esc / 바깥 클릭으로 닫기
    page.fill('#hero-handle', 'sug')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    page.press('#hero-handle', 'Escape')
    page.wait_for_timeout(150)
    check(tag + 'Esc 로 추천 목록 닫기', not page.is_visible('#hero-suggest'))
    page.fill('#hero-handle', 'sug')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    page.click('.hero-counter')
    page.wait_for_timeout(200)
    check(tag + '바깥 클릭 시 목록 닫힘', not page.is_visible('#hero-suggest'))

    # 목록이 열린 상태의 레이아웃 (모바일)
    page.fill('#hero-handle', 'sug')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    box = page.evaluate("""() => {
        const p = document.getElementById('hero-suggest').getBoundingClientRect();
        return {left: Math.round(p.left), right: Math.round(p.right), vw: window.innerWidth,
                sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth};
    }""")
    check(tag + '추천 목록 화면 밖으로 넘치지 않음', box['left'] >= -1 and box['right'] <= box['vw'] + 1
          and box['sw'] <= box['cw'] + 1, box)
    check_layout(page, CSS, '[%s] 모바일 추천 목록 열림' % backend)
    shot(page, 'mobile-suggest-%s' % backend)

    # PC 폭에서도 목록이 카드 안에 머문다
    page.set_viewport_size({'width': 1440, 'height': 900})
    page.fill('#hero-handle', 'sug')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    desk = page.evaluate("""() => {
        const p = document.getElementById('hero-suggest').getBoundingClientRect();
        const h = document.querySelector('.hero-copy').getBoundingClientRect();
        return {right: Math.round(p.right), heroRight: Math.round(h.right),
                sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth};
    }""")
    check(tag + 'PC 추천 목록 폭 유지', desk['right'] <= desk['heroRight'] + 1 and desk['sw'] <= desk['cw'] + 1, desk)
    shot(page, 'desktop-suggest-%s' % backend)
    page.set_viewport_size({'width': 390, 'height': 844})

    # 회수된 입주자는 추천에서 제외
    page.evaluate("""async () => {
        await DB.adminLogin('lastapt1010');
        const list = await DB.adminList('ALL');
        const t = list.find(u => u.handle === '@suggest_lim2');
        await DB.adminRevoke([t.id], 'revoke');
    }""")
    open_index(page, base, backend)
    page.fill('#hero-handle', 'suggest')
    page.wait_for_selector('.hero-suggest-item', timeout=10000)
    left_text = page.inner_text('#hero-suggest-list')
    check(tag + '회수된 입주자는 추천에서 제외',
          page.locator('.hero-suggest-item').count() == 1 and 'lim2' not in left_text, left_text.replace('\n', ' | '))

    # 테스트 데이터 정리
    page.evaluate("""async () => {
        await DB.adminLogin('lastapt1010');
        const list = await DB.adminList('ALL');
        const ids = list.filter(u => (u.handle || '').indexOf('@suggest_lim') === 0).map(u => u.id);
        await DB.adminRevoke(ids, 'clear');
    }""")
    open_index(page, base, backend)
    check(tag + '부분 검색 테스트 데이터 정리', page.inner_text('#confirmed-count').strip() == '0'
          and page.inner_text('#pending-count').strip() == '0',
          page.inner_text('#confirmed-count') + ' / ' + page.inner_text('#pending-count'))

    ctx.close()
    browser.close()


def shot_view(page, name):
    """모바일 화면 그대로(스크롤 없이) 캡처 — 모달 가독성 확인용"""
    page.wait_for_timeout(450)  # 안내 창 등장 애니메이션(.16s)이 끝난 뒤 캡처
    path = SHOTS / (name + '.png')
    page.screenshot(path=str(path))
    return str(path)


def modal_box(page, selector):
    return page.evaluate("""(sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return {top: Math.round(r.top), bottom: Math.round(r.bottom), left: Math.round(r.left),
                right: Math.round(r.right), w: Math.round(r.width), h: Math.round(r.height),
                scrollH: el.scrollHeight, clientH: el.clientHeight,
                vw: window.innerWidth, vh: window.innerHeight,
                sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth};
    }""", selector)


def run_defense(pw, base, defense_base, backends):
    """중복 신청 방어 — 1) 기기(브라우저) 중복 차단 + 회수 후 재신청 2) 같은 IP 연속 신청 제한."""
    for backend in backends:
        print('\n=== [%s] 중복 신청 방어 ===' % backend)
        tag = '[%s] ' % backend
        # local 은 전용 서버(기본 한도 3)로 실제 IP 제한을 검증한다.
        st = defense_base if backend == 'local' else base
        browser = pw.chromium.launch(args=['--no-sandbox'])
        ctx = browser.new_context(viewport={'width': 390, 'height': 844})
        ctx.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
        page = ctx.new_page()
        page.on('dialog', lambda d: d.accept())

        # ---------- 1) 기기 중복 차단 ----------
        open_index(page, st, backend)
        apply_unit(page, 1, '@def_one', '경비원 / 손전등')
        page.wait_for_selector('#card-modal.open', timeout=15000)
        page.click('#card-modal .icon-btn')
        page.wait_for_selector('#card-modal.open', state='hidden')
        check(tag + '방어 · 첫 신청은 정상 발급', page.inner_text('#pending-count').strip() == '1',
              page.inner_text('#pending-count'))

        apply_unit(page, 2, '@def_two', '요리사 / 냄비')
        page.wait_for_selector('#device-block-modal.open', timeout=10000)
        block_text = page.inner_text('#device-block-modal')
        check(tag + '같은 기기에서 다른 아이디 → 안내 모달로 차단',
              '이미 이 기기에서' in block_text and '한 번만' in block_text,
              block_text.replace('\n', ' | ')[:120])
        check(tag + '차단 모달에 기존 신청 세대 표시', 'A동 100층 1호' in block_text and '임시 입주권 대기' in block_text,
              block_text.replace('\n', ' | ')[:120])
        check(tag + '차단되어 새 신청이 만들어지지 않음 (대기 1건 유지)',
              page.inner_text('#pending-count').strip() == '1', page.inner_text('#pending-count'))
        box = modal_box(page, '#device-block-modal .alert-modal')
        check(tag + '모바일에서 기기 차단 모달이 화면 안에 모두 보임',
              box and box['top'] >= 0 and box['bottom'] <= box['vh'] and box['left'] >= 0
              and box['right'] <= box['vw'] and box['scrollH'] <= box['clientH'] + 1,
              box)
        shot_view(page, 'defense-device-block-%s' % backend)

        page.click('#device-block-show')
        page.wait_for_selector('#card-modal.open', timeout=10000)
        check(tag + '차단 모달의 「내 입주권 보기」로 기존 카드 열림',
              'A동 100층 1호' in page.inner_text('#card-sub'), page.inner_text('#card-sub'))
        page.click('#card-modal .icon-btn')
        page.wait_for_selector('#card-modal.open', state='hidden')

        # 같은 아이디로 다시 신청하면 기존처럼 "이미 신청한 세대" 안내 (기기 차단보다 자세한 안내 유지)
        apply_unit(page, 2, '@def_one', '다른 역할')
        page.wait_for_selector('#apply-error:not([hidden])', timeout=10000)
        check(tag + '같은 아이디는 기존 중복 안내 그대로', '이미 신청한 세대가 있어요' in page.inner_text('#apply-error'),
              page.inner_text('#apply-error').replace('\n', ' | ')[:100])
        page.click('#apply-modal .icon-btn')

        # ---------- 2) 회수 후에는 다시 신청할 수 있다 ----------
        page.evaluate("""async () => {
            await DB.adminLogin('lastapt1010');
            const list = await DB.adminList('ALL');
            const t = list.find(u => u.handle === '@def_one');
            await DB.adminRevoke([t.id], 'revoke');
        }""")
        open_index(page, st, backend)
        wait_text(page, '#pending-count', '0')
        cell(page, 2).click()
        page.wait_for_selector('#apply-modal.open')
        check(tag + '회수된 기기 기록 → 재신청 가능 안내',
              page.is_visible('#prev-app-note') and '회수' in page.inner_text('#prev-app-note'),
              page.inner_text('#prev-app-note') if page.is_visible('#prev-app-note') else 'hidden')
        page.fill('#inp-handle', '@def_two')
        page.fill('#inp-role', '요리사 / 냄비')
        page.click('#btn-apply')
        page.wait_for_selector('#card-modal.open', timeout=15000)
        check(tag + '회수 뒤에는 새 아이디로 재신청 허용', 'A동 100층 2호' in page.inner_text('#card-sub'),
              page.inner_text('#card-sub'))
        page.click('#card-modal .icon-btn')
        page.wait_for_selector('#card-modal.open', state='hidden')

        # ---------- 3) 같은 IP 연속 신청 제한 ----------
        if backend == 'mock':
            # mock 은 브라우저 안에서 같은 규칙을 흉내 낸다. 이미 3건 신청한 상태를 만들어 검증.
            page.evaluate("""() => {
                const now = Date.now();
                localStorage.setItem('lastapt10k.ip.v1', JSON.stringify([
                    new Date(now - 30 * 60000).toISOString(),
                    new Date(now - 60 * 60000).toISOString(),
                    new Date(now - 90 * 60000).toISOString()
                ]));
                localStorage.removeItem('lastapt10k.myapp.v1');
            }""")
            open_index(page, st, backend)
            q = page.evaluate('() => DB.quota()')
            check(tag + 'IP 한도 현황 API (mock · 3/24시간)',
                  q.get('limit') == 3 and q.get('used') == 3 and q.get('remaining') == 0, q)
            before_pending = page.inner_text('#pending-count').strip()
            apply_unit(page, 5, '@def_five', '청소부 / 걸레')
            page.wait_for_selector('#ip-limit-modal.open', timeout=10000)
            ip_text = page.inner_text('#ip-limit-modal')
            check(tag + 'IP 한도 초과 → 안내 모달', '같은 인터넷' in ip_text and '24시간' in ip_text,
                  ip_text.replace('\n', ' | ')[:120])
            check(tag + 'IP 한도 모달이 신청을 막음 (새 대기 없음)',
                  page.inner_text('#pending-count').strip() == before_pending,
                  '%s → %s' % (before_pending, page.inner_text('#pending-count').strip()))
            check(tag + 'IP 한도 안내와 함께 신청 창은 닫힘', not page.is_visible('#apply-modal'))
            box = modal_box(page, '#ip-limit-modal .alert-modal')
            check(tag + '모바일에서 IP 한도 모달이 화면 안에 모두 보임',
                  box and box['top'] >= 0 and box['bottom'] <= box['vh'] and box['left'] >= 0
                  and box['right'] <= box['vw'] and box['scrollH'] <= box['clientH'] + 1, box)
            shot_view(page, 'defense-ip-limit-%s' % backend)
            page.click('#ip-limit-modal [data-close]')
            page.wait_for_selector('#ip-limit-modal.open', state='hidden')
            # 한도에 걸려도 기존 입주권 조회는 가능해야 한다
            page.fill('#hero-handle', '@def_two')
            page.click('#hero-lookup-btn')
            page.wait_for_selector('#hero-msg:not([hidden])', timeout=10000)
            check(tag + '한도 초과 후에도 기존 입주권 조회 가능', 'A동 100층 2호' in page.inner_text('#hero-msg'),
                  page.inner_text('#hero-msg'))
        else:
            # 같은 와이파이(IP)를 쓰는 기기 3대가 신청 → 4번째 기기는 같은 IP라 차단
            FAM_IP = '7.7.7.1'
            for i, unit_no in enumerate([3, 4, 5], start=1):
                c = browser.new_context(viewport={'width': 390, 'height': 844},
                                        extra_http_headers={'X-Forwarded-For': FAM_IP})
                c.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
                p = c.new_page()
                p.on('dialog', lambda d: d.accept())
                open_index(p, st, 'local')
                apply_unit(p, unit_no, '@fam_%d' % i, '가족%d / 짐' % i)
                p.wait_for_selector('#card-modal.open', timeout=15000)
                p.click('#card-modal .icon-btn')
                p.wait_for_selector('#card-modal.open', state='hidden')
                p.close()
                c.close()

            c = browser.new_context(viewport={'width': 390, 'height': 844},
                                    extra_http_headers={'X-Forwarded-For': FAM_IP})
            c.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
            p = c.new_page()
            p.on('dialog', lambda d: d.accept())
            open_index(p, st, 'local')
            q = p.evaluate('() => DB.quota()')
            check(tag + 'IP 한도 현황 API (local · 3/24시간)',
                  q.get('limit') == 3 and q.get('used') == 3 and q.get('ip') == FAM_IP, q)
            before_pending = p.inner_text('#pending-count').strip()
            apply_unit(p, 6, '@fam_4', '가족4 / 짐')
            p.wait_for_selector('#ip-limit-modal.open', timeout=15000)
            ip_text = p.inner_text('#ip-limit-modal')
            check(tag + '같은 IP 4번째 신청 차단',
                  '같은 인터넷' in ip_text and '3' in ip_text, ip_text.replace('\n', ' | ')[:140])
            check(tag + '안내에 접속 IP 표시', FAM_IP in ip_text, ip_text.replace('\n', ' | ')[:140])
            check(tag + '차단되어 서버에 새 신청 없음', p.inner_text('#pending-count').strip() == before_pending,
                  '%s → %s' % (before_pending, p.inner_text('#pending-count').strip()))
            check(tag + 'IP 한도 안내와 함께 신청 창은 닫힘', not p.is_visible('#apply-modal'))
            box = modal_box(p, '#ip-limit-modal .alert-modal')
            check(tag + '모바일에서 IP 한도 모달이 화면 안에 모두 보임',
                  box and box['top'] >= 0 and box['bottom'] <= box['vh'] and box['left'] >= 0
                  and box['right'] <= box['vw'] and box['scrollH'] <= box['clientH'] + 1, box)
            shot_view(p, 'defense-ip-limit-local')
            # 한도에 걸려도 조회는 가능
            p.click('#ip-limit-modal [data-close]')
            p.wait_for_selector('#ip-limit-modal.open', state='hidden')
            p.fill('#hero-handle', '@fam_1')
            p.click('#hero-lookup-btn')
            p.wait_for_selector('#hero-msg:not([hidden])', timeout=10000)
            check(tag + '한도 초과 후에도 기존 입주권 조회 가능', 'A동 100층 3호' in p.inner_text('#hero-msg'),
                  p.inner_text('#hero-msg'))
            p.close()
            c.close()

            # 다른 IP(다른 회선)는 영향 없음
            c = browser.new_context(viewport={'width': 390, 'height': 844},
                                    extra_http_headers={'X-Forwarded-For': '7.7.7.2'})
            c.route('https://cdn.jsdelivr.net/**', lambda route: route.abort())
            p = c.new_page()
            p.on('dialog', lambda d: d.accept())
            open_index(p, st, 'local')
            apply_unit(p, 7, '@fam_other', '다른 회선 / 우산')
            p.wait_for_selector('#card-modal.open', timeout=15000)
            check(tag + '다른 IP 는 한도와 무관하게 신청 가능', 'A동 100층 7호' in p.inner_text('#card-sub'),
                  p.inner_text('#card-sub'))
            p.close()
            c.close()

        ctx.close()
        browser.close()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--backend', default='all', choices=['all', 'mock', 'local'])
    ap.add_argument('--port', type=int, default=8137)
    args = ap.parse_args()

    backends = ['mock', 'local'] if args.backend == 'all' else [args.backend]
    tmpdir = tempfile.mkdtemp(prefix='lastapt-e2e-')

    # 기존 시나리오는 여러 번 신청하므로 IP 한도를 넉넉히 둔다.
    # 실제 기본값(3/24h) 제한은 아래 두 번째 서버(defense)에서 검증한다.
    with local_server(args.port, os.path.join(tmpdir, 'data.json'),
                      extra_env={'LASTAPT_IP_LIMIT': '1000'}) as base, \
         local_server(args.port + 1, os.path.join(tmpdir, 'defense.json'),
                      extra_env={'LASTAPT_IP_LIMIT': '3'}) as defense_base:
        print('서버:', base, '· 방어 테스트 서버:', defense_base)
        with sync_playwright() as pw:
            for backend in backends:
                run_flow(pw, base, backend)
                run_desktop(pw, base, backend)
                run_admin_mobile_layout(pw, base, backend)
                run_suggest(pw, base, backend)
            run_defense(pw, base, defense_base, backends)

    total = len(RESULTS)
    failed = [r for r in RESULTS if not r[1]]
    print('\n' + '=' * 60)
    print('결과: %d/%d 통과, 실패 %d' % (total - len(failed), total, len(failed)))
    for name, ok, detail in failed:
        print('  FAIL ·', name, '·', detail)
    print('스크린샷/파일:', SHOTS)
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(main())
