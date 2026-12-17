#!/usr/bin/env python3
"""YOUNITHM leaderboard server for 「排位群终章」.

Standard library only (Python 3.6+): http.server + sqlite3. Run it behind Caddy (automatic HTTPS):
the game only talks HTTPS, Android blocks plain HTTP and iOS needs an ATS exception for it.

Endpoints (JSON, CORS open, no cookies):
  GET  /api/v1/health
  GET  /api/v1/leaderboard?song=younithm&diff=aethereal&offset=0&limit=50
  GET  /api/v1/leaderboard/me?song=younithm&diff=aethereal&player_id=<uuid>&around=2
  POST /api/v1/scores           body: see validate_submission()

Ranking: ORDER BY score DESC, achieved_at ASC, id ASC. One row per player and chart, holding that
player's best score; an equal score never moves the earlier achieved_at. achieved_at is the server's
clock when the best score first arrived (a client clock could be set back to win ties).

Configuration (environment variables, or the .env file next to this script):
  LB_HOST=127.0.0.1  LB_PORT=8787  LB_DB=leaderboard.sqlite3
  LB_APP_KEY=<the same key as appKey in app/src/main/assets/leaderboard_config.js>
  LB_ALLOWED_TOTALS=younithm:aethereal:4494   chart note counts a submission may claim (comma separated)
  LB_ACCEPT_FROM=2027-01-15T12:00:00+08:00     optional: ignore scores sent before this moment

Maintenance:
  python3 leaderboard_server.py --reset        wipe every score (e.g. test runs before launch)
  python3 leaderboard_server.py --remove <player_id>
  python3 leaderboard_server.py --top 20       print the board
"""
import hashlib
import hmac
import json
import os
import re
import sqlite3
import sys
import threading
import time
from datetime import datetime
from http.server import BaseHTTPRequestHandler, HTTPServer
from socketserver import ThreadingMixIn
from urllib.parse import parse_qs, urlparse

HERE = os.path.dirname(os.path.abspath(__file__))


def load_env():
    path = os.path.join(HERE, '.env')
    if os.path.exists(path):
        with open(path, encoding='utf-8') as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith('#') or '=' not in line:
                    continue
                k, v = line.split('=', 1)
                os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


load_env()
HOST = os.environ.get('LB_HOST', '127.0.0.1')
PORT = int(os.environ.get('LB_PORT', '8787'))
DB_PATH = os.environ.get('LB_DB', os.path.join(HERE, 'leaderboard.sqlite3'))
APP_KEY = os.environ.get('LB_APP_KEY', '')
ALLOWED_TOTALS = {}
for item in filter(None, os.environ.get('LB_ALLOWED_TOTALS', 'younithm:aethereal:4494').split(',')):
    try:
        s, d, n = item.strip().split(':')
        ALLOWED_TOTALS.setdefault((s, d), set()).add(int(n))
    except ValueError:
        pass
ACCEPT_FROM_MS = 0
if os.environ.get('LB_ACCEPT_FROM'):
    try:
        ACCEPT_FROM_MS = int(datetime.fromisoformat(os.environ['LB_ACCEPT_FROM']).timestamp() * 1000)
    except ValueError:
        print('LB_ACCEPT_FROM is not an ISO date, ignored', file=sys.stderr)

MAX_BODY = 4096
SIGN_WINDOW_MS = 10 * 60 * 1000
UUID_RE = re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
SLUG_RE = re.compile(r'^[a-z0-9_]{1,32}$')
CTRL_RE = re.compile(r'[\x00-\x1f\x7f​-‏‪-‮⁦-⁩]')

_db_lock = threading.RLock()  # one sqlite connection shared by the handler threads
_conn = None


def db():
    global _conn
    if _conn is None:
        _conn = sqlite3.connect(DB_PATH, check_same_thread=False, isolation_level=None)
        _conn.row_factory = sqlite3.Row
        _conn.execute('PRAGMA journal_mode=WAL')
        _conn.execute('PRAGMA synchronous=NORMAL')
        _conn.executescript('''
            CREATE TABLE IF NOT EXISTS scores (
              id          INTEGER PRIMARY KEY AUTOINCREMENT,
              song        TEXT NOT NULL,
              diff        TEXT NOT NULL,
              player_id   TEXT NOT NULL,
              nickname    TEXT NOT NULL,
              score       INTEGER NOT NULL,
              status      TEXT NOT NULL,
              perfect     INTEGER NOT NULL, great INTEGER NOT NULL, good INTEGER NOT NULL,
              bad         INTEGER NOT NULL, miss INTEGER NOT NULL, max_combo INTEGER NOT NULL,
              achieved_at INTEGER NOT NULL,
              updated_at  INTEGER NOT NULL,
              client      TEXT NOT NULL DEFAULT '',
              UNIQUE (song, diff, player_id)
            );
            CREATE INDEX IF NOT EXISTS scores_rank ON scores (song, diff, score DESC, achieved_at ASC, id ASC);
            CREATE TABLE IF NOT EXISTS nonces (nonce TEXT PRIMARY KEY, at INTEGER NOT NULL);
        ''')
    return _conn


def now_ms():
    return int(time.time() * 1000)


# ------------------------------------------------------------------ rate limiting
_rate = {}
_rate_lock = threading.Lock()


def rate_ok(key, limit, per_s):
    t = time.time()
    with _rate_lock:
        bucket = [x for x in _rate.get(key, []) if t - x < per_s]
        if len(bucket) >= limit:
            _rate[key] = bucket
            return False
        bucket.append(t)
        _rate[key] = bucket
        if len(_rate) > 20000:
            for k in list(_rate)[:5000]:
                _rate.pop(k, None)
        return True


# ------------------------------------------------------------------ validation
class BadRequest(Exception):
    def __init__(self, code, msg=''):
        super().__init__(msg or code)
        self.code = code


def clean_nickname(raw):
    name = CTRL_RE.sub('', str(raw or '')).strip()
    chars = list(name)
    if not chars:
        name = '「排位群」的群友'
    elif len(chars) > 10:
        name = ''.join(chars[:10])
    return name


def canonical(d):
    keys = ('song', 'diff', 'player_id', 'nickname', 'score', 'perfect', 'great', 'good', 'bad', 'miss',
            'max_combo', 'total', 'status', 'ts', 'nonce')
    return '|'.join(str(d.get(k, '')) for k in keys)


def validate_submission(d):
    """d: {song, diff, player_id, nickname, score, perfect, great, good, bad, miss, max_combo, total,
    status ('finish'|'clear'|'fc'|'ap'), client, ts (client ms), nonce, sig (hex HMAC-SHA256)}"""
    if not isinstance(d, dict):
        raise BadRequest('bad_json')
    song, diff = str(d.get('song', '')), str(d.get('diff', ''))
    if not SLUG_RE.match(song) or not SLUG_RE.match(diff):
        raise BadRequest('bad_chart')
    pid = str(d.get('player_id', '')).lower()
    if not UUID_RE.match(pid):
        raise BadRequest('bad_player')
    try:
        nums = {k: int(d.get(k)) for k in ('score', 'perfect', 'great', 'good', 'bad', 'miss', 'max_combo', 'total', 'ts')}
    except (TypeError, ValueError):
        raise BadRequest('bad_numbers')
    if not 0 <= nums['score'] <= 1000000:
        raise BadRequest('bad_score')
    counts = [nums[k] for k in ('perfect', 'great', 'good', 'bad', 'miss')]
    total = nums['total']
    if min(counts) < 0 or total <= 0 or sum(counts) != total:
        raise BadRequest('bad_counts')
    allowed = ALLOWED_TOTALS.get((song, diff))
    if allowed is not None and total not in allowed:
        raise BadRequest('chart_mismatch', 'client chart version differs from the server')
    ideal = (nums['perfect'] + nums['great'] * 0.8 + nums['good'] * 0.5) * 1000000.0 / total
    if abs(nums['score'] - ideal) > total + 2:
        raise BadRequest('score_mismatch')
    if not 0 <= nums['max_combo'] <= total:
        raise BadRequest('bad_combo')
    # The status is derived from the counts; the client only says whether the run ended with no life.
    if nums['perfect'] == total:
        status = 'ap'
    elif nums['good'] == 0 and nums['bad'] == 0 and nums['miss'] == 0:
        status = 'fc'
    else:
        status = 'finish' if str(d.get('status')) == 'finish' else 'clear'
    nonce = str(d.get('nonce', ''))
    if not re.match(r'^[0-9a-zA-Z_-]{8,64}$', nonce):
        raise BadRequest('bad_nonce')
    if APP_KEY:
        sig = str(d.get('sig', ''))
        expect = hmac.new(APP_KEY.encode('utf-8'), canonical(d).encode('utf-8'), hashlib.sha256).hexdigest()
        if not hmac.compare_digest(sig, expect):
            raise BadRequest('bad_signature')
        if abs(now_ms() - nums['ts']) > SIGN_WINDOW_MS:
            raise BadRequest('stale', 'device clock is off by more than 10 minutes')
    return {
        'song': song, 'diff': diff, 'player_id': pid, 'nickname': clean_nickname(d.get('nickname')),
        'score': nums['score'], 'status': status, 'perfect': counts[0], 'great': counts[1], 'good': counts[2],
        'bad': counts[3], 'miss': counts[4], 'max_combo': nums['max_combo'], 'nonce': nonce,
        'client': str(d.get('client', ''))[:32],
    }


# ------------------------------------------------------------------ queries
RANK_SQL = '''
  SELECT COUNT(*) + 1 FROM scores
  WHERE song = ? AND diff = ? AND (score > ? OR (score = ? AND achieved_at < ?)
                                   OR (score = ? AND achieved_at = ? AND id < ?))
'''


def row_out(r, rank):
    return {'rank': rank, 'nickname': r['nickname'], 'score': r['score'], 'status': r['status'],
            'achieved_at': r['achieved_at']}


def submit(s):
    t = now_ms()
    if ACCEPT_FROM_MS and t < ACCEPT_FROM_MS:
        return {'ok': True, 'accepted': False, 'reason': 'not_open'}
    c = db()
    with _db_lock:
        c.execute('DELETE FROM nonces WHERE at < ?', (t - SIGN_WINDOW_MS * 2,))
        try:
            c.execute('INSERT INTO nonces (nonce, at) VALUES (?, ?)', (s['nonce'], t))
        except sqlite3.IntegrityError:
            raise BadRequest('replay')
        c.execute('BEGIN IMMEDIATE')
        try:
            cur = c.execute('SELECT id, score FROM scores WHERE song = ? AND diff = ? AND player_id = ?',
                            (s['song'], s['diff'], s['player_id'])).fetchone()
            improved = False
            if cur is None:
                c.execute('''INSERT INTO scores (song, diff, player_id, nickname, score, status, perfect, great, good,
                             bad, miss, max_combo, achieved_at, updated_at, client)
                             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                          (s['song'], s['diff'], s['player_id'], s['nickname'], s['score'], s['status'], s['perfect'],
                           s['great'], s['good'], s['bad'], s['miss'], s['max_combo'], t, t, s['client']))
                improved = True
            elif s['score'] > cur[1]:
                c.execute('''UPDATE scores SET nickname = ?, score = ?, status = ?, perfect = ?, great = ?, good = ?,
                             bad = ?, miss = ?, max_combo = ?, achieved_at = ?, updated_at = ?, client = ? WHERE id = ?''',
                          (s['nickname'], s['score'], s['status'], s['perfect'], s['great'], s['good'], s['bad'],
                           s['miss'], s['max_combo'], t, t, s['client'], cur[0]))
                improved = True
            else:
                # same or lower score: the earlier achievement stands; only the nickname follows the player
                c.execute('UPDATE scores SET nickname = ?, updated_at = ? WHERE id = ?', (s['nickname'], t, cur[0]))
            c.execute('COMMIT')
        except Exception:
            c.execute('ROLLBACK')
            raise
    me = my_rank(s['song'], s['diff'], s['player_id'], 0)
    return {'ok': True, 'accepted': True, 'improved': improved, 'rank': me.get('rank'), 'total': me.get('total')}


def leaderboard(song, diff, offset, limit):
    with _db_lock:
        return _leaderboard(song, diff, offset, limit)


def _leaderboard(song, diff, offset, limit):
    c = db()
    total = c.execute('SELECT COUNT(*) FROM scores WHERE song = ? AND diff = ?', (song, diff)).fetchone()[0]
    rows = c.execute('''SELECT * FROM scores WHERE song = ? AND diff = ?
                        ORDER BY score DESC, achieved_at ASC, id ASC LIMIT ? OFFSET ?''',
                     (song, diff, limit, offset)).fetchall()
    return {'ok': True, 'total': total, 'offset': offset,
            'entries': [row_out(r, offset + i + 1) for i, r in enumerate(rows)]}


def my_rank(song, diff, pid, around):
    with _db_lock:
        return _my_rank(song, diff, pid, around)


def _my_rank(song, diff, pid, around):
    c = db()
    total = c.execute('SELECT COUNT(*) FROM scores WHERE song = ? AND diff = ?', (song, diff)).fetchone()[0]
    me = c.execute('SELECT * FROM scores WHERE song = ? AND diff = ? AND player_id = ?', (song, diff, pid)).fetchone()
    if me is None:
        return {'ok': True, 'total': total, 'rank': None, 'entries': []}
    rank = c.execute(RANK_SQL, (song, diff, me['score'], me['score'], me['achieved_at'], me['score'],
                                me['achieved_at'], me['id'])).fetchone()[0]
    start = max(1, rank - around)
    rows = c.execute('''SELECT * FROM scores WHERE song = ? AND diff = ?
                        ORDER BY score DESC, achieved_at ASC, id ASC LIMIT ? OFFSET ?''',
                     (song, diff, around * 2 + 1, start - 1)).fetchall()
    entries = []
    for i, r in enumerate(rows):
        e = row_out(r, start + i)
        e['me'] = r['player_id'] == pid
        entries.append(e)
    return {'ok': True, 'total': total, 'rank': rank, 'entries': entries}


# ------------------------------------------------------------------ HTTP
class Handler(BaseHTTPRequestHandler):
    server_version = 'rank-finale-lb/1'
    protocol_version = 'HTTP/1.1'

    def log_message(self, fmt, *args):
        sys.stderr.write('%s %s\n' % (self.client_ip(), fmt % args))

    def client_ip(self):
        fwd = self.headers.get('X-Forwarded-For', '')
        return fwd.split(',')[0].strip() if fwd else self.client_address[0]

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Max-Age', '86400')
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_json(204, {})

    def chart_args(self, q):
        song = q.get('song', ['younithm'])[0]
        diff = q.get('diff', ['aethereal'])[0]
        if not SLUG_RE.match(song) or not SLUG_RE.match(diff):
            raise BadRequest('bad_chart')
        return song, diff

    def do_GET(self):
        try:
            u = urlparse(self.path)
            q = parse_qs(u.query)
            if not rate_ok('g:' + self.client_ip(), 600, 60):
                return self.send_json(429, {'ok': False, 'error': 'rate_limited'})
            if u.path == '/api/v1/health':
                return self.send_json(200, {'ok': True, 'time': now_ms()})
            if u.path == '/api/v1/leaderboard':
                song, diff = self.chart_args(q)
                offset = max(0, min(100000, int(q.get('offset', ['0'])[0])))
                limit = max(1, min(100, int(q.get('limit', ['50'])[0])))
                return self.send_json(200, leaderboard(song, diff, offset, limit))
            if u.path == '/api/v1/leaderboard/me':
                song, diff = self.chart_args(q)
                pid = q.get('player_id', [''])[0].lower()
                if not UUID_RE.match(pid):
                    raise BadRequest('bad_player')
                around = max(0, min(5, int(q.get('around', ['2'])[0])))
                return self.send_json(200, my_rank(song, diff, pid, around))
            return self.send_json(404, {'ok': False, 'error': 'not_found'})
        except BadRequest as e:
            return self.send_json(400, {'ok': False, 'error': e.code})
        except ValueError:
            return self.send_json(400, {'ok': False, 'error': 'bad_query'})
        except Exception as e:  # pragma: no cover
            sys.stderr.write('GET error: %r\n' % (e,))
            return self.send_json(500, {'ok': False, 'error': 'server'})

    def do_POST(self):
        try:
            # Read the body before any early answer: on a keep-alive connection unread bytes would be
            # parsed as the next request.
            try:
                length = int(self.headers.get('Content-Length') or 0)
            except ValueError:
                length = -1
            if length <= 0 or length > MAX_BODY:
                self.close_connection = True
                raise BadRequest('bad_length')
            raw = self.rfile.read(length)
            if urlparse(self.path).path != '/api/v1/scores':
                return self.send_json(404, {'ok': False, 'error': 'not_found'})
            # generous per address: players behind one carrier NAT share it
            if not rate_ok('p:' + self.client_ip(), 120, 60):
                return self.send_json(429, {'ok': False, 'error': 'rate_limited'})
            data = json.loads(raw.decode('utf-8'))
            s = validate_submission(data)
            if not rate_ok('u:' + s['player_id'], 6, 60):
                return self.send_json(429, {'ok': False, 'error': 'rate_limited'})
            return self.send_json(200, submit(s))
        except BadRequest as e:
            return self.send_json(400, {'ok': False, 'error': e.code})
        except (ValueError, UnicodeDecodeError):
            return self.send_json(400, {'ok': False, 'error': 'bad_json'})
        except Exception as e:  # pragma: no cover
            sys.stderr.write('POST error: %r\n' % (e,))
            return self.send_json(500, {'ok': False, 'error': 'server'})


class Server(ThreadingMixIn, HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main(argv):
    if '--reset' in argv:
        db().execute('DELETE FROM scores')
        print('all scores removed')
        return 0
    if '--remove' in argv:
        pid = argv[argv.index('--remove') + 1].lower()
        n = db().execute('DELETE FROM scores WHERE player_id = ?', (pid,)).rowcount
        print('removed %d row(s)' % n)
        return 0
    if '--top' in argv:
        n = int(argv[argv.index('--top') + 1]) if len(argv) > argv.index('--top') + 1 else 20
        for e in leaderboard('younithm', 'aethereal', 0, n)['entries']:
            print('%5d  %07d  %-3s  %s' % (e['rank'], e['score'], e['status'], e['nickname']))
        return 0
    if not APP_KEY:
        print('warning: LB_APP_KEY is empty, submissions are not signature-checked', file=sys.stderr)
    db()
    srv = Server((HOST, PORT), Handler)
    print('leaderboard listening on %s:%d (db %s)' % (HOST, PORT, DB_PATH), file=sys.stderr)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
