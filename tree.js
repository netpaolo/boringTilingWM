// SPDX-FileCopyrightText: 2026 Paolo Raccuglia
// SPDX-License-Identifier: GPL-3.0-or-later

// Albero di tiling in stile i3. Nessuna dipendenza da GNOME: si prova con `make test`.
//
// Foglia:      {win, min, parent, weight, rect}
// Contenitore: {children, vertical, parent, weight, size}
// `weight` è relativo ai fratelli; `size` sono i pixel divisi tra i figli.

// sotto queste misure una finestra è inutilizzabile, anche se l'app le accetta
const MIN_WIDTH = 320;
const MIN_HEIGHT = 200;

/** Divide `size` pixel secondo i pesi, senza scendere sotto i minimi. */
function share(size, weights, mins) {
    const totalMin = mins.reduce((a, b) => a + b, 0);
    let exact;
    if (totalMin >= size) {
        exact = mins.map(m => m * size / totalMin);
    } else {
        const fixed = new Set();
        for (;;) {
            let room = size, weight = 0;
            weights.forEach((w, i) => (fixed.has(i) ? (room -= mins[i]) : (weight += w)));
            exact = weights.map((w, i) => (fixed.has(i) ? mins[i] : room * w / weight));
            const small = exact.findIndex((v, i) => !fixed.has(i) && v < mins[i]);
            if (small < 0)
                break;
            fixed.add(small);
        }
    }
    // arrotonda ai pixel interi mantenendo la somma
    let sum = 0, done = 0;
    return exact.map(v => {
        sum += v;
        const length = Math.round(sum) - done;
        done += length;
        return length;
    });
}

const container = (vertical, children = []) => {
    const node = {children, vertical, parent: null, weight: 1, size: 0};
    children.forEach(c => (c.parent = node));
    return node;
};

/** Scambia di posto due foglie, anche di alberi diversi. */
export function swap(a, b) {
    const [pa, pb] = [a.parent, b.parent];
    const [ia, ib] = [pa.children.indexOf(a), pb.children.indexOf(b)];
    pa.children[ia] = b;
    pb.children[ib] = a;
    [a.parent, b.parent] = [pb, pa];
    [a.weight, b.weight] = [b.weight, a.weight];
}

export class Tree {
    constructor(vertical = false) {
        this.root = container(vertical);
        this.area = null; // spazio disponibile, noto dopo il primo layout()
        this.gap = 0;
        this.last = null; // ultima foglia col focus: a parità di spazio si divide questa
    }

    leaves(node = this.root) {
        return node.children ? node.children.flatMap(c => this.leaves(c)) : [node];
    }

    /**
     * Aggiunge una finestra dividendo la più grande sul lato più lungo (a parità,
     * quella attiva); se non ci sta, prova l'altro lato e poi le altre, a scendere.
     * Restituisce null se non c'è posto senza scendere sotto le misure minime.
     */
    insert(win, min = [0, 0]) {
        const leaf = {win, min, parent: null, weight: 1, rect: null};
        const leaves = this.leaves();
        if (!leaves.length) {
            this._attach(leaf, this.root, 0);
            this.last = leaf;
            return leaf;
        }

        const near = leaves.includes(this.last) ? this.last : leaves.at(-1);
        const surface = l => (l.rect ? l.rect.width * l.rect.height : 0);
        const targets = leaves.filter(l => l !== near).sort((x, y) => surface(y) - surface(x));
        // tolleranza: finestre uguali possono differire di qualche pixel per l'arrotondamento
        const rank = targets.findIndex(l => surface(l) * 0.99 <= surface(near));
        targets.splice(rank < 0 ? targets.length : rank, 0, near);
        const places = targets.flatMap(target => {
            const {rect, parent} = target;
            const vertical = rect ? rect.height > rect.width : parent.vertical;
            return [{target, vertical}, {target, vertical: !vertical}];
        });
        // prima dove basta lo spazio della finestra divisa, poi stringendo le altre
        for (const place of [...places.filter(p => this._hasRoom(p, leaf)), ...places]) {
            const undo = this.snapshot();
            this.insertBeside(leaf, place.target, place.vertical, true);
            if (this.fits()) {
                this.last = leaf;
                return leaf;
            }
            undo();
            leaf.parent = null;
        }
        return null;
    }

    _hasRoom({target, vertical}, leaf) {
        if (!target.rect)
            return false;
        const size = [target.rect.width, target.rect.height];
        const [a, b] = [this._minOf(target), this._minOf(leaf)];
        const along = vertical ? 1 : 0;
        return a[along] + b[along] + this.gap <= size[along] && b[1 - along] <= size[1 - along];
    }

    /** Misure minime [larghezza, altezza] di una foglia o di un contenitore. */
    _minOf(node) {
        if (!node.children)
            return [Math.max(MIN_WIDTH, node.min[0]), Math.max(MIN_HEIGHT, node.min[1])];
        const mins = node.children.map(c => this._minOf(c));
        const along = node.vertical ? 1 : 0;
        const result = [0, 0];
        result[along] = mins.reduce((sum, m) => sum + m[along], this.gap * (mins.length - 1));
        result[1 - along] = Math.max(...mins.map(m => m[1 - along]));
        return result;
    }

    /** Le finestre ci stanno tutte senza sovrapporsi? */
    fits() {
        if (!this.area || this.leaves().length < 2)
            return true;
        const [width, height] = this._minOf(this.root);
        return width <= this.area.width && height <= this.area.height;
    }

    /** Fotografa la struttura; la funzione restituita la ripristina. */
    snapshot() {
        const {root, last} = this;
        const saved = [];
        const visit = node => {
            saved.push([node, {...node, ...node.children && {children: [...node.children]}}]);
            node.children?.forEach(visit);
        };
        visit(root);
        return () => {
            saved.forEach(([node, state]) => Object.assign(node, state));
            this.root = root;
            this.last = last;
        };
    }

    remove(leaf) {
        const {parent} = leaf;
        this._detach(leaf);
        this._cleanup(parent);
        if (this.last === leaf)
            this.last = null;
    }

    /**
     * Raggruppa la foglia con la vicina, nel verso opposto a quello in cui sono
     * affiancate. Se è già in un gruppo, la tira fuori.
     */
    stack(leaf) {
        const {parent} = leaf;
        if (parent.parent) {
            const outer = parent.parent;
            this._detach(leaf);
            this._attach(leaf, outer, outer.children.indexOf(parent) + 1);
            this._cleanup(parent);
            return;
        }
        if (parent.children.length < 3) {
            parent.vertical = !parent.vertical;
            return;
        }
        const i = parent.children.indexOf(leaf);
        const sibling = parent.children[i ? i - 1 : 1];
        if (sibling.children) {
            this._detach(leaf);
            this._attach(leaf, sibling, sibling.children.length);
        } else {
            this.insertBeside(leaf, sibling, !parent.vertical, i > 0);
        }
    }

    /** Mette la foglia (nuova o già nell'albero) su un lato di `target`. */
    insertBeside(leaf, target, vertical, forward) {
        const from = leaf.parent;
        if (from) {
            this._detach(leaf);
            this._cleanup(from);
        }
        let {parent} = target;
        if (parent.children.length === 1) {
            parent.vertical = vertical;
        } else if (parent.vertical !== vertical) {
            const node = container(vertical, [target]);
            node.parent = parent;
            node.weight = target.weight;
            target.weight = 1;
            parent.children[parent.children.indexOf(target)] = node;
            parent = node;
        }
        this._attach(leaf, parent, parent.children.indexOf(target) + (forward ? 1 : 0));
    }

    rotate(leaf) {
        leaf.parent.vertical = !leaf.parent.vertical;
    }

    /** Sposta la foglia; false se è già al bordo del monitor. */
    move(leaf, vertical, forward) {
        let aligned = false;
        for (let child = leaf, p = leaf.parent; p; child = p, p = p.parent) {
            if (p.vertical !== vertical)
                continue;
            const i = p.children.indexOf(child);
            if (child !== leaf) {
                // esce dal proprio contenitore
                const from = leaf.parent;
                this._detach(leaf);
                this._attach(leaf, p, forward ? i + 1 : i);
                this._cleanup(from);
                return true;
            }
            aligned = true;
            const sibling = p.children[forward ? i + 1 : i - 1];
            if (!sibling)
                continue;
            if (sibling.children) {
                this._detach(leaf);
                const atStart = sibling.vertical === vertical && forward;
                this._attach(leaf, sibling, atStart ? 0 : sibling.children.length);
                this._cleanup(p);
            } else {
                swap(leaf, sibling);
            }
            return true;
        }
        if (aligned || this.leaves().length < 2)
            return false;

        // nessun contenitore ha questo verso: ne crea uno alla radice
        const from = leaf.parent;
        this._detach(leaf);
        const old = this.root;
        leaf.weight = old.weight = 1;
        this.root = container(vertical, forward ? [old, leaf] : [leaf, old]);
        this._cleanup(from);
        return true;
    }

    /** Sposta di `px` il bordo della foglia; false se non può muoversi. */
    resizeEdge(leaf, vertical, forward, px) {
        const along = vertical ? 1 : 0;
        for (let child = leaf, p = leaf.parent; p; child = p, p = p.parent) {
            const sibling = p.children[p.children.indexOf(child) + (forward ? 1 : -1)];
            if (p.vertical !== vertical || !sibling || !p.size)
                continue;
            // i pesi diventano le misure reali, che possono differire per i minimi
            p.children.forEach(c => (c.weight = c.length));
            const shrink = Math.min(0, this._minOf(child)[along] - child.length);
            const extend = Math.max(0, sibling.length - this._minOf(sibling)[along]);
            const delta = Math.max(shrink, Math.min(extend, px));
            if (!delta)
                continue; // vicina già al minimo: prova il gruppo più esterno
            child.weight += delta;
            sibling.weight -= delta;
            return true;
        }
        return false;
    }

    /** Allarga (o alza) la foglia di `px`, dal lato che ha spazio. */
    resize(leaf, vertical, px) {
        return this.resizeEdge(leaf, vertical, true, px) ||
            this.resizeEdge(leaf, vertical, false, px);
    }

    /** Assegna `rect` a ogni foglia, rispettando finché possibile i minimi. */
    layout(area, gap) {
        this.area = area;
        this.gap = gap;
        this._layout(this.root, area);
    }

    _layout(node, rect) {
        if (!node.children) {
            node.rect = rect;
            return;
        }
        const {children} = node;
        const [pos, len, along] = node.vertical ? ['y', 'height', 1] : ['x', 'width', 0];
        node.size = Math.max(children.length, rect[len] - this.gap * (children.length - 1));
        const lengths = share(node.size, children.map(c => c.weight),
            children.map(c => this._minOf(c)[along]));
        let start = rect[pos];
        children.forEach((child, i) => {
            child.length = lengths[i];
            this._layout(child, {...rect, [pos]: start, [len]: lengths[i]});
            start += lengths[i] + this.gap;
        });
    }

    _attach(node, parent, index) {
        const {children} = parent;
        node.weight = children.length
            ? children.reduce((s, c) => s + c.weight, 0) / children.length : 1;
        node.parent = parent;
        children.splice(index, 0, node);
    }

    _detach(node) {
        node.parent.children.splice(node.parent.children.indexOf(node), 1);
        node.parent = null;
    }

    /** Elimina i contenitori rimasti vuoti o con un solo figlio. */
    _cleanup(node) {
        const {parent, children} = node;
        if (parent && children.length < 2) {
            const i = parent.children.indexOf(node);
            if (children.length) {
                children[0].weight = node.weight;
                children[0].parent = parent;
            }
            parent.children.splice(i, 1, ...children);
            this._cleanup(parent);
        } else if (!parent && children.length === 1 && children[0].children) {
            this.root = children[0];
            this.root.parent = null;
        }
    }
}

/** Punto di rilascio su `rect`: un lato {vertical, forward}, o null al centro. */
export function dropSide(rect, x, y) {
    const fx = (x - rect.x) / rect.width, fy = (y - rect.y) / rect.height;
    const side = [
        [fx, {vertical: false, forward: false}], [1 - fx, {vertical: false, forward: true}],
        [fy, {vertical: true, forward: false}], [1 - fy, {vertical: true, forward: true}],
    ].reduce((a, b) => (b[0] < a[0] ? b : a));
    return side[0] < 0.3 ? side[1] : null;
}
