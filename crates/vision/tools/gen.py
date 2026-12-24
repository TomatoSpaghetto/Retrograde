#!/usr/bin/env python3
"""Synthetic chess-board image generator with ground truth.

Suites (each writes <out>/<suite>/NNNNNN.{png,jpg} + gt.jsonl):
  train    board-only images, heavy overlay variety (classifier training)
  screens  full fake screenshots: UI clutter, player bars, eval bar, outside coords,
           rescaling, JPEG (detection + end-to-end eval)
  book     printed-diagram style (white / hatched or grey squares, frame)
  photo    perspective-warped boards with lighting and noise (photo-mode check)

Ground-truth line fields: file, placement (FEN field 1), white_at_bottom,
quad [[x,y] TL,TR,BR,BL as displayed], last_move [from,to] | null,
stm_hint 'w'|'b'|null, check_side, set, theme, source.

Usage: gen.py --suite screens --sets heldout --n 300 --seed 7 --out testdata
"""
import argparse, io, json, math, os, random

import chess
import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PIECES = os.path.join(ROOT, 'testdata', 'pieces')
TEX = os.path.join(ROOT, '..', '..', 'assets', 'lila-src', 'public', 'images', 'board')

# Sets that don't depict ordinary chess pieces are excluded everywhere.
EXCLUDED = {'disguised', 'shapes', 'letter', 'mono', 'anarcandy', 'horsey', 'kiwen-suwi', 'firi',
            'shahi-ivory-brown'}
HELDOUT = ['staunty', 'tatiana', 'companion', 'kosal', 'riohacha', 'fresca', 'mpchess', 'celtic']
BOOK_SETS = ['merida', 'alpha', 'cburnett', 'leipzig', 'chess7', 'maestro', 'cardinal', 'chessnut',
             'governor', 'icpieces', 'mpchess', 'kosal', 'tatiana']


def all_sets():
    return sorted(s for s in os.listdir(PIECES)
                  if s not in EXCLUDED and os.path.exists(os.path.join(PIECES, s, 'wK.png')))


def set_list(name):
    if name == 'heldout':
        return HELDOUT
    if name == 'seen':
        return [s for s in all_sets() if s not in HELDOUT]
    if name == 'all':
        return all_sets()
    return name.split(',')


TEXTURES = [f for f in ['blue-marble.jpg', 'blue.png', 'blue2.jpg', 'blue3.jpg', 'brown.png',
                        'canvas2.jpg', 'green-plastic.png', 'green.png', 'grey.jpg', 'ic.png',
                        'leather.jpg', 'maple.jpg', 'maple2.jpg', 'marble.jpg', 'metal.jpg',
                        'ncf-board.png', 'olive.jpg', 'pink-pyramid.png', 'purple-diag.png',
                        'purple.png', 'wood.jpg', 'wood2.jpg', 'wood3.jpg', 'wood4.jpg', 'horsey.jpg']
            if os.path.exists(os.path.join(TEX, f))]

SOLID = [((240, 217, 181), (181, 136, 99)),   # lichess brown
         ((222, 227, 230), (140, 162, 173)),  # lichess blue
         ((255, 255, 221), (134, 166, 102)),  # lichess green
         ((235, 236, 208), (119, 149, 86)),   # chess.com green
         ((237, 214, 176), (184, 135, 98)),   # chess.com brown
         ((234, 233, 210), (75, 115, 153)),   # chess.com blue
         ((215, 224, 229), (122, 157, 178)),  # icy sea
         ((240, 241, 240), (196, 216, 228)),  # light blue/grey
         ((232, 235, 239), (125, 135, 150)),  # grey
         ((239, 239, 239), (171, 171, 171)),  # newspaper-ish
         ((227, 193, 111), (184, 139, 74)),   # walnut
         ((255, 255, 255), (229, 136, 155)),  # bubblegum
         ((158, 158, 158), (99, 99, 99)),     # dark mode
         ((200, 200, 200), (120, 120, 120))]

PIECE_FILE = {'P': 'wP', 'N': 'wN', 'B': 'wB', 'R': 'wR', 'Q': 'wQ', 'K': 'wK',
              'p': 'bP', 'n': 'bN', 'b': 'bB', 'r': 'bR', 'q': 'bQ', 'k': 'bK'}

_cache = {}
_fonts = {}
FONT_FILES = [f for f in ['/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',
                          '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
                          '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf',
                          '/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf',
                          '/usr/share/fonts/truetype/google-fonts/ofl/roboto/Roboto[wdth,wght].ttf',
                          '/usr/share/fonts/truetype/liberation/LiberationSerif-Bold.ttf']
              if os.path.exists(f)]


def font(size, which=0):
    size = max(6, int(size))
    key = (size, which % max(1, len(FONT_FILES)))
    if key not in _fonts:
        if FONT_FILES:
            _fonts[key] = ImageFont.truetype(FONT_FILES[key[1]], size)
        else:
            _fonts[key] = ImageFont.load_default(size=size)
    return _fonts[key]


def augment_piece(im, rng):
    """Appearance augmentation for training: stroke weight, fill tint, aspect, rotation, shadow."""
    a = np.array(im, np.float32)
    rgb, al = a[..., :3], a[..., 3]
    white = rgb[al > 128].mean() > 128 if (al > 128).any() else True
    # fill tint: shift bright (white piece) or dark (black piece) regions
    if rng.random() < 0.5:
        tint = np.array([rng.uniform(-40, 25), rng.uniform(-40, 25), rng.uniform(-50, 25)], np.float32)
        lum = rgb.mean(-1, keepdims=True) / 255.0
        wgt = lum if white else (1 - lum)
        rgb = np.clip(rgb + tint * wgt, 0, 255)
    if rng.random() < 0.3:
        g = rng.uniform(0.7, 1.4)
        rgb = 255.0 * (rgb / 255.0) ** g
    out = np.concatenate([rgb, al[..., None]], -1).astype(np.uint8)
    im = Image.fromarray(out, 'RGBA')
    # stroke weight: dilate / erode dark outline
    if rng.random() < 0.35:
        k = rng.choice([3, 3, 5])
        if rng.random() < 0.5:
            dark = im.convert('L').point(lambda v: 255 if v < 90 else 0).filter(ImageFilter.MaxFilter(k))
            arr = np.array(im)
            m = (np.array(dark) > 0) & (arr[..., 3] > 40)
            arr[m, :3] = (arr[m, :3] * 0.3).astype(np.uint8)
            im = Image.fromarray(arr, 'RGBA')
        else:
            im.putalpha(im.getchannel('A').filter(ImageFilter.MinFilter(3)))
    w, h = im.size
    if rng.random() < 0.4:
        sx, sy = rng.uniform(0.88, 1.08), rng.uniform(0.9, 1.1)
        nw, nh = max(4, int(w * sx)), max(4, int(h * sy))
        im2 = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        im2.alpha_composite(im.resize((nw, nh), Image.LANCZOS), ((w - nw) // 2, (h - nh)))  if nw <= w and nh <= h else None
        if nw <= w and nh <= h:
            im = im2
    if rng.random() < 0.25:
        im = im.rotate(rng.uniform(-4, 4), resample=Image.BICUBIC)
    if rng.random() < 0.2:
        sh = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        shadow = im.getchannel('A').filter(ImageFilter.GaussianBlur(max(1, w // 30))).point(lambda v: int(v * 0.35))
        sh.putalpha(shadow)
        base = Image.new('RGBA', (w, h), (0, 0, 0, 0))
        base.alpha_composite(sh, (max(1, w // 40), max(1, w // 30)))
        base.alpha_composite(im)
        im = base
    return im


AUGMENT = False


def piece_img(set_name, sym, size, gray=False, rng=None):
    if AUGMENT and rng is not None and rng.random() < 0.5:
        base = piece_img(set_name, sym, size, gray)
        return augment_piece(base, rng)
    key = (set_name, sym, size, gray)
    im = _cache.get(key)
    if im is None:
        base = Image.open(os.path.join(PIECES, set_name, PIECE_FILE[sym] + '.png')).convert('RGBA')
        im = base.resize((size, size), Image.LANCZOS)
        if gray:
            a = im.getchannel('A')
            g = im.convert('L').point(lambda v: 255 if v > 150 else (0 if v < 90 else v))
            im = Image.merge('RGBA', (g, g, g, a))
        if len(_cache) > 4000:
            _cache.clear()
        _cache[key] = im
    return im


_tex_cache = {}


def texture(name, size):
    key = (name, size)
    if key not in _tex_cache:
        if len(_tex_cache) > 60:
            _tex_cache.clear()
        path = os.path.join(ROOT, 'testdata', 'newspaper.png') if name == 'newspaper' else os.path.join(TEX, name)
        _tex_cache[key] = Image.open(path).convert('RGB').resize((size, size), Image.LANCZOS)
    return _tex_cache[key].copy()


# ---------------------------------------------------------------- positions

def random_position(rng, game_frac=0.6):
    """Returns (board, last_move or None)."""
    if rng.random() < game_frac:
        b = chess.Board()
        n = rng.randint(0, 120)
        for _ in range(n):
            moves = list(b.legal_moves)
            if not moves:
                break
            caps = [m for m in moves if b.is_capture(m)]
            m = rng.choice(caps) if caps and rng.random() < 0.35 else rng.choice(moves)
            b.push(m)
        b.gen_kind = 'game'
        return b, (b.peek() if b.move_stack else None)
    # random placement: balanced piece types
    b = chess.Board(None)
    sq = list(range(64))
    rng.shuffle(sq)
    b.set_piece_at(sq.pop(), chess.Piece(chess.KING, chess.WHITE))
    b.set_piece_at(sq.pop(), chess.Piece(chess.KING, chess.BLACK))
    for _ in range(rng.randint(0, 30)):
        s = sq.pop()
        pt = rng.choice([chess.PAWN, chess.PAWN, chess.KNIGHT, chess.BISHOP, chess.ROOK, chess.QUEEN])
        if pt == chess.PAWN and chess.square_rank(s) in (0, 7):
            continue
        b.set_piece_at(s, chess.Piece(pt, rng.random() < 0.5))
    b.turn = rng.random() < 0.5
    b.gen_kind = 'random'
    return b, None


# ---------------------------------------------------------------- board drawing

def edges(B):
    return [round(i * B / 8) for i in range(9)]


def sq_to_rc(square, wab):
    f, r = chess.square_file(square), chess.square_rank(square)
    return (7 - r, f) if wab else (r, 7 - f)


def make_theme(rng, kind=None):
    k = kind or rng.choices(['solid', 'texture', 'book', 'random'], [45, 25, 10, 20])[0]
    if k == 'solid':
        return {'kind': 'solid', 'light': SOLID[rng.randrange(len(SOLID))][0],
                'dark': None, 'idx': rng.randrange(len(SOLID))}
    if k == 'texture':
        return {'kind': 'texture', 'name': rng.choice(TEXTURES + ['newspaper'])}
    if k == 'book':
        paper = rng.choice([(255, 255, 255), (250, 248, 240), (242, 238, 228)])
        return {'kind': 'book', 'paper': paper, 'dark': rng.choice(['hatch', 'hatch', 'grey', 'dots']),
                'pitch': rng.choice([2, 3, 3, 4, 5]), 'frame': rng.randint(1, 4)}
    # random hue pair
    import colorsys
    h = rng.random()
    h2 = (h + rng.uniform(-0.08, 0.08)) % 1
    lv = rng.uniform(0.75, 0.97)
    dv = lv - rng.uniform(0.18, 0.55)
    light = tuple(int(255 * c) for c in colorsys.hsv_to_rgb(h, rng.uniform(0.0, 0.3), lv))
    dark = tuple(int(255 * c) for c in colorsys.hsv_to_rgb(h2, rng.uniform(0.15, 0.7), max(0.15, dv)))
    return {'kind': 'pair', 'light': light, 'dark': dark}


def theme_colors(theme):
    if theme['kind'] == 'solid':
        return SOLID[theme['idx']]
    if theme['kind'] == 'pair':
        return theme['light'], theme['dark']
    return None


def draw_squares(theme, B, rng):
    E = edges(B)
    if theme['kind'] == 'texture':
        return texture(theme['name'], B).convert('RGBA')
    if theme['kind'] == 'book':
        img = Image.new('RGBA', (B, B), theme['paper'] + (255,))
        d = ImageDraw.Draw(img)
        p = theme['pitch']
        for r in range(8):
            for c in range(8):
                if (r + c) % 2 == 1:
                    x0, y0, x1, y1 = E[c], E[r], E[c + 1], E[r + 1]
                    if theme['dark'] == 'grey':
                        d.rectangle([x0, y0, x1 - 1, y1 - 1], fill=(185, 185, 185))
                    elif theme['dark'] == 'dots':
                        for yy in range(y0, y1, p):
                            for xx in range(x0 + (yy // p) % 2, x1, p):
                                d.point((xx, yy), fill=(60, 60, 60))
                    else:
                        tile = Image.new('RGBA', (x1 - x0, y1 - y0), (0, 0, 0, 0))
                        td = ImageDraw.Draw(tile)
                        w = x1 - x0
                        for k in range(-w, 2 * w, p):
                            td.line([(k, w), (k + w, 0)], fill=(20, 20, 20, 255), width=1)
                        img.alpha_composite(tile, (x0, y0))
        return img
    light, dark = theme_colors(theme)
    img = Image.new('RGBA', (B, B), light + (255,))
    d = ImageDraw.Draw(img)
    for r in range(8):
        for c in range(8):
            if (r + c) % 2 == 1:
                d.rectangle([E[c], E[r], E[c + 1] - 1, E[r + 1] - 1], fill=dark)
    return img


def tint(img, B, rc, color, alpha):
    E = edges(B)
    r, c = rc
    ov = Image.new('RGBA', (E[c + 1] - E[c], E[r + 1] - E[r]), color + (int(255 * alpha),))
    img.alpha_composite(ov, (E[c], E[r]))


def check_glow(img, B, rc):
    E = edges(B)
    r, c = rc
    w, h = E[c + 1] - E[c], E[r + 1] - E[r]
    yy, xx = np.mgrid[0:h, 0:w]
    d = np.sqrt(((xx + 0.5) / w - 0.5) ** 2 + ((yy + 0.5) / h - 0.5) ** 2) / 0.62
    a = np.clip(1 - d, 0, 1) ** 0.9
    arr = np.zeros((h, w, 4), np.uint8)
    arr[..., 0] = 235
    arr[..., 3] = (a * 255).astype(np.uint8)
    img.alpha_composite(Image.fromarray(arr, 'RGBA'), (E[c], E[r]))


def draw_coords(img, B, wab, theme, rng, style):
    E = edges(B)
    d = ImageDraw.Draw(img)
    cols = theme_colors(theme) or ((240, 240, 240), (90, 90, 90))
    fs = (B / 8) * rng.uniform(0.17, 0.27)
    f = font(fs, rng.randrange(16))
    files = 'abcdefgh' if wab else 'hgfedcba'
    ranks = '87654321' if wab else '12345678'
    left = style.get('ranks_left', True)
    for r in range(8):
        c = 0 if left else 7
        col = cols[1] if (r + c) % 2 == 0 else cols[0]
        x = E[c] + 2 if left else E[c + 1] - fs * 0.7 - 2
        d.text((x, E[r] + 1), ranks[r], fill=col, font=f)
    for c in range(8):
        r = 7
        col = cols[1] if (r + c) % 2 == 0 else cols[0]
        x = E[c + 1] - fs * 0.75 - 2 if style.get('files_right', True) else E[c] + 2
        d.text((x, E[r + 1] - fs * 1.2 - 1), files[c], fill=col, font=f)


def draw_arrow(img, B, rc0, rc1, color, alpha, rng):
    p = B / 8
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    x0, y0 = (rc0[1] + 0.5) * p, (rc0[0] + 0.5) * p
    x1, y1 = (rc1[1] + 0.5) * p, (rc1[0] + 0.5) * p
    ang = math.atan2(y1 - y0, x1 - x0)
    head = p * 0.42
    w = max(2, int(p * rng.uniform(0.14, 0.24)))
    xe, ye = x1 - math.cos(ang) * head * 0.8, y1 - math.sin(ang) * head * 0.8
    full = color + (255,)
    d.line([(x0, y0), (xe, ye)], fill=full, width=w)
    pts = [(x1, y1), (x1 - head * math.cos(ang - 0.5), y1 - head * math.sin(ang - 0.5)),
           (x1 - head * math.cos(ang + 0.5), y1 - head * math.sin(ang + 0.5))]
    d.polygon(pts, fill=full)
    a = layer.getchannel('A').point(lambda v: int(v * alpha))
    layer.putalpha(a)
    img.alpha_composite(layer)


def render_board(rng, B, set_name, theme, board, wab, last_move, overlays=True, coords=None):
    """Returns RGBA board image and metadata."""
    img = draw_squares(theme, B, rng)
    E = edges(B)
    p = B / 8
    meta = {'last_move': None, 'stm_hint': None, 'check_side': None}
    book = theme['kind'] == 'book'
    if overlays and not book:
        if last_move is not None and rng.random() < 0.75:
            style = rng.choice([((155, 199, 0), 0.41), ((255, 255, 51), 0.5), ((246, 246, 105), 0.75),
                                ((20, 85, 30), 0.3), ((0, 130, 255), 0.3),
                                ((rng.randrange(256), rng.randrange(256), rng.randrange(256)), rng.uniform(0.3, 0.6))])
            for s in (last_move.from_square, last_move.to_square):
                tint(img, B, sq_to_rc(s, wab), style[0], style[1])
            mover = board.piece_at(last_move.to_square)
            if mover is not None:
                meta['last_move'] = [chess.square_name(last_move.from_square), chess.square_name(last_move.to_square)]
                meta['stm_hint'] = 'b' if mover.color == chess.WHITE else 'w'
        if board.king(board.turn) is not None and board.is_check() and rng.random() < 0.7:
            check_glow(img, B, sq_to_rc(board.king(board.turn), wab))
            meta['check_side'] = 'w' if board.turn else 'b'
        if rng.random() < 0.1:
            occ = list(board.piece_map().keys())
            if occ:
                tint(img, B, sq_to_rc(rng.choice(occ), wab), (20, 85, 30), 0.5)
    if coords is None:
        coords = rng.random() < 0.6
    if coords and theme['kind'] != 'texture' or (coords and rng.random() < 0.5):
        draw_coords(img, B, wab, theme, rng, {'ranks_left': rng.random() < 0.6, 'files_right': rng.random() < 0.6})
    scale = rng.uniform(0.82, 1.0) if not book else rng.uniform(0.78, 0.92)
    ps = max(4, int(round(p * scale)))
    for s, pc in board.piece_map().items():
        r, c = sq_to_rc(s, wab)
        im = piece_img(set_name, pc.symbol(), ps, gray=book, rng=rng)
        jx = rng.uniform(-0.03, 0.03) * p
        jy = rng.uniform(-0.03, 0.03) * p
        x = int(round(E[c] + (E[c + 1] - E[c] - ps) / 2 + jx))
        y = int(round(E[r] + (E[r + 1] - E[r] - ps) / 2 + jy + (p - ps) * 0.15))
        img.alpha_composite(im, (max(0, x), max(0, y)))
    if overlays and not book:
        d = ImageDraw.Draw(img, 'RGBA')
        if rng.random() < 0.12:
            empt = [s for s in range(64) if board.piece_at(s) is None]
            rng.shuffle(empt)
            for s in empt[:rng.randint(1, 8)]:
                r, c = sq_to_rc(s, wab)
                cx, cy, rad = (c + 0.5) * p, (r + 0.5) * p, p * rng.uniform(0.11, 0.18)
                d.ellipse([cx - rad, cy - rad, cx + rad, cy + rad], fill=(20, 85, 30, 128) if rng.random() < .5 else (0, 0, 0, 36))
        if rng.random() < 0.15:
            for _ in range(rng.randint(1, 3)):
                a, b2 = rng.randrange(64), rng.randrange(64)
                if a != b2:
                    draw_arrow(img, B, sq_to_rc(a, wab), sq_to_rc(b2, wab),
                               rng.choice([(21, 120, 27), (136, 32, 32), (0, 48, 136), (230, 143, 0)]),
                               rng.uniform(0.5, 0.85), rng)
    if book:
        d = ImageDraw.Draw(img)
        for k in range(theme['frame']):
            d.rectangle([k, k, B - 1 - k, B - 1 - k], outline=(0, 0, 0))
    return img, meta


# ---------------------------------------------------------------- screenshot composition

WORDS = ['Magnus', 'Hikaru', 'GM', 'IM', 'Blitz', 'Rapid', '3+2', '10+0', 'Analysis', 'Share', 'Rematch',
         'Draw', 'Resign', 'e4', 'Nf3', 'O-O', 'Qxd5+', 'Rated', 'Casual', 'Opening', 'Sicilian Defense',
         '1.', '2.', '0:42', '1:05:13', '+1.3', 'Best move', 'Inaccuracy', 'Brilliant', 'Chat', 'Moves']


def rand_text(rng):
    return ' '.join(rng.choice(WORDS) for _ in range(rng.randint(1, 6)))


def compose_screen(rng, board_img, B):
    """Place board on a cluttered canvas. Returns canvas RGB and board top-left."""
    if rng.random() < 0.3:
        fr = rng.choice([0, 0, 0, 2, 4, 8, 14])
        col = tuple(rng.randrange(256) for _ in range(3))
        canvas = Image.new('RGB', (B + 2 * fr, B + 2 * fr), col)
        canvas.paste(board_img.convert('RGB'), (fr, fr))
        return canvas, (fr, fr)
    dark_ui = rng.random() < 0.6
    bg = rng.choice([(22, 21, 18), (49, 46, 43), (38, 36, 33), (48, 48, 48)]) if dark_ui else \
        rng.choice([(240, 240, 240), (255, 255, 255), (237, 235, 233), (220, 224, 228)])
    L, R = rng.randint(0, 500), rng.randint(0, 700)
    T, Bm = rng.randint(0, 220), rng.randint(0, 220)
    W, H = B + L + R, B + T + Bm
    canvas = Image.new('RGB', (W, H), bg)
    d = ImageDraw.Draw(canvas)
    fg = (200, 200, 200) if dark_ui else (40, 40, 40)
    panel = tuple(max(0, min(255, v + rng.randint(-25, 25))) for v in bg)
    # side panels with text (move list, chat)
    for _ in range(rng.randint(0, 4)):
        x0 = rng.randint(0, W - 20); y0 = rng.randint(0, H - 20)
        x1 = min(W, x0 + rng.randint(40, 500)); y1 = min(H, y0 + rng.randint(30, 600))
        d.rectangle([x0, y0, x1, y1], fill=panel)
        fs = rng.randint(11, 20)
        for k in range(rng.randint(1, 25)):
            yy = y0 + 4 + k * (fs + 6)
            if yy > y1 - fs:
                break
            d.text((x0 + 6, yy), rand_text(rng), fill=fg, font=font(fs))
    # random icons
    for _ in range(rng.randint(0, 12)):
        x, y, s = rng.randint(0, W), rng.randint(0, H), rng.randint(8, 40)
        c = tuple(rng.randrange(256) for _ in range(3))
        if rng.random() < .5:
            d.ellipse([x, y, x + s, y + s], fill=c)
        else:
            d.rounded_rectangle([x, y, x + s * 2, y + s], radius=4, fill=c)
    # eval bar
    if rng.random() < 0.3 and L > 30:
        x = L - rng.randint(18, 30)
        split = T + int(B * rng.uniform(0.2, 0.8))
        d.rectangle([x, T, x + 14, split], fill=(64, 64, 64))
        d.rectangle([x, split, x + 14, T + B], fill=(240, 240, 240))
    # player bars
    if rng.random() < 0.7:
        fs = rng.randint(12, 22)
        if T > fs + 8:
            d.text((L + 4, T - fs - 6), rand_text(rng), fill=fg, font=font(fs))
            d.rectangle([L + B - 90, T - fs - 8, L + B, T - 2], fill=(255, 255, 255) if rng.random() < .5 else (30, 30, 30))
        if Bm > fs + 8:
            d.text((L + 4, T + B + 4), rand_text(rng), fill=fg, font=font(fs))
    # clear board area then paste board (panels may have covered it)
    canvas.paste(board_img.convert('RGB'), (L, T))
    # outside coordinates
    if rng.random() < 0.2:
        fs = int(B / 8 * 0.22)
        for i in range(8):
            if L > fs:
                d.text((L - fs, T + (i + 0.4) * B / 8), str(8 - i), fill=fg, font=font(fs))
            if Bm > fs:
                d.text((L + (i + 0.4) * B / 8, T + B + 2), 'abcdefgh'[i], fill=fg, font=font(fs))
    return canvas, (L, T)


def finish(rng, img, quad, jpeg_p=0.45, scale_p=0.3, blur_p=0.1):
    """Random rescale / blur. Returns image and transformed quad. JPEG decided by caller."""
    q = [list(map(float, c)) for c in quad]
    if rng.random() < scale_p:
        f = rng.uniform(0.55, 1.35)
        nw, nh = max(8, int(img.width * f)), max(8, int(img.height * f))
        fx, fy = nw / img.width, nh / img.height
        img = img.resize((nw, nh), rng.choice([Image.BILINEAR, Image.BICUBIC, Image.LANCZOS, Image.BOX]))
        q = [[c[0] * fx, c[1] * fy] for c in q]
    if rng.random() < blur_p:
        img = img.filter(ImageFilter.GaussianBlur(rng.uniform(0.4, 1.0)))
    use_jpeg = rng.random() < jpeg_p
    return img, q, use_jpeg


def save(img, path_noext, use_jpeg, rng):
    if use_jpeg:
        p = path_noext + '.jpg'
        img.convert('RGB').save(p, quality=rng.randint(40, 93))
    else:
        p = path_noext + '.png'
        img.convert('RGB').save(p, compress_level=1)
    return os.path.basename(p)


def photo_warp(rng, board_img, B):
    """Perspective warp onto a table texture with lighting + noise."""
    pad = int(B * rng.uniform(0.15, 0.45))
    W, H = B + 2 * pad, B + 2 * pad
    base = np.array(board_img.convert('RGB'), np.float32)
    table = np.zeros((H, W, 3), np.float32)
    tc = np.array([rng.uniform(60, 180), rng.uniform(40, 140), rng.uniform(20, 110)], np.float32)
    table[:] = tc
    table += np.random.default_rng(rng.randrange(1 << 30)).normal(0, 12, (H, W, 1)).astype(np.float32)
    table = cv2.GaussianBlur(table, (0, 0), 3)
    # board frame
    fr = int(B * 0.04)
    framed = np.full((B + 2 * fr, B + 2 * fr, 3), tc * 0.6, np.float32)
    framed[fr:fr + B, fr:fr + B] = base
    src = np.float32([[0, 0], [B + 2 * fr, 0], [B + 2 * fr, B + 2 * fr], [0, B + 2 * fr]])
    tilt = rng.uniform(0.0, 0.22)
    rot = math.radians(rng.uniform(-6, 6))
    cx, cy = W / 2, H / 2
    s = (B + 2 * fr) / 2
    dst = [[-s * (1 - tilt), -s * (1 - tilt * 0.8)], [s * (1 - tilt), -s * (1 - tilt * 0.8)], [s, s], [-s, s]]
    dst = [[cx + x * math.cos(rot) - y * math.sin(rot) + rng.uniform(-s, s) * 0.03,
            cy + x * math.sin(rot) + y * math.cos(rot) + rng.uniform(-s, s) * 0.03] for x, y in dst]
    dst = np.float32(dst)
    M = cv2.getPerspectiveTransform(src, dst)
    warped = cv2.warpPerspective(framed, M, (W, H), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=(0, 0, 0))
    mask = cv2.warpPerspective(np.ones(framed.shape[:2], np.float32), M, (W, H))
    out = table * (1 - mask[..., None]) + warped * mask[..., None]
    # lighting gradient
    gx = rng.uniform(-0.35, 0.35); gy = rng.uniform(-0.35, 0.35)
    yy, xx = np.mgrid[0:H, 0:W].astype(np.float32)
    light = 1 + gx * (xx / W - 0.5) + gy * (yy / H - 0.5) + rng.uniform(-0.15, 0.1)
    out = out * light[..., None]
    out += np.random.default_rng(rng.randrange(1 << 30)).normal(0, rng.uniform(2, 7), out.shape).astype(np.float32)
    out = cv2.GaussianBlur(out, (0, 0), rng.uniform(0.4, 1.3))
    out = np.clip(out, 0, 255).astype(np.uint8)
    inner = np.float32([[fr, fr], [fr + B, fr], [fr + B, fr + B], [fr, fr + B]]).reshape(-1, 1, 2)
    q = cv2.perspectiveTransform(inner, M).reshape(-1, 2)
    # user clicks are imprecise
    q = [[float(x + rng.uniform(-1.5, 1.5) * B / 400), float(y + rng.uniform(-1.5, 1.5) * B / 400)] for x, y in q]
    return Image.fromarray(out), q


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--suite', required=True, choices=['train', 'screens', 'book', 'photo'])
    ap.add_argument('--sets', default='seen')
    ap.add_argument('--n', type=int, default=100)
    ap.add_argument('--seed', type=int, default=1)
    ap.add_argument('--out', default=os.path.join(ROOT, 'testdata'))
    ap.add_argument('--name', default=None)
    ap.add_argument('--augment', action='store_true')
    a = ap.parse_args()
    global AUGMENT
    AUGMENT = a.augment
    rng = random.Random(a.seed)
    np.random.seed(a.seed)
    sets = set_list(a.sets)
    name = a.name or a.suite
    out = os.path.join(a.out, name)
    os.makedirs(out, exist_ok=True)
    gt = open(os.path.join(out, 'gt.jsonl'), 'w')
    for i in range(a.n):
        if a.suite == 'book':
            theme = make_theme(rng, 'book')
            sname = rng.choice([s for s in BOOK_SETS if s in sets] or sets)
        else:
            theme = make_theme(rng, None if a.suite != 'photo' else rng.choice(['solid', 'texture', 'pair']))
            sname = rng.choice([s for s in BOOK_SETS if s in sets] or sets) if theme['kind'] == 'book' else rng.choice(sets)
        board, last = random_position(rng, 0.5 if a.suite == 'train' else 0.8)
        wab = rng.random() < (0.7 if a.suite != 'photo' else 0.85)
        if a.suite == 'train':
            B = int(rng.choice([rng.uniform(150, 420), rng.uniform(250, 700), rng.uniform(600, 1000)]))
        elif a.suite == 'photo':
            B = int(rng.uniform(300, 800))
        else:
            B = int(rng.choice([rng.uniform(160, 400), rng.uniform(380, 900), rng.uniform(800, 1150)]))
        img, meta = render_board(rng, B, sname, theme, board, wab, last, overlays=a.suite != 'photo')
        if a.suite == 'photo':
            out_img, quad = photo_warp(rng, img, B)
            fname = save(out_img, os.path.join(out, f'{i:06d}'), rng.random() < 0.7, rng)
            source = 'photo'
        elif a.suite == 'train':
            fr = rng.choice([0, 0, 0, 3, 8])
            canvas = Image.new('RGB', (B + 2 * fr, B + 2 * fr), tuple(rng.randrange(256) for _ in range(3)))
            canvas.paste(img.convert('RGB'), (fr, fr))
            quad = [[fr, fr], [fr + B, fr], [fr + B, fr + B], [fr, fr + B]]
            canvas, quad, jp = finish(rng, canvas, quad, jpeg_p=0.6, scale_p=0.25, blur_p=0.12)
            fname = save(canvas, os.path.join(out, f'{i:06d}'), jp, rng)
            source = 'screenshot'
        else:
            canvas, (L, T) = compose_screen(rng, img, B)
            quad = [[L, T], [L + B, T], [L + B, T + B], [L, T + B]]
            canvas, quad, jp = finish(rng, canvas, quad)
            fname = save(canvas, os.path.join(out, f'{i:06d}'), jp, rng)
            source = 'screenshot'
        rec = {'file': fname, 'placement': board.board_fen(), 'white_at_bottom': wab, 'quad': quad,
               'set': sname, 'theme': theme['kind'], 'source': source, 'kind': getattr(board, 'gen_kind', ''), **meta}
        gt.write(json.dumps(rec) + '\n')
    gt.close()
    print(f'{name}: {a.n} images -> {out}')


if __name__ == '__main__':
    main()
