// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

import {Tree, dropSide, swap} from '../tree.js';

let failed = 0;
const show = n => n.children ? `${n.vertical ? 'V' : 'H'}[${n.children.map(show).join(' ')}]` : n.win;
const is = (name, got, want) => {
    const ok = JSON.stringify(got) === JSON.stringify(want);
    failed += !ok;
    print(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : `: ${JSON.stringify(got)} != ${JSON.stringify(want)}`}`);
};
const make = (...names) => {
    const t = new Tree();
    return [t, ...names.map(n => t.insert(n))];
};
const R = {x: 0, y: 0, width: 1000, height: 600};

let [t, a, b, c] = make('a', 'b', 'c');
is('inserimento', show(t.root), 'H[a b c]');
t.last = a;
t.insert('d');
is('accanto al focus', show(t.root), 'H[a d b c]');

[t, a, b] = make('a', 'b');
c = t.insert('c');
t.stack(c);
is('impila', show(t.root), 'H[a V[b c]]');
t.stack(c);
is('separa', show(t.root), 'H[a b c]');
t.stack(c);
is('sinistra entra/esce', [t.move(c, false, false), show(t.root)], [true, 'H[a c b]']);
is('bordo', t.move(b, false, true), false);
is('nuova radice', [t.move(b, true, true), show(t.root)], [true, 'V[H[a c] b]']);
is('entra nel contenitore', [t.move(b, true, false), show(t.root)], [true, 'H[a c b]']);

[t, a, b] = make('a', 'b');
c = t.insert('c');
t.insertBeside(c, b, true, true);
t.remove(a);
is('la radice assorbe', show(t.root), 'V[b c]');
t.remove(b);
t.remove(c);
is('vuoto', t.leaves().length, 0);

[t, a, b] = make('a', 'b');
t.layout(R, 10);
is('layout', [a.rect.width, b.rect.x, b.rect.width], [495, 505, 495]);
t.resizeEdge(a, false, true, 99);
t.layout(R, 10);
is('resize', [a.rect.width, b.rect.width], [594, 396]);
t.resize(b, false, 5000);
t.layout(R, 10);
is('dimensione minima', a.rect.width, 320);
is('resize senza vicini', t.resizeEdge(a, true, true, 50), false);
swap(a, b);
is('scambio', show(t.root), 'H[b a]');

[t, a, b, c] = make('a', 'b', 'c');
t.insertBeside(a, c, true, false);
is('rilascio sopra', show(t.root), 'H[b V[a c]]');
t.insertBeside(b, c, false, true);
is('rilascio a destra', show(t.root), 'V[a H[c b]]');
is('lato', [dropSide(R, 50, 300), dropSide(R, 500, 590), dropSide(R, 500, 300)],
    [{vertical: false, forward: false}, {vertical: true, forward: true}, null]);

t = new Tree();
for (const n of ['a', 'b', 'c', 'd', 'e']) {
    t.insert(n);
    t.layout({x: 0, y: 0, width: 1600, height: 900}, 8);
}
is('divide la più grande sul lato lungo', show(t.root), 'H[V[a H[d e]] V[b c]]');
t.last = t.leaves()[1];
t.insert('f');
is('ignora la finestra attiva se è piccola', show(t.root), 'H[V[H[a f] H[d e]] V[b c]]');

[t, a, b] = make('a', 'b');
t.layout({x: 0, y: 0, width: 1601, height: 900}, 8);
t.last = a.rect.width < b.rect.width ? a : b;
const active = t.last.win;
t.insert('c');
is('a parità di spazio divide la finestra attiva', show(t.root),
    active === 'a' ? 'H[V[a c] b]' : 'H[a V[b c]]');

// larghezza e altezza indipendenti: H[a V[b c]]
[t, a, b] = make('a', 'b');
c = t.insert('c');
t.stack(c);
t.layout(R, 10);
const size = l => [l.rect.width, l.rect.height];
is('più larga', [t.resize(c, false, 50), (t.layout(R, 10), size(c))], [true, [545, 295]]);
is('più alta', [t.resize(c, true, 50), (t.layout(R, 10), size(c))], [true, [545, 345]]);
is('altezza senza vicine', t.resize(a, true, 50), false);

// minimi: nessuna finestra sotto misura, e chi non ci sta viene rifiutato
t = new Tree();
const A = {x: 0, y: 0, width: 1584, height: 852};
let placed = 0, small = 0;
for (let i = 0; i < 20; i++) {
    const min = [[500, 339], [360, 289], [420, 239]][i % 3];
    if (t.insert(`${i}`, min))
        placed++;
    t.layout(A, 8);
    small += t.leaves().filter(l => l.rect.width < l.min[0] - 1 || l.rect.height < l.min[1] - 1).length;
}
is('minimi rispettati', [small, placed >= 6, placed < 20], [0, true, true]);
const before = show(t.root), undo = t.snapshot();
t.move(t.leaves()[0], true, true);
t.stack(t.leaves()[2]);
undo();
is('annulla', show(t.root), before);

// operazioni casuali: la struttura resta coerente e senza sovrapposizioni
const rnd = n => Math.floor(Math.random() * n);
let bad = 0;
for (let run = 0; run < 300; run++) {
    const tree = new Tree(), live = [];
    for (let s = 0; s < 60; s++) {
        const leaf = live[rnd(live.length)];
        if (leaf)
            tree.last = leaf;
        switch (leaf ? rnd(7) : 0) {
        case 0: live.push(tree.insert(`${s}`)); break;
        case 1: tree.remove(leaf); live.splice(live.indexOf(leaf), 1); break;
        case 2: tree.move(leaf, !!rnd(2), !!rnd(2)); break;
        case 3: tree.stack(leaf); break;
        case 4: tree.resize(leaf, !!rnd(2), rnd(400) - 200); break;
        case 5: tree.rotate(leaf); break;
        case 6: {
            const other = live[rnd(live.length)];
            if (other !== leaf)
                tree.insertBeside(leaf, other, !!rnd(2), !!rnd(2));
            break;
        }
        }
        tree.layout({x: 0, y: 0, width: 1e6, height: 1e6}, 0);
        const all = tree.leaves();
        const area = all.reduce((sum, l) => sum + l.rect.width * l.rect.height, 0);
        const linked = n => !n.children || n.children.every(k => k.parent === n && linked(k));
        if (all.length !== live.length || !live.every(l => all.includes(l)) || !linked(tree.root) ||
            tree.root.parent || (live.length && Math.abs(area / 1e12 - 1) > 1e-6))
            bad++;
    }
}
is('operazioni casuali', bad, 0);
if (failed)
    throw new Error(`${failed} test falliti`);
