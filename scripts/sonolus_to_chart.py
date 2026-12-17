#!/usr/bin/env python3
"""Sonolus LevelData (.json / .json.gz) -> rank-finale 12K chart JS.

Usage:
  python scripts/sonolus_to_chart.py D:\\finale\\YOUNITHM.json.gz app/src/main/assets/charts/younithm.js
  python scripts/sonolus_to_chart.py D:\\finale\\YOUNITHM.json.gz --dump

Preserves every metadata field (title, jacket, audioUrl, previewMs, audioLeadInMs, ...)
in the target JS file and rewrites only the difficulty's bpm, beatMs, sv, notes, guides.
"""
import gzip
import json
import sys
from collections import defaultdict

LEAD_MS = 1500.0
EASE_MAP = {1: 'l', 2: 'i', 3: 'o', 4: 'io', 5: 'oi'}
DIR_MAP = {0: 'u', 1: 'l', 2: 'r'}

SINGLE_ARCHS = {
    'NormalTapNote':        ('n', 0, ''),
    'CriticalTapNote':      ('n', 1, ''),
    'NormalFlickNote':      ('n', 0, 'f'),
    'CriticalFlickNote':    ('n', 1, 'f'),
    'NormalTraceNote':      ('f', 0, ''),
    'CriticalTraceNote':    ('f', 1, ''),
    'NormalTraceFlickNote': ('f', 0, 'f'),
    'CriticalTraceFlickNote': ('f', 1, 'f'),
}

HEAD_ARCHS = {
    'NormalHeadTapNote':     (0, 0, 0),  # (crit, headTrace, hiddenHead)
    'CriticalHeadTapNote':   (1, 0, 0),
    'NormalHeadTraceNote':   (0, 1, 0),
    'CriticalHeadTraceNote': (1, 1, 0),
    'AnchorNote':            (0, 0, 1),
}

TAIL_ARCHS = {
    'NormalTailReleaseNote':      (0, 0, 0, ''),  # (tailCrit, tailTrace, hiddenTail, flickMode)
    'CriticalTailReleaseNote':    (1, 0, 0, ''),
    'NormalTailTraceNote':        (0, 1, 0, ''),
    'CriticalTailTraceNote':      (1, 1, 0, ''),
    'NormalTailFlickNote':        (0, 0, 0, 'f'),
    'CriticalTailFlickNote':      (1, 0, 0, 'f'),
    'NormalTailTraceFlickNote':   (0, 1, 0, 'f'),
    'CriticalTailTraceFlickNote': (1, 1, 0, 'f'),
    'AnchorNote':                 (0, 0, 1, ''),
}


def gv(entity, name, default=None):
    for item in entity.get('data', []):
        if item.get('name') == name:
            return item.get('value', item.get('ref', default))
    return default


def ease_val(t, ease):
    c = 0.0 if t <= 0.0 else (1.0 if t >= 1.0 else t)
    if ease == 'i':
        return c * c
    if ease == 'o':
        return 1.0 - (1.0 - c) * (1.0 - c)
    if ease == 'io':
        return 2.0 * c * c if c < 0.5 else 1.0 - 2.0 * (1.0 - c) * (1.0 - c)
    if ease == 'oi':
        return 0.5 * (1.0 - (1.0 - 2.0 * c) ** 2) if c < 0.5 else 0.5 + 0.5 * ((2.0 * c - 1.0) ** 2)
    return c


class BpmTimeline:
    def __init__(self, bpm_changes):
        pts = sorted(bpm_changes) or [(0.0, 120.0)]
        if pts[0][0] > 0.0:
            pts.insert(0, (0.0, pts[0][1]))
        self.pts = pts

    def ms(self, beat):
        out = 0.0
        for i, (b0, bpm) in enumerate(self.pts):
            b1 = self.pts[i + 1][0] if i + 1 < len(self.pts) else None
            if b1 is not None and beat >= b1:
                out += (b1 - b0) * 60000.0 / bpm
            else:
                out += (beat - b0) * 60000.0 / bpm
                break
        return out

    def chart_ms(self, beat):
        return round(self.ms(beat) + LEAD_MS, 2)


def lane_width(entity):
    lane = float(gv(entity, 'lane', 0.0))
    size = float(gv(entity, 'size', 0.5))
    left = round((lane - size) + 6.0, 4)
    width = round(size * 2.0, 4)
    if abs(left - round(left)) < 1e-3:
        left = int(round(left))
    if abs(width - round(width)) < 1e-3:
        width = int(round(width))
    return left, width


def load_sonolus(path):
    if path.endswith('.gz'):
        with gzip.open(path, 'rt', encoding='utf-8') as f:
            return json.load(f)
    with open(path, 'r', encoding='utf-8') as f:
        return json.load(f)


def convert_sonolus(data):
    ents = data['entities']
    by_name = {e['name']: e for e in ents if 'name' in e}

    # 1. BPM timeline
    bpm_changes = []
    for e in ents:
        if e['archetype'] == '#BPM_CHANGE':
            bpm_changes.append((float(gv(e, '#BEAT', 0.0)), float(gv(e, '#BPM', 120.0))))
    tl = BpmTimeline(bpm_changes)
    base_bpm = tl.pts[0][1]
    beat_ms = round(60000.0 / base_bpm, 3)

    # 2. Timescale (SV) changes
    tsc_raw = []
    for e in ents:
        if e['archetype'] == '#TIMESCALE_CHANGE':
            b = float(gv(e, '#BEAT', 0.0))
            s = float(gv(e, '#TIMESCALE', 1.0))
            tsc_raw.append((b, s))
    tsc_raw.sort(key=lambda x: x[0])
    sv = []
    if tsc_raw and tsc_raw[0][0] <= 0.0001:
        sv.append([0.0, round(tsc_raw[0][1], 4)])
        for b, s in tsc_raw[1:]:
            sv.append([tl.chart_ms(b), round(s, 4)])
    else:
        sv.append([0.0, 1.0])
        for b, s in tsc_raw:
            sv.append([tl.chart_ms(b), round(s, 4)])

    # 3. Single notes
    notes = []
    for e in ents:
        arch = e['archetype']
        if arch in SINGLE_ARCHS:
            t_code, crit, flick_mode = SINGLE_ARCHS[arch]
            left, width = lane_width(e)
            ms = tl.chart_ms(float(gv(e, '#BEAT', 0.0)))
            obj = {'t': t_code, 'l': left, 'w': width, 'a': ms}
            if crit:
                obj['c'] = 1
            if flick_mode == 'f':
                d_val = int(gv(e, 'direction', 0))
                obj['k'] = DIR_MAP.get(d_val, 'u')
            notes.append(obj)

    # 4. Connectors -> Active holds & Guides
    active_conns = defaultdict(list)  # activeHead_ref -> [conn_entity, ...]
    guide_conns = []
    edge_to_active_head = {}  # (head_ref, tail_ref) -> activeHead_ref
    node_to_active_head = {}  # node_ref -> activeHead_ref

    for e in ents:
        if e['archetype'] != 'Connector':
            continue
        h_ref = gv(e, 'head')
        t_ref = gv(e, 'tail')
        sh_ref = gv(e, 'segmentHead')
        ah_ref = gv(e, 'activeHead')
        sh = by_name[sh_ref]
        kind = int(gv(sh, 'segmentKind', 1))
        if kind in (1, 2):
            active_conns[ah_ref].append(e)
            edge_to_active_head[(h_ref, t_ref)] = ah_ref
            node_to_active_head[h_ref] = ah_ref
            node_to_active_head[t_ref] = ah_ref
        else:
            guide_conns.append(e)

    # Map every tick (NormalTickNote, CriticalTickNote, TransientHiddenTickNote) to its activeHead
    ticks_by_ah = defaultdict(list)
    orphan_ticks = 0
    for e in ents:
        arch = e['archetype']
        if arch not in ('NormalTickNote', 'CriticalTickNote', 'TransientHiddenTickNote'):
            continue
        ah_attach = gv(e, 'attachHead')
        at_attach = gv(e, 'attachTail')
        owner = None
        if ah_attach and at_attach and (ah_attach, at_attach) in edge_to_active_head:
            owner = edge_to_active_head[(ah_attach, at_attach)]
        elif ah_attach and ah_attach in node_to_active_head:
            owner = node_to_active_head[ah_attach]
        elif at_attach and at_attach in node_to_active_head:
            owner = node_to_active_head[at_attach]
        elif e.get('name') in node_to_active_head:
            owner = node_to_active_head[e['name']]
        if owner is None:
            orphan_ticks += 1
            continue
        ticks_by_ah[owner].append(e)

    # Build active hold notes
    for ah_ref, clist in active_conns.items():
        # Order chain from head -> tail using connector edges
        next_map = {}
        conn_by_head = {}
        active_tail_ref = None
        any_crit_seg = False
        for c in clist:
            h_ref = gv(c, 'head')
            t_ref = gv(c, 'tail')
            sh = by_name[gv(c, 'segmentHead')]
            if int(gv(sh, 'segmentKind', 1)) == 2:
                any_crit_seg = True
            next_map[h_ref] = t_ref
            conn_by_head[h_ref] = c
            if gv(c, 'activeTail'):
                active_tail_ref = gv(c, 'activeTail')

        # Walk chain starting from ah_ref
        chain_refs = [ah_ref]
        seen = {ah_ref}
        cur = ah_ref
        while cur in next_map and next_map[cur] not in seen:
            nxt = next_map[cur]
            chain_refs.append(nxt)
            seen.add(nxt)
            cur = nxt
        tail_ref = active_tail_ref or chain_refs[-1]
        if tail_ref not in seen:
            chain_refs.append(tail_ref)

        head_ent = by_name[ah_ref]
        tail_ent = by_name[tail_ref]

        # Build points [[ms, lane, w, ease], ...]
        pts = []
        for idx, ref in enumerate(chain_refs):
            ent = by_name[ref]
            ms = tl.chart_ms(float(gv(ent, '#BEAT', 0.0)))
            left, width = lane_width(ent)
            ease_num = int(gv(ent, 'connectorEase', 1))
            ease_code = EASE_MAP.get(ease_num, 'l')
            pts.append([ms, left, width, ease_code])
        pts.sort(key=lambda p: p[0])

        h_crit, h_trace, h_hidden = HEAD_ARCHS.get(head_ent['archetype'], (0, 0, 1))
        if h_hidden and any_crit_seg:
            h_crit = 1
        t_crit, t_trace, t_hidden, t_flick_mode = TAIL_ARCHS.get(tail_ent['archetype'], (0, 0, 1, ''))

        # Build explicit ticks [[ms, lane, w, visible, critical], ...]
        tick_list = []
        for tk in ticks_by_ah.get(ah_ref, []):
            t_beat = float(gv(tk, '#BEAT', 0.0))
            t_ms = tl.chart_ms(t_beat)
            is_vis = 1 if tk['archetype'] in ('NormalTickNote', 'CriticalTickNote') else 0
            is_crit = 1 if tk['archetype'] == 'CriticalTickNote' else (1 if (not is_vis and h_crit) else 0)
            if gv(tk, 'isAttached', 0) and gv(tk, 'attachHead') and gv(tk, 'attachTail'):
                a_ent = by_name[gv(tk, 'attachHead')]
                b_ent = by_name[gv(tk, 'attachTail')]
                ab = float(gv(a_ent, '#BEAT', 0.0))
                bb = float(gv(b_ent, '#BEAT', ab))
                al, aw = lane_width(a_ent)
                bl, bw = lane_width(b_ent)
                ec = EASE_MAP.get(int(gv(a_ent, 'connectorEase', 1)), 'l')
                u = ease_val((t_beat - ab) / max(1e-6, bb - ab), ec) if bb > ab else 0.0
                tlane = round(al + (bl - al) * u, 3)
                tw = round(aw + (bw - aw) * u, 3)
            else:
                tlane, tw = lane_width(tk)
            tick_list.append([t_ms, tlane, tw, is_vis, is_crit])
        tick_list.sort(key=lambda x: x[0])

        obj = {
            't': 's',
            'a': pts[0][0],
            'e': pts[-1][0],
            'l': pts[0][1],
            'w': pts[0][2],
            'p': pts,
        }
        if h_crit:
            obj['c'] = 1
        if h_trace:
            obj['ht'] = 1
        if h_hidden:
            obj['hh'] = 1
        if t_trace:
            obj['tt'] = 1
        if t_crit:
            obj['tc'] = 1
        if t_flick_mode == 'f':
            d_val = int(gv(tail_ent, 'direction', 0))
            obj['tf'] = DIR_MAP.get(d_val, 'u')
        if t_hidden:
            obj['he'] = 1
        obj['tk'] = tick_list
        notes.append(obj)

    notes.sort(key=lambda n: (n['a'], n['l'], 0 if n['t'] != 's' else 1))

    # 5. Guide chains (segmentKind 103 = gold, 105 = green/cyan)
    g_next = {}
    g_conn_by_h = {}
    g_tails = set()
    for c in guide_conns:
        hr = gv(c, 'head')
        tr = gv(c, 'tail')
        g_next[hr] = tr
        g_conn_by_h[hr] = c
        g_tails.add(tr)

    guides = []
    for hr in list(g_next.keys()):
        if hr in g_tails:
            continue
        chain = [hr]
        seen = {hr}
        cur = hr
        while cur in g_next and g_next[cur] not in seen:
            nxt = g_next[cur]
            chain.append(nxt)
            seen.add(nxt)
            cur = nxt
        first_sh = by_name[gv(g_conn_by_h[hr], 'segmentHead')]
        kind = int(gv(first_sh, 'segmentKind', 105))
        is_crit = 1 if kind == 103 else 0
        pts = []
        for ref in chain:
            ent = by_name[ref]
            ms = tl.chart_ms(float(gv(ent, '#BEAT', 0.0)))
            left, width = lane_width(ent)
            ec = EASE_MAP.get(int(gv(ent, 'connectorEase', 1)), 'l')
            alpha = round(float(gv(ent, 'segmentAlpha', 1.0)), 3)
            pts.append([ms, left, width, ec, alpha])
        guides.append({
            'a': pts[0][0],
            'e': pts[-1][0],
            'c': is_crit,
            'p': pts,
        })
    guides.sort(key=lambda g: (g['a'], g['e']))

    # Tally exact judgement count
    total_judgements = 0
    for n in notes:
        if n['t'] == 's':
            if not n.get('hh'):
                total_judgements += 1
            total_judgements += len(n.get('tk', []))
            if not n.get('he'):
                total_judgements += 1
        else:
            total_judgements += 1

    return {
        'bpm': base_bpm,
        'beatMs': beat_ms,
        'sv': sv,
        'notes': notes,
        'guides': guides,
        'stats': {
            'single': sum(1 for n in notes if n['t'] != 's'),
            'slides': sum(1 for n in notes if n['t'] == 's'),
            'ticks': sum(len(n.get('tk', [])) for n in notes if n['t'] == 's'),
            'visTicks': sum(sum(1 for tk in n.get('tk', []) if tk[3]) for n in notes if n['t'] == 's'),
            'guides': len(guides),
            'sv': len(sv),
            'orphanTicks': orphan_ticks,
            'totalJudgements': total_judgements,
        },
    }


def rewrite_js(js_path, converted, diff_key=None):
    with open(js_path, 'r', encoding='utf-8') as f:
        text = f.read()
    prefix = 'window.BUNDLED_SONGS.push('
    idx = text.index(prefix)
    end_idx = text.rindex(');')
    song = json.loads(text[idx + len(prefix):end_idx])
    dk = diff_key or song.get('defaultDiff') or next(iter(song['difficulties']))
    diff = song['difficulties'][dk]
    diff['bpm'] = converted['bpm']
    diff['beatMs'] = converted['beatMs']
    diff['sv'] = converted['sv']
    diff['notes'] = converted['notes']
    diff['guides'] = converted['guides']
    out = text[:idx + len(prefix)] + json.dumps(song, ensure_ascii=False, separators=(',', ':')) + text[end_idx:]
    with open(js_path, 'w', encoding='utf-8') as f:
        f.write(out)


def main():
    if len(sys.argv) < 3:
        print(__doc__)
        sys.exit(1)
    src = sys.argv[1]
    dst = sys.argv[2]
    data = load_sonolus(src)
    conv = convert_sonolus(data)
    print('Converted:', json.dumps(conv['stats'], indent=2))
    if dst != '--dump':
        rewrite_js(dst, conv)
        print('Wrote:', dst)


if __name__ == '__main__':
    main()
