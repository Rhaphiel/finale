#!/usr/bin/env python3
"""MikuMikuWorld chart (.sus / .mmws / .mmwz) -> rank-finale 12K chart JSON.

Usage:
  python scripts/sus_to_chart.py <chart.mmwz|.mmws|.sus> app/src/main/assets/charts/younithm.js [--sv-from chart.sus]
  python scripts/sus_to_chart.py <chart> --dump          # print a summary only

Only the note data of the target JS difficulty is rewritten; every other field already in the JS
(title, jacket, colours, previewMs, audioLeadInMs, ...) is kept.

  --sv-from X.sus   take the hi-speed (#TIL / #HISPEED) from X.sus instead of from the chart itself
                    (MMW 4 .mmwz files saved by the newer editor carry no hi-speed events).
  --diff KEY        difficulty key in the JS (default: the song's defaultDiff)

Timing model (identical to the build the game shipped with up to v43):
  chart_ms = editor_ms + LEAD_MS  (LEAD_MS = 1500); audioLeadInMs stays as it is in the JS (1450).

Output note format (read by app.js unpack12kNotes):
  tap/flick  {"t":"n","l":lane,"w":w,"a":ms,"c":1?,"k":"u|l|r"?}
  trace      {"t":"f", ...same...}
  slide      {"t":"s","a":ms,"e":ms,"l","w","p":[[ms,lane,w,ease]...],
              "c":1? critical head, "ht":1? trace head, "hh":1? hidden head (no head note),
              "tt":1? trace tail, "tc":1? critical tail, "tf":"u|l|r"? flick tail, "he":1? hidden tail}
  guide      {"a","e","p","c":1?}
  "sv": [[chart_ms, speed], ...]   hi-speed (scroll speed) changes
"""
import io
import json
import re
import struct
import sys
import zipfile
from collections import defaultdict
from fractions import Fraction

LEAD_MS = 1500.0
TPB = 480  # ticks per beat (MMW)
EASE = {0: 'l', 1: 'i', 2: 'o'}
FLICK = {0: '', 1: 'u', 2: 'l', 3: 'r'}


# ---------------------------------------------------------------- tempo / timing
class Timeline:
    def __init__(self, tempos, measure_beats=None):
        # tempos: [(tick, bpm)], measure_beats: {measure: beats} (sus only, for measure->tick)
        self.tempos = sorted(tempos) or [(0, 120.0)]
        if self.tempos[0][0] != 0:
            self.tempos.insert(0, (0, self.tempos[0][1]))
        self.measure_beats = measure_beats or {0: Fraction(4)}

    def ms(self, tick):
        tick = Fraction(tick)
        out = 0.0
        for i, (t0, bpm) in enumerate(self.tempos):
            t1 = self.tempos[i + 1][0] if i + 1 < len(self.tempos) else None
            if t1 is not None and tick >= t1:
                out += float(Fraction(t1 - t0) / TPB) * 60000.0 / bpm
                continue
            out += float((tick - t0) / TPB) * 60000.0 / bpm
            break
        return out

    def chart_ms(self, tick):
        return round(self.ms(tick) + LEAD_MS, 2)

    def measure_tick(self, measure):
        beats = Fraction(0)
        for i in range(measure):
            beats += self.mbeats(i)
        return beats * TPB

    def mbeats(self, m):
        best = max(k for k in self.measure_beats if k <= m)
        return self.measure_beats[best]


# ---------------------------------------------------------------- generic score model
# tap:  dict(tick, lane, w, flick, critical, trace)
# hold: dict(guide, hidden_start, hidden_end, start=dict(tick,lane,w,critical,trace,ease),
#            steps=[dict(tick,lane,w,type,ease)], end=dict(tick,lane,w,flick,critical,trace))
#       step type: 0 visible, 1 hidden, 2 skip

def read_mmws_bytes(b):
    if b[:4] != b'MMWS':
        raise ValueError('not an MMWS file')
    ver = struct.unpack_from('<i', b, 5)[0]
    offs = struct.unpack_from('<4i', b, 9)
    extra = 4 if ver >= 5 else 0  # MMW 4.x stores one more float per note

    def ints(p, n):
        return list(struct.unpack_from('<%di' % n, b, p)), p + 4 * n

    p = offs[1]
    (n,), p = ints(p, 1)
    p += 12 * n  # time signatures (measure, num, den)
    (n,), p = ints(p, 1)
    tempos = []
    for _ in range(n):
        t = struct.unpack_from('<i', b, p)[0]
        bpm = struct.unpack_from('<f', b, p + 4)[0]
        tempos.append((t, float(bpm)))
        p += 8
    (n,), p = ints(p, 1)
    hispeeds = []
    for _ in range(n):
        t = struct.unpack_from('<i', b, p)[0]
        sp = struct.unpack_from('<f', b, p + 4)[0]
        hispeeds.append((t, round(float(sp), 6)))
        p += 8

    p = offs[2]
    (n,), p = ints(p, 1)
    taps = []
    for _ in range(n):
        v, p = ints(p, 5)
        p += extra
        taps.append(dict(tick=v[0], lane=v[1], w=v[2], flick=FLICK.get(v[3], 'u'),
                         critical=bool(v[4] & 1), trace=bool(v[4] & 2)))
    p = offs[3]
    (n,), p = ints(p, 1)
    holds = []
    for _ in range(n):
        (hf,), p = ints(p, 1)
        st, p = ints(p, 4)
        p += extra
        (ease,), p = ints(p, 1)
        (sc,), p = ints(p, 1)
        steps = []
        for _ in range(sc):
            v, p = ints(p, 4)
            p += extra
            t2, p = ints(p, 2)
            steps.append(dict(tick=v[0], lane=v[1], w=v[2], type=t2[0], ease=EASE.get(t2[1], 'l')))
        en, p = ints(p, 5)
        p += extra
        holds.append(dict(
            guide=bool(hf & 4), hidden_start=bool(hf & 1), hidden_end=bool(hf & 2),
            start=dict(tick=st[0], lane=st[1], w=st[2], critical=bool(st[3] & 1), trace=bool(st[3] & 2),
                       ease=EASE.get(ease, 'l')),
            steps=steps,
            end=dict(tick=en[0], lane=en[1], w=en[2], flick=FLICK.get(en[3], 'u'),
                     critical=bool(en[4] & 1), trace=bool(en[4] & 2))))
    if p != len(b):
        raise ValueError(f'MMWS v{ver}: parsed {p} of {len(b)} bytes - unknown layout')
    return dict(version=ver, timeline=Timeline(tempos), hispeeds=hispeeds, taps=taps, holds=holds)


def read_mmws(path):
    if path.lower().endswith('.mmwz'):
        with zipfile.ZipFile(path) as z:
            return read_mmws_bytes(z.read('score.mmws'))
    return read_mmws_bytes(open(path, 'rb').read())


def read_sus(path):
    text = open(path, encoding='utf-8-sig').read()
    measure_beats = {0: Fraction(4)}
    bpm_defs, til_defs, raw = {}, {}, []
    hispeed = None
    for line in text.splitlines():
        line = line.strip()
        m = re.match(r'#(\d{3})([0-9a-zA-Z]{2,3}):\s*(\S*)', line)
        if m:
            mea, ch, data = int(m.group(1)), m.group(2).lower(), m.group(3)
            if ch == '02':
                measure_beats[mea] = Fraction(data)
            else:
                raw.append((mea, ch, data))
            continue
        m = re.match(r'#BPM([0-9a-zA-Z]{2}):\s*([\d.]+)', line)
        if m:
            bpm_defs[m.group(1).lower()] = float(m.group(2))
            continue
        m = re.match(r'#TIL([0-9a-zA-Z]{2}):\s*"(.*)"', line)
        if m:
            til_defs[m.group(1).lower()] = [
                (int(a), int(b_), float(c)) for a, b_, c in re.findall(r"(\d+)'(\d+):(-?[\d.]+)", m.group(2))]
            continue
        m = re.match(r'#HISPEED\s+([0-9a-zA-Z]{2})', line)
        if m:
            hispeed = m.group(1).lower()
    tl = Timeline([], measure_beats)

    def at(mea, i, n):
        return tl.measure_tick(mea) + tl.mbeats(mea) * TPB * Fraction(i, n)

    tempos = []
    for mea, ch, data in raw:
        if ch == '08':
            n = len(data) // 2
            for i in range(n):
                ref = data[2 * i:2 * i + 2].lower()
                if ref != '00':
                    tempos.append((at(mea, i, n), bpm_defs[ref]))
    tl.tempos = sorted(tempos) or [(0, next(iter(bpm_defs.values()), 120.0))]
    if tl.tempos[0][0] != 0:
        tl.tempos.insert(0, (0, tl.tempos[0][1]))

    def notes(prefix, chlen):
        out = []
        for mea, ch, data in raw:
            if ch[0] != prefix or len(ch) != chlen or ch == '08':
                continue
            n = len(data) // 2
            for i in range(n):
                t, w = data[2 * i], data[2 * i + 1]
                if t != '0':
                    out.append((at(mea, i, n), int(ch[1], 36), int(w, 36), int(t, 36), ch[2] if chlen == 3 else ''))
        return out

    taps, airs = notes('1', 2), notes('5', 2)
    tap_at, air_at = defaultdict(list), defaultdict(list)
    for tk, ln, w, t, _ in taps:
        tap_at[(tk, ln, w)].append(t)
    for tk, ln, w, t, _ in airs:
        air_at[(tk, ln, w)].append(t)

    def flick(k):
        for a in air_at.get(k, []):
            if a in (1, 3, 4):
                return {1: 'u', 3: 'l', 4: 'r'}[a]
        return ''

    def ease(k):
        for a in air_at.get(k, []):
            if a == 2:
                return 'i'
            if a in (5, 6):
                return 'o'
        return 'l'

    def paths(raw_steps):
        by_chan = defaultdict(list)
        for tk, ln, w, t, chan in raw_steps:
            by_chan[chan].append((tk, ln, w, t))
        out = []
        for steps in by_chan.values():
            steps.sort(key=lambda s: (s[0], 0 if s[3] == 2 else 1))
            cur = None
            for st in steps:
                if st[3] == 1:
                    cur = [st]
                elif cur is not None:
                    cur.append(st)
                    if st[3] == 2:
                        out.append(cur)
                        cur = None
        return out

    used = set()
    holds = []
    for kind, steps_raw in (('slide', notes('3', 3)), ('guide', notes('9', 3))):
        for path in paths(steps_raw):
            s, e = path[0], path[-1]
            sk, ek = s[:3], e[:3]
            stt, ett = tap_at.get(sk, []), tap_at.get(ek, [])
            if kind == 'slide':
                used.add(sk)
                used.add(ek)
            mids = []
            for tk, ln, w, t in path[1:-1]:
                if kind == 'slide' and t in (3, 5):
                    used.add((tk, ln, w))
                mids.append(dict(tick=tk, lane=ln - 2, w=w, type=0 if t == 3 else 1, ease=ease((tk, ln, w))))
            holds.append(dict(
                guide=kind == 'guide', hidden_start=any(t in (3, 7) for t in stt) and not any(t in (1, 2, 5, 6) for t in stt),
                hidden_end=any(t in (3, 7) for t in ett) and not any(t in (1, 2, 5, 6) for t in ett),
                start=dict(tick=s[0], lane=s[1] - 2, w=s[2], critical=any(t in (2, 6) for t in stt),
                           trace=any(t in (5, 6) for t in stt), ease=ease(sk)),
                steps=mids,
                end=dict(tick=e[0], lane=e[1] - 2, w=e[2], flick=flick(ek) if kind == 'slide' else '',
                         critical=any(t in (2, 6) for t in ett), trace=any(t in (5, 6) for t in ett))))
    out_taps = []
    for tk, ln, w, t, _ in taps:
        k = (tk, ln, w)
        if k in used or ln < 2 or ln > 13 or t in (3, 4, 7, 8):
            continue
        out_taps.append(dict(tick=tk, lane=ln - 2, w=w, flick=flick(k), critical=t in (2, 6), trace=t in (5, 6)))
    his = []
    if hispeed and hispeed in til_defs:
        for mea, tick, sp in til_defs[hispeed]:
            his.append((tl.measure_tick(mea) + tick, sp))
    return dict(version='sus', timeline=tl, hispeeds=his, taps=out_taps, holds=holds)


# ---------------------------------------------------------------- emit
def dedupe_taps(score):
    """Drop taps stacked exactly on top of another one (same tick, lane, width and kind): they draw as one
    note, so the player can only ever answer one of them and the other is a guaranteed MISS."""
    seen, out, dropped = set(), [], []
    for t in score['taps']:
        k = (t['tick'], t['lane'], t['w'], t['flick'], t['critical'], t['trace'])
        if k in seen:
            dropped.append(t)
            continue
        seen.add(k)
        out.append(t)
    score['taps'] = out
    return dropped


def ease_val(t, ease):
    c = 0.0 if t <= 0.0 else (1.0 if t >= 1.0 else t)
    if ease == 'i':
        return c * c
    if ease == 'o':
        return 1.0 - (1.0 - c) * (1.0 - c)
    return c


def sample_curve(curve_pts, tick):
    # curve_pts: [(tick, lane, w, ease), ...]
    if not curve_pts or tick <= curve_pts[0][0]:
        return curve_pts[0][1], curve_pts[0][2]
    if tick >= curve_pts[-1][0]:
        return curve_pts[-1][1], curve_pts[-1][2]
    for i in range(len(curve_pts) - 1):
        t0, l0, w0, e0 = curve_pts[i]
        t1, l1, w1, _ = curve_pts[i + 1]
        if t0 <= tick <= t1:
            span = max(1e-6, t1 - t0)
            u = ease_val((tick - t0) / span, e0)
            return round(l0 + (l1 - l0) * u, 3), round(w0 + (w1 - w0) * u, 3)
    return curve_pts[-1][1], curve_pts[-1][2]


def build(score):
    tl = score['timeline']
    notes, guides = [], []
    for t in score['taps']:
        n = {'t': 'f' if t['trace'] else 'n', 'l': t['lane'], 'w': t['w'], 'a': tl.chart_ms(t['tick'])}
        if t['critical']:
            n['c'] = 1
        if t['flick']:
            n['k'] = t['flick']
        notes.append(n)
    for h in score['holds']:
        s, e = h['start'], h['end']
        # Per MikuMikuWorld PreviewData.cpp:239: Skip steps (type==2) do NOT bend the curve;
        # Normal (0) and Hidden (1) steps define curve control points.
        raw_curve = [(s['tick'], s['lane'], s['w'], s['ease'])]
        for m in h['steps']:
            if m['type'] != 2:
                raw_curve.append((m['tick'], m['lane'], m['w'], m['ease']))
        raw_curve.append((e['tick'], e['lane'], e['w'], 'l'))
        raw_curve.sort(key=lambda p: p[0])
        pts = [[tl.chart_ms(t_), l_, w_, ea_] for (t_, l_, w_, ea_) in raw_curve]
        if h['guide']:
            g = {'a': pts[0][0], 'e': pts[-1][0], 'p': pts}
            if s['critical']:
                g['c'] = 1
            guides.append(g)
            continue

        # Build exact PJSK ticks: visible crystal diamonds for Normal(0) & Skip(2) steps,
        # plus invisible half-beat (TPB//2 = 240 tick) TransientHiddenTickNote combo ticks.
        crit_flag = 1 if s['critical'] else 0
        vis_tick_set = set()
        ticks = []
        for m in h['steps']:
            if m['type'] in (0, 2) and s['tick'] < m['tick'] < e['tick']:
                vis_tick_set.add(m['tick'])
                if m['type'] == 2:
                    tlane, tw = sample_curve(raw_curve, m['tick'])
                else:
                    tlane, tw = m['lane'], m['w']
                ticks.append([tl.chart_ms(m['tick']), tlane, tw, 1, crit_flag])
        half_beat = TPB // 2  # 240 ticks
        first_hb = ((int(s['tick']) // half_beat) + 1) * half_beat
        cur_hb = first_hb
        while cur_hb < e['tick']:
            if cur_hb not in vis_tick_set:
                tlane, tw = sample_curve(raw_curve, cur_hb)
                ticks.append([tl.chart_ms(cur_hb), tlane, tw, 0, crit_flag])
            cur_hb += half_beat
        ticks.sort(key=lambda tk: tk[0])

        n = {'t': 's', 'a': pts[0][0], 'e': pts[-1][0], 'l': s['lane'], 'w': s['w'], 'p': pts, 'tk': ticks}
        if s['critical']:
            n['c'] = 1
        if s['trace']:
            n['ht'] = 1
        if h['hidden_start']:
            n['hh'] = 1
        if e['trace']:
            n['tt'] = 1
        if e['critical']:
            n['tc'] = 1
        if e['flick']:
            n['tf'] = e['flick']
        if h['hidden_end']:
            n['he'] = 1
        notes.append(n)
    notes.sort(key=lambda n: (n['a'], n['l'], n['t']))
    guides.sort(key=lambda g: (g['a'], g['p'][0][1]))
    return notes, guides


def sv_list(score):
    tl = score['timeline']
    pts = []
    for tick, sp in score['hispeeds']:
        pts.append([0.0 if tick == 0 else tl.chart_ms(tick), float(sp)])
    pts.sort(key=lambda p: p[0])
    if not pts or pts[0][0] > 0:
        pts.insert(0, [0.0, 1.0])
    merged = []
    for p in pts:
        if merged and abs(merged[-1][0] - p[0]) < 1e-6:
            merged[-1] = p
        else:
            merged.append(p)
    return merged


def read_any(path):
    return read_sus(path) if path.lower().endswith('.sus') else read_mmws(path)


def main(argv):
    args = argv[1:]
    if len(args) < 2:
        print(__doc__)
        return 2
    src, dst = args[0], args[1]
    sv_from = args[args.index('--sv-from') + 1] if '--sv-from' in args else None
    diff_key = args[args.index('--diff') + 1] if '--diff' in args else None
    score = read_any(src)
    for t in dedupe_taps(score):
        tpm = 4 * TPB
        print(f'warning: duplicate note removed at measure {t["tick"] // tpm} tick {t["tick"] % tpm} '
              f'lane {t["lane"]} width {t["w"]} ({score["timeline"].chart_ms(t["tick"]):.0f} ms)', file=sys.stderr)
    notes, guides = build(score)
    sv = sv_list(read_any(sv_from) if sv_from else score)
    bpm = float(score['timeline'].tempos[0][1])
    if dst == '--dump':
        print(json.dumps({'source': score['version'], 'sv': sv, 'notes': len(notes), 'guides': len(guides),
                          'bpm': bpm}, ensure_ascii=False))
        return 0
    js = open(dst, encoding='utf-8').read()
    m = re.search(r'window\.BUNDLED_SONGS\.push\((.*)\);\s*$', js, re.S)
    data = json.loads(m.group(1))
    dk = diff_key or data.get('defaultDiff') or next(iter(data['difficulties']))
    d = data['difficulties'][dk]
    d['bpm'] = bpm
    d['beatMs'] = round(60000.0 / bpm, 3)
    d['sv'] = sv
    d['notes'] = notes
    d['guides'] = guides
    out = 'window.BUNDLED_SONGS = window.BUNDLED_SONGS || [];\nwindow.BUNDLED_SONGS.push(' + \
        json.dumps(data, ensure_ascii=False, separators=(',', ':')) + ');\n'
    with open(dst, 'w', encoding='utf-8', newline='\n') as f:
        f.write(out)
    print(f'{dst}: {len(notes)} notes, {len(guides)} guides, sv={sv}')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
