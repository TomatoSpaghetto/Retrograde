#!/usr/bin/env python3
"""Train the square classifier on features from `cargo run --release --example extract`.

usage: train.py --train a.bin [b.bin ...] [--test heldout.bin ...] [--hidden 192] [--out model/model.bin]
Writes the CVM2 model (layer 1 int8 per-row scaled, rest f32) and prints accuracies,
including the accuracy of the quantized model so the Rust side matches.
"""
import argparse, struct, sys, time
import numpy as np
from sklearn.neural_network import MLPClassifier

LABELS = '.PNBRQKpnbrqk'


def load(path):
    with open(path, 'rb') as f:
        assert f.read(4) == b'CVF1'
        n, dim = struct.unpack('<II', f.read(8))
        y = np.frombuffer(f.read(n), np.uint8).astype(np.int64)
        g = np.frombuffer(f.read(2 * n), np.uint16)
        x = np.frombuffer(f.read(4 * n * dim), np.float32).reshape(n, dim)
    return x, y, g


def forward(layers, x):
    for i, (W, b) in enumerate(layers):
        x = x @ W.T + b
        if i + 1 < len(layers):
            x = np.maximum(x, 0)
    return x


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--train', nargs='+', required=True)
    ap.add_argument('--test', nargs='*', default=[])
    ap.add_argument('--hidden', default='192')
    ap.add_argument('--iters', type=int, default=60)
    ap.add_argument('--alpha', type=float, default=3e-4)
    ap.add_argument('--lr', type=float, default=5e-4)
    ap.add_argument('--out', default=None)
    a = ap.parse_args()
    xs, ys = [], []
    for p in a.train:
        x, y, _ = load(p)
        xs.append(x); ys.append(y)
    X = np.concatenate(xs); Y = np.concatenate(ys)
    print('train samples', X.shape, 'class counts', np.bincount(Y, minlength=13))
    mean = X.mean(0).astype(np.float32)
    std = X.std(0).astype(np.float32) + 1e-3
    Xs = (X - mean) / std
    hidden = tuple(int(h) for h in a.hidden.split(','))
    t = time.time()
    clf = MLPClassifier(hidden_layer_sizes=hidden, activation='relu', alpha=a.alpha, batch_size=256,
                        learning_rate_init=a.lr, max_iter=a.iters, early_stopping=True, n_iter_no_change=12,
                        validation_fraction=0.08, random_state=0, verbose=False)
    clf.fit(Xs, Y)
    print(f'trained in {time.time() - t:.0f}s, {clf.n_iter_} iters, val {clf.best_validation_score_:.4f}')
    # sklearn may drop classes absent from data; we require all 13
    assert list(clf.classes_) == list(range(13)), clf.classes_
    layers = [(W.T.astype(np.float32), b.astype(np.float32)) for W, b in zip(clf.coefs_, clf.intercepts_)]
    # quantize first layer
    W1, b1 = layers[0]
    sc = np.abs(W1).max(1) / 127.0 + 1e-12
    W1q = np.round(W1 / sc[:, None]).clip(-127, 127).astype(np.int8)
    qlayers = [(W1q.astype(np.float32) * sc[:, None], b1)] + layers[1:]
    for p in a.test:
        x, y, _ = load(p)
        xs_ = (x - mean) / std
        pr = forward(layers, xs_).argmax(1)
        pq = forward(qlayers, xs_).argmax(1)
        occ = y != 0
        print(f'test {p}: acc {np.mean(pr == y):.4f} quantized {np.mean(pq == y):.4f}  '
              f'occupied-only {np.mean(pq[occ] == y[occ]):.4f}  empties {np.mean(pq[~occ] == 0):.4f}')
        cm = {}
        for t_, p_ in zip(y, pq):
            if t_ != p_:
                cm[(LABELS[t_], LABELS[p_])] = cm.get((LABELS[t_], LABELS[p_]), 0) + 1
        print('  confusions:', sorted(cm.items(), key=lambda kv: -kv[1])[:12])
    if a.out:
        with open(a.out, 'wb') as f:
            f.write(b'CVM2')
            f.write(struct.pack('<II', X.shape[1], len(layers)))
            for i, (W, b) in enumerate(layers):
                f.write(struct.pack('<IB', W.shape[0], 1 if i == 0 else 0))
            f.write(mean.astype('<f4').tobytes()); f.write(std.astype('<f4').tobytes())
            for i, (W, b) in enumerate(layers):
                if i == 0:
                    f.write(sc.astype('<f4').tobytes()); f.write(W1q.tobytes())
                else:
                    f.write(W.astype('<f4').tobytes())
                f.write(b.astype('<f4').tobytes())
        import os
        print('wrote', a.out, os.path.getsize(a.out), 'bytes')


if __name__ == '__main__':
    main()
