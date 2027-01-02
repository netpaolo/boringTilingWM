<p align="center">
  <img src="icon.png" width="128" alt="">
</p>

<h1 align="center">Boring Tiling WM</h1>

[English](README.md) | Italiano

*An essential Vibe Cooked Tiling WM for GNOME*, di Paolo Raccuglia.

Tiling essenziale in stile i3 per GNOME Shell 51: apri le finestre e si dispongono
da sole, senza sovrapporsi.

![Quattro finestre affiancate; quella attiva ha il bordo blu](screenshots/griglia.png)

- [Installazione](#installazione)
- [Come funziona](#come-funziona)
- [Scorciatoie](#scorciatoie)
- [Mouse](#mouse)
- [Finestre flottanti](#finestre-flottanti)
- [Finestre massimizzate e a schermo intero](#finestre-massimizzate-e-a-schermo-intero)
- [Preferenze](#preferenze)
- [Sviluppo](#sviluppo)

## Installazione

Serve GNOME Shell 51. Scarica il file `.zip` dall'[ultima
release](https://github.com/netpaolo/boringTilingWM/releases/latest) e, dalla cartella in
cui l'hai salvato, esegui:

    gnome-extensions install --force boringTilingWM@netpaolo.github.io.shell-extension.zip

Poi esci dalla sessione, rientra ed esegui:

    gnome-extensions enable boringTilingWM@netpaolo.github.io

I testi seguono la lingua del sistema: italiano, o inglese per tutte le altre.

Non tenerla attiva insieme a Forge o ad altre estensioni di tiling.

Per rimuoverla, disattivala prima, così le impostazioni di GNOME tornano com'erano:

    gnome-extensions disable boringTilingWM@netpaolo.github.io
    gnome-extensions uninstall boringTilingWM@netpaolo.github.io

## Come funziona

Ogni nuova finestra va dove c'è più spazio: divide la più grande sul lato più lungo, o
quella attiva a parità di dimensioni.

Nessuna finestra scende sotto la misura minima della sua app. Se la più grande non si
può dividere, la nuova va dove c'è posto. Se lo schermo è pieno resta libera, sopra la
griglia, e si affianca da sola appena si libera spazio.

Con il tiling attivo lo snap di GNOME (trascinamento ai bordi laterali e
`Super+Sinistra/Destra`) è spento; trascinare sul bordo alto massimizza ancora.
È spenta anche la massimizzazione automatica delle nuove finestre grandi. Disattivando il
tiling o l'estensione tutto torna com'era.

L'estensione non ricorda le dimensioni delle finestre: una finestra che esce dalla griglia, o che
è lì quando spegni il tiling, resta com'è, e da quel momento se ne occupa GNOME.

## Scorciatoie

| Tasti | Azione |
|---|---|
| `Ctrl+Super+Frecce` | sposta il focus, anche tra monitor e sulle flottanti |
| `Ctrl+Shift+Super+Frecce` | sposta la finestra, anche tra monitor |
| `Super+B` | impila la finestra con la vicina; ripremuto, la separa |
| `Super+E` | alterna righe e colonne |
| `Super+=` / `Super+-` | più larga / più stretta |
| `Shift+Super+=` / `Shift+Super+-` | più alta / più bassa |
| `Super+T` | app flottante o affiancata |
| `Super+Y` | attiva o disattiva il tiling |

Si cambiano tutte dalle [preferenze](#preferenze), che rifiutano una combinazione già
usata da un'altra azione e possono ripristinare quelle predefinite.

Se un comando non è possibile, per esempio perché le finestre non ci starebbero, la
finestra lampeggia di rosso.

Per esempio, `Super+B` su Orologi, la terza di tre colonne, la impila sotto File:

| Prima | Dopo `Super+B` |
|---|---|
| ![Tre finestre in tre colonne](screenshots/impila-prima.png) | ![Orologi sotto File, nella stessa colonna](screenshots/impila-dopo.png) |

## Mouse

Trascina una finestra su un'altra: l'area evidenziata mostra dove finirà.
Trascina un bordo per ridimensionare: le vicine si adattano.
Trascina una finestra sul bordo alto dello schermo per massimizzarla, come di solito in GNOME.

| Vicino a un lato: si affianca lì | Al centro: le due si scambiano |
|---|---|
| ![È evidenziata la metà sinistra della finestra di destinazione](screenshots/trascina-lato.png) | ![È evidenziata tutta la finestra di destinazione](screenshots/trascina-centro.png) |

## Finestre flottanti

`Super+T` toglie l'app dalla griglia e la tiene sempre sopra.

![Orologi flottante sopra due finestre affiancate](screenshots/flottante.png)

Vale per tutta l'app: tutte le sue finestre, anche quelle aperte in seguito o dopo un
riavvio, restano fuori dalla griglia finché non ripremi `Super+T` su una di esse, o togli
l'app dall'elenco nelle [preferenze](#preferenze).
Su dialoghi e finestre a dimensione fissa vale solo per quella finestra.

Le finestre sganciate hanno un [bordo](#bordo) di un altro colore. Se la finestra era l'unica
affiancata sullo schermo, si riduce e va al centro.

Dialoghi, finestre a dimensione fissa e finestre "sempre in primo piano" restano
libere da sole.

## Finestre massimizzate e a schermo intero

Restano nel loro desktop e coprono le altre, conservando il posto nella griglia: quando le
ripristini sono di nuovo dov'erano. Le flottanti restano sopra una finestra massimizzata, ma
non sopra una a schermo intero.

- Se apri, sposti o riapri da minimizzata una finestra dove ce n'è una massimizzata,
  quest'ultima smette di esserlo e le due si affiancano. Non se la finestra che arriva è
  flottante. Una finestra a schermo intero si affianca solo quando ne esce.
- Se sposti una finestra massimizzata, o la riapri da minimizzata, dove ce ne sono altre
  affiancate, si affianca a loro.

## Preferenze

Il pulsante "Tiling" nelle impostazioni rapide accende e spegne il tiling; la freccia
accanto apre il menu con le preferenze.

<img src="screenshots/menu.png" width="400" alt="Menu Tiling nelle impostazioni rapide: Tiling attivo, Preferenze, About">

<img src="screenshots/preferenze.png" width="560" alt="Finestra delle preferenze, sezione Generale">

Più in basso, nella stessa finestra, ci sono le scorciatoie.

### Bordo

La finestra attiva è evidenziata da un bordo del colore principale di GNOME, che si può
disattivare. Quelle sganciate con `Super+T` hanno un colore a parte, arancione se non lo
cambi. Il bordo si può togliere anche solo alle flottanti. Lo spessore è regolabile: 0 lo
nasconde.

### Centra la finestra singola

Una finestra sola nel desktop resta al centro senza essere ridimensionata, e si può spostare
e ridimensionare liberamente. Se era affiancata, tiene la dimensione che aveva nella griglia.

![Una sola finestra al centro dello schermo](screenshots/singola.png)

## Sviluppo

Per installarla dai sorgenti serve anche gettext (per `msgfmt`): esegui `make install`
nella cartella del progetto, poi esci dalla sessione e rientra. `make uninstall` la
rimuove.

`make pack` crea il file `.zip` da pubblicare.

`make test` esegue i test dell'albero con `gjs`, senza avviare GNOME Shell.

`make test-shell` prova l'estensione in GNOME Shell separate e senza schermo, con uno e due
monitor: apre finestre, le massimizza, le trascina e controlla dove finiscono. Non tocca la
tua sessione.

| File | Contenuto |
|---|---|
| `tree.js` | albero e geometria, senza dipendenze da GNOME |
| `wm.js` | collega l'albero alle finestre |
| `highlight.js` | bordo della finestra attiva e lampeggio dei comandi rifiutati |
| `snap.js` | spegne e ripristina lo snap e la massimizzazione automatica di GNOME |
| `extension.js` | scorciatoie e pulsante nelle impostazioni rapide |
| `prefs.js` | preferenze |
| `about.js` | testi della finestra About |
| `stylesheet.css` | stile del bordo, dell'anteprima di trascinamento e del lampo rosso |
| `test/` | test dell'albero e, in `test/shell/`, dentro GNOME Shell |
| `po/` | traduzioni |
| `schemas/` | impostazioni e valori predefiniti |
| `metadata.json` | dati dell'estensione; il numero di versione è in `version-name` |

### Traduzioni

I testi nel codice sono in inglese; le traduzioni stanno in `po/`. Dopo aver cambiato
un testo, `make po` aggiorna i file `.po` da completare. Per una nuova lingua copia
`po/messages.pot` in `po/<lingua>.po`, imposta `Language` nell'intestazione e traduci:
`make install` compila e installa tutto.

## Licenza

Copyright (C) 2026 Paolo Raccuglia. Distribuita con licenza GNU GPL 3.0 o
successiva (GPL-3.0-or-later): vedi [`LICENSE`](LICENSE).
