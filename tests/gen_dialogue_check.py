#!/usr/bin/env python3
"""v10 입주민 자동 대화(방문 입주민) 검증 — 화면 렌더 확인.

로컬 HTTP 서버로 game/ 를 서빙하고, 외부(순위 서버) 요청은 전부 차단한다.
따라서 이 검증은 리더보드에 아무 점수도 남기지 않는다.

  1) D1~D5 각 날마다 복도 두 자리(600,346 / 1750,372)에 방문 입주민이 서 있고, 조사하면 대화가 열린다
  2) 선택지 3개 · 판정 · 친밀도 칩 · 닫기까지 기존 대화 흐름이 그대로 돈다
  3) 같은 판 시드면 같은 사람·같은 대사, 판 시드가 바뀌면 방문자가 달라질 수 있다
  4) 손으로 쓴 대화(DLG)의 주인과 로그인한 본인은 방문자로 나오지 않는다
  5) 한 판(5일) 안에서는 이미 다녀간 사람보다 처음 오는 사람이 먼저 올라온다

  python3 tests/gen_dialogue_check.py
  (설치된 Playwright와 브라우저 버전이 다르면 PW_CHROMIUM=<chrome 경로> 로 지정)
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
SHOTS = ROOT / 'tests' / 'shots'
SHOTS.mkdir(exist_ok=True)
SLOTS = [(600, 346), (1750, 372)]
SCRIPTED = ['포차마차', '술집사장', '판사', '아파트 동대표', '전기 기술자', '외과의사', '군인', '심리분석', '기장',
            '이상한 아포칼립스 애청자', '이연복 제자1호']


def free_port():
    s = socket.socket()
    s.bind(('127.0.0.1', 0))
    p = s.getsockname()[1]
    s.close()
    return p


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


def start_server():
    port = free_port()
    handler = functools.partial(Quiet, directory=str(GAME))
    srv = http.server.ThreadingHTTPServer(('127.0.0.1', port), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, 'http://127.0.0.1:%d/index.html' % port


INIT = """(function(){
  try{
  if(sessionStorage.getItem('seeded')) return;
  sessionStorage.setItem('seeded','1');
  localStorage.clear();
  localStorage.setItem('lap2_auth','1');
  localStorage.setItem('lap2_token','test-token');
  localStorage.setItem('lap2_phase','explore');
  localStorage.setItem('lap2_res','%(res)s');
  localStorage.setItem('lap2_day','%(day)d');
  localStorage.setItem('lap2_px','%(x)d');
  localStorage.setItem('lap2_py','%(y)d');
  localStorage.setItem('lap4_gseed','%(seed)s');
  ['lap5_','lap5_d2_','lap5_d3_','lap5_d4_','lap5_d5_'].forEach(function(p){ localStorage.setItem(p+'stage','explore'); });
  }catch(e){}
})();"""

results = []


def check(name, cond, detail=''):
    results.append((name, bool(cond), detail))
    print(('  PASS  ' if cond else '  FAIL  ') + name + ('  · ' + str(detail) if detail else ''))


srv, URL = start_server()
host = URL.rsplit('/', 2)[0] + '/'


def talk(b, day, slot, seed, res='10K-0001', shot=None, choose=True):
    ctx = b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, has_touch=True)
    page = ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.route('**/*', lambda r: r.continue_() if r.request.url.startswith(host) or r.request.url.startswith('data:') else r.abort())
    x, y = SLOTS[slot]
    page.add_init_script(script=INIT % {'res': res, 'day': day, 'x': x, 'y': y - 8, 'seed': seed})
    page.goto(URL, wait_until='load')
    page.wait_for_timeout(900)
    out = {'errs': errs, 'opened': False}
    btn = page.locator('#inspBtn')
    if btn.count():
        out['target'] = btn.inner_text().replace('\n', ' ')
        btn.click()
        page.wait_for_timeout(1600)
    if page.locator('.dlog').count():
        out['opened'] = True
        out['name'] = page.locator('.dt-name').inner_text()
        out['role'] = page.locator('.dt-role').inner_text()
        out['text'] = page.locator('.dlg-bubble p').inner_text()
        out['choices'] = [c.inner_text().replace('\n', ' ') for c in page.locator('.dchoice').all()]
        if shot:
            page.screenshot(path=str(SHOTS / shot))
        if choose and out['choices']:
            page.locator('.dchoice').first.click()
            page.wait_for_timeout(300)
            out['chips'] = page.locator('.dlg-chips').inner_text() if page.locator('.dlg-chips').count() else ''
            out['reply'] = page.locator('.dlg-bubble p').inner_text()
            page.locator('[data-act="dlgNext"]').click()
            page.wait_for_timeout(200)
            out['close'] = page.locator('.dlg-bubble p').inner_text()
            page.locator('.dlg-acts [data-act="dlgClose"]').click()
            page.wait_for_timeout(300)
            out['closed'] = page.locator('.dlog').count() == 0
            out['trust'] = page.evaluate("Object.keys(localStorage).filter(function(k){return k.indexOf('lap4_trust_gen_')===0;}).map(function(k){return k+'='+localStorage.getItem(k);})")
    ctx.close()
    return out


with sync_playwright() as pw:
    exe = os.environ.get('PW_CHROMIUM')   # 설치된 Playwright와 브라우저 버전이 다를 때만 지정
    b = pw.chromium.launch(executable_path=exe) if exe else pw.chromium.launch()
    seen = {}
    for day in range(1, 6):
        for slot in (0, 1):
            o = talk(b, day, slot, '12345', shot=('gen_d%d_s%d_390.png' % (day, slot)) if slot == 0 and day in (1, 4) else None)
            tag = 'D%d 자리%d' % (day, slot + 1)
            check(tag + ' 방문 입주민 대화 열림', o['opened'], o.get('target', ''))
            if not o['opened']:
                continue
            seen[(day, slot)] = o['name']
            check(tag + ' 역할에 "방문" 표기', '방문' in o['role'], o['role'])
            check(tag + ' 선택지 3개', len(o['choices']) == 3, ' / '.join(o['choices'])[:160])
            check(tag + ' 첫 만남 대사에 도착 경로', '에서' in o['text'], o['text'][:80])
            check(tag + ' 판정 칩 표시', '판정' in o.get('chips', ''), o.get('chips', '')[:80].replace('\n', ' '))
            check(tag + ' 닫기 후 친밀도 저장', o.get('closed') and len(o.get('trust', [])) == 1, o.get('trust'))
            check(tag + ' 대사에 채우지 않은 자리표시자 없음', '{' not in (o['text'] + o.get('reply', '') + ''.join(o['choices'])), '')
            check(tag + ' 손으로 쓴 대화 주인이 아님', o['name'] not in SCRIPTED, o['name'])
            check(tag + ' JS 오류 0', not o['errs'], o['errs'][:2])
            print('        ·', o['name'], '|', o['text'][:70], '|', o['choices'][0][:40])
    check('같은 날 두 자리는 서로 다른 사람', all(seen.get((d, 0)) != seen.get((d, 1)) for d in range(1, 6)), seen)

    check('다섯 날 동안 같은 사람이 다시 오지 않음(후보 20명)', len(set(seen.values())) == 10, sorted(set(seen.values())))

    a = talk(b, 1, 0, '12345', choose=False)
    a2 = talk(b, 1, 0, '12345', choose=False)
    check('같은 판 시드 → 같은 사람·같은 대사', a.get('name') == a2.get('name') and a.get('text') == a2.get('text'), a.get('name'))
    names = set()
    for sd in ('1', '2', '3', '4', '5', '6'):
        names.add(talk(b, 1, 0, sd, choose=False).get('name'))
    check('판 시드가 바뀌면 방문자가 바뀐다', len(names) >= 3, sorted(names))

    # 본인(가수 10K-0022)으로 로그인하면 가수는 방문자로 안 나온다
    me_names = set()
    for sd in ('1', '2', '3', '4', '5', '6', '7', '8'):
        for slot in (0, 1):
            me_names.add(talk(b, 1, slot, sd, res='10K-0022', choose=False).get('name'))
    check('로그인한 본인은 방문자로 안 나옴', '가수' not in me_names, sorted(n for n in me_names if n))
    b.close()

srv.shutdown()
failed = [r for r in results if not r[1]]
print('결과: %d/%d 통과, 실패 %d' % (len(results) - len(failed), len(results), len(failed)))
sys.exit(0 if not failed else 1)
