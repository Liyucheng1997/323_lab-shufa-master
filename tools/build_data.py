"""把原始字库 / 笔顺数据切成网页按需加载的小包。

用法: python tools/build_data.py <原始素材目录>
  素材目录需含 wang/*.ttf, swjz/ebas927.ttf, gf/*.ttf, hanzi-writer-data/*.json,
  opencc-js/dist/esm-lib/dict/*.js, _fontsource_ma-shan-zheng/400.css（只取它的字频分组）
输出: data/index.json, data/strokes/<组>.json, fonts/<字库>/<组>.woff2
"""
import base64, io, json, os, re, sys
from concurrent.futures import ProcessPoolExecutor
from fontTools import subset
from fontTools.ttLib import TTFont

SRC = os.path.abspath(sys.argv[1])
OUT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
GROUP = 96
# form: 该字库的字形是简体(s)还是繁体(t)；remap: 码位是繁体但字形是简体
FONTS = {
    'xiaozhuan': dict(file='swjz/ebas927.ttf', form='t'),
    'hanli':     dict(file='wang/wt021.ttf', form='t'),
    'yankai':    dict(file='wang/wt064.ttf', form='t'),
    'weibei':    dict(file='wang/wts43.ttf', form='s', remap=True),
    'zhengkai':  dict(file='wang/wts11.ttf', form='s', remap=True),
    'bangshu':   dict(file='gf/MaShanZheng-Regular.ttf', form='s'),
    'xingkai':   dict(file='gf/LongCang-Regular.ttf', form='s'),
    'xingshu':   dict(file='wang/wt071.ttf', form='t'),
    'xingcao':   dict(file='gf/ZhiMangXing-Regular.ttf', form='s'),
    'jincao':    dict(file='gf/LiuJianMaoCao-Regular.ttf', form='s'),
}

def is_han(c):
    return 0x4E00 <= ord(c) <= 0x9FFF or c == '〇'

def load_dict(name):
    s = open(f'{SRC}/opencc-js/dist/esm-lib/dict/{name}.js', encoding='utf-8').read()
    s = json.loads(s[s.index('"'):s.rindex('"') + 1])
    out = {}
    for item in s.split('|'):
        k, _, v = item.partition(' ')
        if v: out[k] = v.split(' ')[0]
    return out

def conversions():
    st, sp = load_dict('STCharacters'), load_dict('STPhrases')
    ts = load_dict('TSCharacters')
    st = {k: v for k, v in st.items() if is_han(k) and is_han(v) and k != v}
    ts = {k: v for k, v in ts.items() if is_han(k) and is_han(v) and k != v}
    # 只留逐字转换会出错的词
    ph = {}
    for k, v in sp.items():
        if len(k) == len(v) and 2 <= len(k) <= 4 and ''.join(st.get(c, c) for c in k) != v:
            ph[k] = v
    # 去掉可由更短词推出的长词
    keep = {}
    for k in sorted(ph, key=len):
        cur, i = [], 0
        while i < len(k):
            for n in (3, 2):
                if k[i:i+n] in keep and len(k[i:i+n]) == n:
                    cur.append(keep[k[i:i+n]]); i += n; break
            else:
                cur.append(st.get(k[i], k[i])); i += 1
        if ''.join(cur) != ph[k]: keep[k] = ph[k]
    return st, ts, keep

def charset(st, tw):
    """按字频排序的字表：Google 字频分组（编号大的更常用），简体后面紧跟繁体。"""
    css = open(f'{SRC}/_fontsource_ma-shan-zheng/400.css', encoding='utf-8').read()
    blocks = []
    for num, rng in re.findall(r'normal-(\d+)\.woff2.*?unicode-range: ([^;]+);', css, re.S):
        cs = []
        for r in rng.split(','):
            a, _, b = r.strip()[2:].partition('-')
            cs += [chr(x) for x in range(int(a, 16), int(b or a, 16) + 1)]
        blocks.append((int(num), [c for c in cs if is_han(c)]))
    seen, out = set(), []
    def add(c):
        if c not in seen: seen.add(c); out.append(c)
    for _, cs in sorted(blocks, reverse=True):
        for c in cs:
            add(c)
            if c in st:
                add(st[c])
                if st[c] in tw: add(tw[st[c]])
    # 其余在笔顺库里的字放最后
    for f in sorted(os.listdir(f'{SRC}/hanzi-writer-data')):
        c = f[:-5]
        if f.endswith('.json') and len(c) == 1 and is_han(c): add(c)
    return out

def font_cmap(fid, st):
    cfg = FONTS[fid]
    cm = TTFont(f"{SRC}/{cfg['file']}", lazy=True).getBestCmap()
    if not cfg.get('remap'): return cm
    out = dict(cm)
    tw = load_dict('TWVariants')
    for s, t in st.items():
        for v in (t, tw.get(t, t)):
            if ord(v) in cm: out[ord(s)] = cm[ord(v)]
    return out

_cache = {}
def build_slice(args):
    fid, gi, chars, cmap = args
    if fid not in _cache:
        _cache.clear()
        _cache[fid] = open(f"{SRC}/{FONTS[fid]['file']}", 'rb').read()
    font = TTFont(io.BytesIO(_cache[fid]), lazy=True)
    want = {ord(c): cmap[ord(c)] for c in chars if ord(c) in cmap}
    if not want: return fid, gi, ''
    for tb in font['cmap'].tables:
        if tb.isUnicode(): tb.cmap = dict(want)
    font['cmap'].tables = [t for t in font['cmap'].tables if t.isUnicode()]
    o = subset.Options()
    o.hinting = False; o.layout_features = []; o.name_IDs = []; o.notdef_outline = False; o.glyph_names = False
    o.drop_tables += ['vhea', 'vmtx', 'DSIG', 'EBDT', 'EBLC', 'EBSC', 'GSUB', 'GPOS', 'GDEF', 'mort']
    o.flavor = 'woff2'; o.ignore_missing_glyphs = True
    s = subset.Subsetter(o); s.populate(unicodes=list(want)); s.subset(font)
    # 有的字库码位存在但字形是空的，当作缺字
    glyf = font['glyf']; ok = ''.join(c for c in chars if ord(c) in want and glyf[want[ord(c)]].numberOfContours != 0)
    d = f'{OUT}/fonts/{fid}'; os.makedirs(d, exist_ok=True)
    font.flavor = 'woff2'; font.save(f'{d}/{gi}.woff2')
    return fid, gi, ok

def rdp(p, eps):
    if len(p) < 3: return p
    (x1, y1), (x2, y2) = p[0], p[-1]
    dx, dy = x2 - x1, y2 - y1; L = (dx*dx + dy*dy) ** .5 or 1
    best, bi = 0, 0
    for i in range(1, len(p) - 1):
        d = abs((p[i][0]-x1)*dy - (p[i][1]-y1)*dx) / L if L > 1 else ((p[i][0]-x1)**2 + (p[i][1]-y1)**2) ** .5
        if d > best: best, bi = d, i
    if best <= eps: return [p[0], p[-1]]
    return rdp(p[:bi+1], eps)[:-1] + rdp(p[bi:], eps)

def strokes(groups):
    d = f'{OUT}/data/strokes'; os.makedirs(d, exist_ok=True)
    for gi, g in enumerate(groups):
        out = {}
        for c in g:
            f = f'{SRC}/hanzi-writer-data/{c}.json'
            if not os.path.exists(f): continue
            med = json.load(open(f, encoding='utf-8'))['medians']
            out[c] = [[v for x, y in rdp([(a, 900 - b) for a, b in m], 9) for v in (round(x), round(y))] for m in med]
        json.dump(out, open(f'{d}/{gi}.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))

if __name__ == '__main__':
    st, ts, ph = conversions()
    tw = {k: v for k, v in load_dict('TWVariants').items() if is_han(k) and is_han(v) and k != v}
    chars = charset(st, tw)
    groups = [''.join(chars[i:i+GROUP]) for i in range(0, len(chars), GROUP)]
    os.makedirs(f'{OUT}/data', exist_ok=True)
    strokes(groups)
    cms = {f: font_cmap(f, st) for f in FONTS}
    jobs = [(f, 'sample', '永', {ord('永'): cms[f][ord('永')]}) for f in FONTS]
    jobs += [(f, gi, g, {ord(c): cms[f][ord(c)] for c in g if ord(c) in cms[f]}) for f in FONTS for gi, g in enumerate(groups)]
    have = {f: set() for f in FONTS}
    with ProcessPoolExecutor(12) as ex:
        for f, gi, ok in ex.map(build_slice, jobs, chunksize=8): have[f] |= set(ok)
    def bits(f):
        b = bytearray((len(chars) + 7) // 8)
        for i, c in enumerate(chars):
            if c in have[f]: b[i >> 3] |= 1 << (i & 7)
        return base64.b64encode(bytes(b)).decode()
    index = dict(size=GROUP, chars=''.join(chars),
                 fonts={f: dict(form=FONTS[f]['form'], n=len(have[f]), cov=bits(f)) for f in FONTS},
                 s2t=''.join(k + v for k, v in st.items()), t2s=''.join(k + v for k, v in ts.items()),
                 variants=''.join(k + v for k, v in tw.items()), phrases=ph)
    json.dump(index, open(f'{OUT}/data/index.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(len(chars), 'chars', len(groups), 'groups', len(ph), 'phrases', {f: len(have[f]) for f in FONTS})
