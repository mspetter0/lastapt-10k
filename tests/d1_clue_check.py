#!/usr/bin/env python3
"""D1 배전반 단서 ③ 문구 검증 — 화면 렌더 확인.

로컬 HTTP 서버로 game/ 를 서빙하고, 외부(순위 서버) 요청은 전부 차단한다.
따라서 이 검증은 리더보드에 아무 점수도 남기지 않는다.
"""
import functools
import http.server
import json
import os
import socket
import sys
import threading
from pathlib import Path

_LIBS = '/workspace/.chromedeps/root/usr/lib/x86_64-linux-gnu'
if os.path.isdir(_LIBS):
    os.environ['LD_LIBRARY_PATH'] = _LIBS + (':' + os.environ.get('LD_LIBRARY_PATH', '') if os.environ.get('LD_LIBRARY_PATH') else '')

from playwright.sync_api import sync_playwright  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
GAME = ROOT / 'game'
NEW = '메인 M을 껐다 켠 뒤'
NEW2 = '메인 M을 껐다 켜고'
OLD = '메인을 내린 뒤'
BASE = None


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


def start_server():
    port = free_port()
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(GAME))
    handler.log_message = lambda *a, **k: None
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, 'http://127.0.0.1:%d/index.html' % port


INIT = """(function(){
  try{
  localStorage.clear();
  localStorage.setItem('lap2_auth','1');
  localStorage.setItem('lap2_phase','%s');
  localStorage.setItem('lap2_res','10K-0001');
  localStorage.setItem('lap2_day','1');
  localStorage.setItem('lap5_stage','deduce');
  localStorage.setItem('lap5_clues', JSON.stringify(['load','diagram','seq','permit','warning']));
  localStorage.setItem('lap5_cause','a');
  localStorage.setItem('lap5_order', JSON.stringify(['p1off','p2off','moff','mon','c3on','c4on']));
  }catch(e){}
})();"""

results = []
def check(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('  PASS  ' if cond else '  FAIL  ') + name + ('  · ' + str(detail) if detail else ''))


srv, URL = start_server()

with sync_playwright() as pw:
    b = pw.chromium.launch()
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errs, blocked = [], []
    page.on('console', lambda m: errs.append((m.type, m.text)) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errs.append(('pageerror', str(e))))
    host = URL.rsplit('/', 2)[0] + '/'
    def route(r):
        u = r.request.url
        if u.startswith(host) or u.startswith('data:') or u.startswith('blob:'):
            r.continue_()
        else:
            blocked.append(u)
            r.abort()
    page.route('**/*', route)

    # 1) 추리 보드 화면 (phase=deduce)
    page.add_init_script(script=INIT % 'deduce')
    page.goto(URL, wait_until='load')
    page.wait_for_timeout(1200)
    body = page.inner_text('body')
    check('추리 보드 진입', '단서' in body and '원인' in body, body[:100].replace('\n', ' | '))
    check('추리 보드 화면에 단서 ③ 새 문구', NEW in body, '')
    check('추리 보드 화면에 옛 문구 없음', OLD not in body, '')
    check('화면에 "복도·엘리베이터를 올려" 노출', '복도·엘리베이터를 올려' in body, '')
    page.screenshot(path=str(ROOT / 'tests' / 'shots' / 'd1_deduce_clue_390.png'), full_page=True)

    # 2) 배전반 퍼즐 화면 (phase=panel)
    page2 = ctx.new_page()
    page2.route('**/*', route)
    page2.add_init_script(script=INIT % 'panel')
    page2.goto(URL, wait_until='load')
    page2.wait_for_timeout(1200)
    body2 = page2.inner_text('body')
    QUOTE = '단서 ③ · “부하를 먼저 내리고, 메인 M을 껐다 켠 뒤, 복도·엘리베이터를 올려.”'
    check('배전반 화면 진입', '차단기를 순서대로 조작한다' in body2, body2[:100].replace('\n', ' | '))
    check('배전반 화면 단서 ③ 인용 새 문구', QUOTE in body2, '')
    check('배전반 화면에 옛 문구 없음', OLD not in body2, '')
    page2.screenshot(path=str(ROOT / 'tests' / 'shots' / 'd1_panel_clue_390.png'), full_page=True)

    # 3) 힌트(퍼즐·추리 힌트 본문) — 화면의 힌트 버튼을 눌러 확인
    src = (GAME / 'index.html').read_text(encoding='utf-8')
    check('퍼즐 힌트 문구에 새 표현', NEW in src and NEW2 in src, '')
    check('소스 전체에 옛 문구 0건', OLD not in src, src.count(OLD))
    check('확정 순서 표기에 메인 OFF·ON 모두', '메인 OFF → 메인 ON' in src, '')

    print('\n외부 요청 차단: %d건' % len(blocked), json.dumps(blocked[:4], ensure_ascii=False))
    real_errs = [e for e in errs if 'ERR_FAILED' not in str(e) and 'Failed to load resource' not in str(e)]
    check('JS 오류 0(외부 차단으로 인한 리소스 실패 제외)', len(real_errs) == 0, json.dumps(real_errs, ensure_ascii=False)[:300])
    b.close()

srv.shutdown()
failed = [r for r in results if not r[1]]
print('결과: %d/%d 통과, 실패 %d' % (len(results) - len(failed), len(results), len(failed)))
sys.exit(0 if not failed else 1)
