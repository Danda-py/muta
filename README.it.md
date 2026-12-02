# MUTA

> English: [README.md](README.md)

**Trascina un file, dimmi a cosa ti serve, te lo consegno pronto.**

MUTA converte file sul tuo computer, su macOS, Windows e Linux. Non c'è un formato da scegliere per forza: scegli *a cosa ti serve* ("per il web", "per la stampa", "archivio") e MUTA decide formato, qualità e cosa rimuovere. Tutto in locale, senza account, senza upload.

> Stato: **core + CLI + UI desktop + pacchetti** (milestone 3). Un solo motore di conversione dietro tutte le facciate, e installer per macOS, Windows e Linux.

## Differenza con i convertitori esistenti

| | Convertitori tipici | MUTA |
|---|---|---|
| Cosa scegli | un formato | un **intento** ("per il web", "archivio a norma") |
| Motori | uno solo, o "installa 4 programmi" | **auto-discovery** di FFmpeg: se c'è lo usa, altrimenti lo dice |
| Metadati | li conserva sempre | **EXIF/GPS rimossi** per default, con la possibilità di tenerli |
| Automazione | solo finestra | **CLI + watch folder + UI** dalla stessa base di codice |
| Privacy | "non carichiamo nulla" | nessuna richiesta di rete all'avvio, verificabile |

## Uso

```bash
npm install

# ruota desktop: l'anello sulla scrivania (si apre dalla barra di sistema)
npm run desktop

# formati e ricette
npm run cli -- formats

# cosa succede a un file, prima di convertirlo
npm run cli -- plan foto.png --intent web

# conversione singola
npm run cli -- convert foto.png --to webp

# batch con un'intenzione, in una cartella precisa
npm run cli -- convert ~/Scansioni/*.png --intent archive --out ~/Archivio --policy suffix

# documenti
npm run cli -- convert verbale.md --to docx
npm run cli -- convert contratto.pdf --to md

# strumenti rapidi (l'originale non si tocca)
npm run cli -- tool resize foto.png --width 1600
npm run cli -- tool crop foto.png
npm run cli -- tool rotate foto.png --angle 90
npm run cli -- tool blur foto.png --sigma 6
npm run cli -- tool merge parte1.pdf parte2.pdf

# operazioni PDF
npm run cli -- pdf compress contratto.pdf
npm run cli -- pdf text fattura.pdf
npm run cli -- pdf pdfa scansione.pdf      # richiede Ghostscript
npm run cli -- pdf merge parte1.pdf parte2.pdf

# archivi
npm run cli -- archive zip foto.png nota.md
npm run cli -- archive zip ~/Scansioni
npm run cli -- archive tar ~/Scansioni
npm run cli -- archive unzip archivio.zip
npm run cli -- archive untar sorgente.tar

# fogli di calcolo
npm run cli -- sheets vendite.xlsx --to csv
npm run cli -- sheets vendite.ods --to pdf

# riassunto con un modello locale (Ollama)
npm run cli -- ai verbale.pdf

# trascrizione locale (whisper.cpp) → .txt e .srt
npm run cli -- transcribe intervista.mp4

# sorveglia una cartella e converti ciò che arriva
npm run cli -- watch ~/Scansioni --intent archive --out ~/Archivio

# output per un altro programma
npm run cli -- convert foto.jpg --to avif --json
```

Policy sui conflitti: `suffix` (default, `foto (1).webp`), `overwrite`, `skip`, `fail`. L'originale non viene mai modificato.

## Interfaccia desktop

```bash
npm run desktop                     # compila e resta nella barra di sistema
npm run desktop -- --show           # mostra subito la ruota
npm run desktop -- foto.png nota.md # ruota con dei file già in attesa
```

MUTA non ha una finestra con dentro un'interfaccia: **la ruota è la finestra**. Un anello trasparente, senza cornice, sempre in primo piano, largo 340 px, che vive di quattro stati — a riposo, aperto mentre trascini, occupato mentre converte, fatto per un istante.

La ruota è una vista sul core, non una seconda implementazione: il processo principale chiama `planRoute` e `convertFile` e manda al renderer solo dati serializzabili. Il renderer non vede né Node né il filesystem.

- **Tre corone concentriche, come le marce di un cambio.** La prima dice la **famiglia** (Immagini, Documenti, PDF, Dati, Fogli, Archivi, Audio e video), la seconda l'**azione** (Converti, Ridimensiona, Ritaglia, Ruota, Sfoca, Comprimi…), la terza la **scelta precisa** (il formato, la misura, l'angolo). Ogni passo *aggiunge un anello* attorno ai precedenti e non li sostituisce: il settore che stavi puntando resta dov'era. Esempio: `Immagini → Ridimensiona → 800 px`, oppure `Documenti → Converti → DOCX`.
- **Le corone si aprono con il file ancora in mano.** Ti fermi un attimo su una famiglia e le sue azioni compaiono attorno; ti fermi su un'azione e arriva la corona dei formati. Si rilascia una volta sola, sulla scelta finale: non serve lasciare il file per scendere di marcia. Il cursore lo segue il processo principale, quindi vale con un trascinamento vero dal Finder, non solo con gli eventi della pagina.
- **Tutto entra ed esce in dissolvenza.** La ruota compare sfumando quando parte un trascinamento e sparisce così quando finisce; settori ed etichette fanno una dissolvenza incrociata tra le corone in 140–260 ms, rispettando l'impostazione di sistema «riduci il movimento».
- **Il retro** (un clic sull'hub) è la faccia degli strumenti rapidi che non dipendono dalla famiglia: Ridimensiona, Ritaglia, Ruota, Sfoca, Unisci PDF, OCR.
- **Da tastiera**: `←`/`→` (o `Tab`/`⇧Tab`) spostano il fuoco sull'anello più esterno, `Invio` o `↓` entrano nella scelta puntata, `↑` torna di una corona, `Esc` toglie l'anello più esterno e infine chiude. `Home`/`End` vanno al primo e all'ultimo, le cifre `1`…`9` saltano al settore *n*. Il fuoco da tastiera accende i settori anche a riposo, dove il mouse li tiene spenti; appena muovi il mouse torna il comando del puntatore.
- **I file restano in attesa**: mentre un file è in volo la corona non si apre sotto il puntatore (i settori si sposterebbero proprio dove stai mirando); si apre al rilascio, e i file passano da una corona all'altra senza ritrascinarli. L'hub lo dice: «2 file in attesa · clicca».
- **La ruota sotto il cursore**: il tasto globale non apre la ruota dov'era, la apre **dove sei**. Durante un trascinamento da Finder basta premerlo e la ruota compare centrata sul file, pronta a ricevere il rilascio; se è già aperta e la vuoi altrove, la sposta; se ce l'hai già sotto, la chiude.
- **La ruota che compare da sola**: appena parte un trascinamento di file — dal Finder, da Esplora file o da un file manager X11 — la ruota si apre nella sua posizione, senza premere niente. Non si apre sotto il cursore di proposito: lì riceverebbe il rilascio al posto dell'app che lo aspetta, e trascinare un file in un'altra finestra diventerebbe un lancio nella ruota. Finito il trascinamento, se nessun file è caduto dentro, si richiude; se è caduto, resta con i file in attesa. `MUTA_DRAG_WATCH=0` spegne l'aggancio.
- **Anteprima con `Spazio`**: il file in attesa si guarda dentro la ruota — immagine ridotta, prima pagina del PDF, prime righe di un testo, oppure tipo e peso per tutto il resto. Con più file le frecce passano al successivo, `Spazio` o `Esc` chiudono. Niente viene scritto su disco.
- **Il fuoco serve**: la ruota aperta dall'icona lo prende subito, quella aperta con `⌘⇧M` o durante un trascinamento no (non deve rubare la tastiera all'app davanti). Un clic sull'anello basta a darglielo, e da lì frecce e `Invio` funzionano.
- **Uno stato discreto**: mentre un lavoro gira un bordo rosso pulsa attorno a ogni schermo; quando finisce diventa arancione e un'isola nera scende dal centro in alto — sopra il notch sui Mac che ce l'hanno — con «Caricamento», la barra di avanzamento e poi «MUTA completato». Non prende clic né fuoco; si spegne dalle impostazioni (o con `MUTA_GLOW=0`). La barra dei menu di macOS sta sopra qualunque finestra, quindi il bordo parte subito sotto, non sopra l'orologio.
- **Cosa compare e cosa no**: solo formati che un motore disponibile sa davvero produrre. Audio e video resta visibile ma scrive "serve FFmpeg" se il binario non c'è, invece di sparire come se il formato non esistesse.
- **File passati all'avvio** restano in attesa dentro la ruota ("1 file · scegli famiglia"), e basta un clic su famiglia e formato. Lasciandoli al centro si usa l'intento predefinito delle impostazioni.
- **Progresso nella ruota**: percentuale al centro e arco che si chiude; alla fine un segno di spunta con quanti file sono passati. Se la ruota è nascosta mentre converte, l'esito arriva come notifica di sistema e la conversione finisce comunque.
- **Posizione e visibilità** sono ricordate: si sposta trascinandola dalla presa in alto, e il menu dell'icona ha **Ruota sempre visibile** per tenerla sul desktop.
- Niente coda da guardare e niente cartelle da scegliere: i file escono **accanto all'originale**, con il suffisso se il nome è occupato (`foto (1).webp`). L'originale non si tocca mai.
- **Retro: gli strumenti.** Clic sull'hub → le famiglie lasciano il posto a Ridimensiona, Ritaglia, Ruota, Sfoca, Unisci PDF. Con dei file in attesa basta un clic sul settore; trascinando, si rilascia direttamente sullo strumento. Altro clic sull'hub per tornare al fronte.
- **Rilascio al centro**: se lasci i file nell'hub senza toccare un settore, MUTA usa l'intento predefinito scelto nelle impostazioni (Per il web, Per la stampa…).
- **Impostazioni** dal menu dell'icona: combinazione della ruota, "resta sempre visibile", dove compare (angolo o centro) e intento del rilascio al centro. Ogni modifica si applica subito; se la combinazione è occupata la finestra lo dice e MUTA riprende la precedente.
- Gli intenti restano nel menu dell'icona e su `⌘⌥1`…`⌘⌥9`: sono la scorciatoia per chi non vuole scegliere il formato a mano.
- Ciò che richiede una scelta resta nella CLI: cartella di uscita, policy sui conflitti, metadati, parametri degli strumenti.

Per l'uso senza terminale c'è il pacchetto installabile (vedi **Packaging**); dai sorgenti resta `npm run desktop`.

### Avvio, barra di sistema e scorciatoia

All'avvio MUTA resta nella barra di sistema (menu bar su macOS, tray su Windows e Linux) e la ruota compare con **⌘⇧M** — `Ctrl+Shift+M` fuori da macOS. La stessa combinazione la nasconde, distruggendola: niente processo di rendering fermo in memoria.

```bash
npm run desktop                       # solo icona: la ruota arriva con la scorciatoia
MUTA_SHORTCUT="CommandOrControl+Alt+M" npm run desktop   # un'altra combinazione
```

Aprire l'app dalla Dock mostra la ruota; `Esci` dal menu dell'icona chiude tutto. Nascondere la ruota non chiude MUTA e non ferma una conversione già partita: i risultati finiscono su disco comunque, con la notifica a fare da resoconto.

Se ⌘⇧M è già presa da un'altra app, MUTA prova `⌘⌥M` e poi `⌘⇧U` e mostra nell'icona la combinazione che ha preso davvero; se nessuna è libera lo dice con un avviso, invece di restare muta. Una scorciatoia globale vive finché MUTA è in esecuzione: il menu dell'icona ha **Avvia al login** (macOS e Windows, solo nell'app installata) per ritrovarla dopo un riavvio, e dopo una sospensione o il blocco schermo la registrazione si riprende da sola.

**Un tasto per intento.** La ricetta numero *n* della lista prende `⌘⌥n`: `⌘⌥1` è "Per il web", `⌘⌥2` "Per la stampa", e così via fino a nove ricette. Si preme, si scelgono i file dal dialogo, la conversione parte e finisce senza aprire la ruota: i file escono accanto agli originali con il suffisso, come per la CLI, e l'esito arriva come notifica. Le stesse voci sono nel menu dell'icona sotto **Convertisci**, con la combinazione accanto. I numeri sono `⌥⌘` e non `⇧⌘` perché `⇧⌘3`, `⇧⌘4` e `⇧⌘5` appartengono già agli screenshot di macOS: una combinazione occupata lascia quella ricetta senza tasto, e il menu mostra solo quelle prese davvero.

Serve a una cosa sola: aprire MUTA deve costare poco. All'avvio non c'è nessun processo di rendering e nessuna libreria di conversione caricata, solo Electron e un'icona: **~103 MB** in tutto. La ruota si crea quando la si chiede e viene distrutta quando la si nasconde (`sharp` da sola vale decine di MB); `pdfkit`, `docx`, `mammoth` e `sharp` entrano in memoria alla prima conversione, +~90 MB nel processo principale, e restano lì finché l'app è viva: una libreria nativa caricata non si scarica.

### Accelerazione hardware e fluidità della ruota

| Stato | GPU accelerata | GPU spenta, processo separato | GPU spenta, `in-process-gpu` (default) |
|---|---|---|---|
| a riposo, solo icona | 137 MB | 131 MB | **103 MB** |
| finestra aperta | 272 MB | 260 MB | **228 MB** |
| ruota: mediana dei frame | 16,6 ms | 16,6 ms | 16,6 ms |
| ruota: p95 | 17,5 ms | 17,6 ms | 17,6 ms |
| frame oltre 34 ms (≈2 frame persi) | 0 | 0 | 0 |

Misure su macOS Intel (Electron 45): RSS di tutta la gerarchia di processi, mediana di tre avvii a sette secondi dall'avvio. La ruota è misurata con un trascinamento sintetico di 1,6 s via CDP, 96 frame per giro, anche con dodici conversioni in corso (mediana 16,7 ms, p95 17,5 ms). Il risultato è che l'accelerazione hardware non serve a questa interfaccia: la ruota è DOM e SVG, la cadenza dei frame è identica, e senza accelerazione il processo GPU scende da 35 a 29 MB; tenendolo dentro il processo principale si guadagna un processo intero, **28 MB a riposo e 32 MB con la finestra**. `MUTA_GPU=1` riaccende accelerazione e processo separato, per chi ha una ragione per farlo; il flag `in-process-gpu` è documentato da Electron ma qui è stato provato solo su macOS Intel.

## Cosa sa convertire

| Famiglia | Motore | Formati |
|---|---|---|
| Immagini | sharp (libvips, precompilato per i tre OS) + codec BMP/ICO propri | PNG, JPEG, WebP, AVIF, TIFF, GIF, SVG, BMP, ICO; ridimensiona, ritaglia quadrato, ruota, sfoca, toglie un fondo pieno → PNG trasparente |
| Documenti | pdfkit · docx · mammoth · unpdf (JavaScript puro) + lettore ODT proprio | PDF, DOCX, ODT, MD, TXT |
| Dati | parser proprio + yaml + smol-toml | JSON, YAML, CSV, TSV, XML, INI, JSONL, TOML |
| Fogli di calcolo | lettore ZIP e parser XML propri + pdfkit | XLSX, XLSM, XLTX, ODS → CSV, TSV, JSON, PDF |
| Operazioni PDF | pdf-lib · unpdf · PDF.js con canvas nativo · Ghostscript (opzionale) | Comprimi, Estrai testo, PDF/A-2b, Unisci, Pagine in PNG |
| Archivi | ZIP e TAR scritti in casa (zlib, CRC32, ustar) | Crea/Estrai ZIP, TAR, TGZ, CBZ; comprimi/apri GZ |
| Audio e video | FFmpeg di sistema (se installato) | MP3, WAV, FLAC, OGG, M4A, AAC, MP4, WebM, MKV, AVI, MOV, GIF (12 fps, 480 px); estrai audio |
| OCR | Vision di macOS (nessun binario) · Tesseract altrove se installato | immagini e PDF scansionati → `.txt` |
| AI locale | Ollama su `127.0.0.1` se in esecuzione, altrimenti il riassunto estrattivo incluso | riassunto di PDF, DOCX, MD, TXT → `<nome>.riassunto.md` |
| Trascrizione (opzionale) | whisper.cpp, se installato (`whisper-cli` + un modello `ggml`) | audio e video → `<nome>.trascrizione.txt` + `.srt` |

Ingresso e uscita non sono la stessa lista. sharp legge PNG, JPEG, WebP, AVIF, TIFF, GIF e SVG e scrive quelli più comuni; BMP e ICO sono letti e scritti da codec propri di MUTA (bitmap non compressi a 24/32 bit, ICO con dentro un PNG o un DIB). XLS (il vecchio formato binario), 7z, RAR e i formati 3D/vettoriali (OBJ, FBX, STL, PLY, GLB, GLTF, 3MF, DAE, DXF) **non sono supportati**: servono un decoder o un motore che MUTA non include. Audio e video si convertono con FFmpeg; la **trascrizione** passa da whisper.cpp quando lo installi, con il modello che scegli tu (`MUTA_WHISPER_MODEL`). MUTA non scarica pesi.

Nessun motore documento richiede LibreOffice, Pandoc o un browser headless: funziona identico sui tre sistemi operativi appena dopo `npm install`.

## Strumenti rapidi

Non convertono un formato in un altro: lavorano il file così com'è. Stanno nella ruota (secondo giro) e nella CLI (`muta tool`), e valgono le tre regole di sempre — l'originale non viene mai toccato, il risultato compare solo intero (temporaneo + rename), e se qualcosa non si può fare lo si dice prima.

| Strumento | Cosa fa | Default |
|---|---|---|
| Ridimensiona | larghezza fissa, proporzioni mantenute, **niente ingrandimenti** | 1600 px |
| Ritaglia | quadrato al centro, senza riscalare | lato corto |
| Ruota | rotazione in gradi, con dimensioni aggiornate | 90° |
| Sfoca | sfocatura gaussiana | sigma 6 |
| Sfondo | toglie un fondo pieno e lascia un PNG trasparente; con un modello ONNX (`--model`, `MUTA_BG_MODEL`) stacca anche persone e sfondi non uniformi | fondo pieno |
| Unisci PDF | pagine in fila in `unito.pdf` | tutti i PDF scelti |

Il modello ONNX è **solo su richiesta**: MUTA non include pesi e non ne scarica. Se indichi un file (`muta tool background foto.jpg --model u2net.onnx`) serve `onnxruntime-node` installato; senza modello la rimozione resta quella estrattiva, che non richiede niente.

### Archivi

Anche qui nessun binario di sistema: il **lettore ZIP** c'era già per i fogli di calcolo, e per creare archivi sono arrivati **scrittore ZIP** (deflate + CRC32) e **TAR ustar** propri.

| Operazione | Cosa fa |
|---|---|
| Crea ZIP | comprime i file scelti; se scegli una cartella, la include ricorsivamente |
| Estrai ZIP | estrae in una cartella accanto all'archivio |
| Crea TAR | come sopra, senza compressione (utile per distribuire o per `tar`) |
| Estrai TAR | estrae in una cartella accanto all'archivio |
| Crea TGZ | TAR compresso con gzip (zlib di Node): la cartella diventa un `.tgz` |
| Estrai TGZ | gunzip e poi TAR, in una cartella |
| Crea CBZ | ZIP con estensione `.cbz`, il formato dei fumetti |
| Estrai CBZ | come un ZIP |
| Comprimi GZ | un file solo, in `nome.gz` (una cartella è un errore: per quella c'è TGZ) |
| Apri GZ | riporta il file originale accanto all'archivio |

Due protezioni che contano:

- **Niente percorsi che escono.** Una voce come `../../etc/passwd` viene saltata e riportata, non scritta.
- **Niente sovrascritture.** `sorgente.tar` estratto dove esiste già `sorgente/` finisce in `sorgente (1)/`; se l'archivio contiene una sola cartella radice, l'estrazione non la duplica (`cartella/contenuto`, non `cartella/cartella/contenuto`).

Non sono gestiti 7z e RAR: richiedono un decoder dedicato.

### Operazioni PDF

Stanno nella seconda corona della famiglia **PDF** (e in `muta pdf`), perché non sono formati di uscita ma lavori sul documento.

| Operazione | Cosa fa | Note |
|---|---|---|
| Comprimi | riscrive il PDF con i flussi di oggetti, togliendo ridondanza alla struttura | non ricodifica le immagini; se il file è già ottimizzato **non scrive niente** e dice «già compatto». Prova: 32 KB → 16,5 KB, 30 pagine intatte |
| Estrai testo | `.txt` con il testo di tutte le pagine (`unpdf`) | un PDF scansionato senza testo dà errore, non un file vuoto |
| PDF/A-2b | delega la conversione a Ghostscript | il settore compare ma scrive «serve Ghostscript» se `gs` non è nel PATH; su questa macchina non c'è, quindi non è dichiarata verificata |
| Unisci | pagine in fila in `unito.pdf` | accetta solo PDF e lo dice |

Il nome del risultato dice cosa è stato fatto (`foto-ridimensionata.png`, `foto-quadrato.png`, `foto-90gradi.png`, `foto-sfocata.png`), e un secondo passaggio non sovrascrive il primo: `foto-ridimensionata (1).png`. Gli strumenti immagine accettano i formati che `sharp` sa scrivere; per gli altri il file viene saltato e lo si vede nel risultato, invece di produrre un file rotto.

## Fogli di calcolo

XLSX e ODS sono archivi ZIP con XML dentro: MUTA li legge con un lettore ZIP e un parser XML propri (`src/core/zip.ts`, `src/core/xml.ts`), quindi non servono Office, LibreOffice né binari di sistema. L'esportazione è in **CSV** o **TSV** (primo foglio), **JSON** (tutti i fogli, uno per chiave) o **PDF** (una pagina per foglio, tabella leggibile anche stampata). Stringhe condivise, celle inline, colonne e righe ripetute di ODS sono gestite; un foglio vuoto è un errore chiaro, non un file di zero byte.

XLSM e XLTX passano dallo stesso lettore: sono ZIP con lo stesso XML, cambia l'estensione. Manca XLS, che è binario (BIFF).

### Documenti: cosa sopravvive

| Rotta | Perdi |
|---|---|
| MD/TXT → PDF | impaginazione semplice, niente immagini |
| MD/TXT → DOCX | immagini e tabelle markdown |
| DOCX → MD | tabelle complesse e immagini (segnaposto al loro posto) |
| DOCX → TXT | ogni formattazione |
| PDF → TXT/MD/DOCX | impaginazione, tabelle e immagini: si ricostruisce dal testo |

La rotta e le perdite sono calcolate prima di convertire, e la CLI/UI le mostrano.

## Watch

```bash
# converti tutto ciò che arriva in una cartella
npm run cli -- watch ~/Scansioni --intent archive --out ~/Archivio

# sottocartelle, con un'intenzione diversa per cartella e un log delle conversioni
npm run cli -- watch ~/Cassetti --recursive \
  --intent web \
  --rule "stampa=print" --rule "bollette=archive" --rule "**/fatture=ufficio" \
  --log ~/muta-conversioni.jsonl

# converti anche quello che c'è già
npm run cli -- watch ~/Scansioni --intent archive --existing
```

Una scansione al secondo invece di `fs.watch` (che su Linux non è ricorsivo e su macOS perde eventi sotto carico). Un file viene convertito solo quando dimensione e data restano ferme per un giro: chi sta ancora copiando non si ritrova un file convertito a metà. I file che il sorvegliante ha prodotto lui stesso vengono ignorati, così `.png → .webp` non innesca un ciclo. `--existing` converte anche quello che trova all'avvio.

**Regole per sottocartella.** `--rule "cartella=intento"` (o un formato al posto dell'intento) è ripetibile e vince la prima che combacia. Il pattern guarda la cartella del file, relativa alla radice sorvegliata: `*` vale per un livello, `**` per quanti se ne vuole, `""` per la radice. Senza regola valgono `--intent`/`--to` globali.

**Log.** Ogni conversione aggiunge una riga JSON (`time`, `status`, `source`, `output`, `bytes`, `warnings`, `error`, `rule`) al file indicato con `--log`; senza, in `<config>/logs/watch.log`. Serve a rispondere a "che fine ha fatto quel file?" senza guardare il terminale, e a contare cosa è stato convertito. `--no-log` lo disattiva.

## Ricette

Le ricette sono JSON leggibile: si esportano, si versionano, si condividono.

```bash
npm run cli -- recipes list                 # incorporate + importate
npm run cli -- recipes export web --out web.muta.json
npm run cli -- recipes import mia.json      # nella libreria dell'utente
npm run cli -- recipes remove mia
npm run cli -- convert nota.md --intent mia
```

La libreria vive in `~/Library/Application Support/MUTA/recipes` (macOS), `%APPDATA%\MUTA\recipes` (Windows), `$XDG_CONFIG_HOME/muta/recipes` (Linux); `MUTA_CONFIG_DIR` la sposta altrove. Una ricetta che punta a un formato inesistente viene rifiutata all'import, e non si possono sovrascrivere le ricette incorporate.

## Packaging

```bash
npm run dist:mac     # dmg + zip
npm run dist:win     # installer NSIS + portable
npm run dist:linux   # AppImage + tar.gz
npm run dist:dir     # solo l'app non impacchettata (per provare velocemente)
```

Gli artefatti finiscono in `release/`. Configurazione in `electron-builder.config.cjs`, icona in `build/`, entitlement macOS in `build/entitlements.mac.plist`.

**Il pacchetto va costruito sul sistema operativo che lo userà.** sharp porta un binario nativo per piattaforma e architettura: incrociare le build produce applicazioni che si aprono ma non convertono immagini. per questo ogni pacchetto va costruito sulla macchina che lo userà.

**Firma.** Le credenziali si passano dall'ambiente, mai dal repository:

| Piattaforma | Variabili | Cosa serve |
|---|---|---|
| macOS | `CSC_LINK`, `CSC_KEY_PASSWORD` | certificato *Developer ID Application* |
| macOS (notarizzazione) | `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID` | si attiva da sola quando ci sono tutte e tre |
| Windows | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | certificato di firma del codice (o Azure Trusted Signing) |
| Linux | `GPG_PRIVATE_KEY`, `GPG_PASSPHRASE` nel workflow | l'AppImage si firma con GPG: il `.asc` viaggia accanto al file |

Senza certificati electron-builder salta la firma senza fallire: il pacchetto si installa e funziona, ma su un'altra macchina macOS richiede "Apri" dal menu contestuale e su Windows compare l'avviso di SmartScreen. L'architettura seguita è quella della macchina che costruisce: per distribuire sia Intel sia Apple Silicon servono due build (o i binari `@img` di entrambe installati).

## Com'è fatto

```
src/core/
  types.ts        contratto dei motori: input/output/costo/nota
  formats.ts      catalogo formati (id stabile, usato nelle ricette)
  planner.ts      rotta più economica, max 3 passi, cosa perdi
  recipes.ts      intenti, libreria utente, import/export
  output.ts       nomi liberi, conflitti, temp + rename atomica
  convert.ts      job, coda con concorrenza, eventi per la UI
  watch.ts        polling delle cartelle, file stabili, niente cicli
  engines/        image (sharp) · document (pdfkit/docx/mammoth/unpdf) · data · external (FFmpeg)
    catalog.ts    metadati leggeri dei motori: cosa sanno fare, senza caricarli
    binary.ts     ricerca dei binari di sistema (FFmpeg)
src/cli.ts        interfaccia a riga di comando
src/desktop/      main.ts (ruota + tray + scorciatoie + IPC) · queue.ts (coda) · plan.ts (pianificazione) · wheel.ts (geometria)
  renderer/       ring.html · ring.css · ring.ts: la ruota, cioè tutta la UI
  assets/         icone della barra di sistema        preload.cjs (ponte IPC)
build/            icona e entitlements macOS
electron-builder.config.cjs   dmg/zip · nsis/portable · AppImage/tar.gz, firma da ambiente
release/          i pacchetti costruiti su questa macchina
test/             planner, output, conversioni end-to-end, documenti, watch (+ regole e log), ricette, catalogo dei motori, coda UI
```

Tre regole non negoziabili, le stesse che rendono affidabile un convertitore:

1. **L'input non si tocca.** Mai. La conversione è sempre una copia.
2. **Nessun file a metà.** Si scrive su un temporaneo nella stessa cartella e si pubblica con una rename.
3. **Niente promesse vuote.** I formati che nessun motore disponibile sa produrre sono disabilitati, non nascosti e non promessi.

## Cosa c'è e cosa manca

**C'è**

- **La ruota è la finestra**: anello trasparente sempre in primo piano, bersaglio di rilascio.
- **La ruota che compare da sola al trascinamento**: macOS usa il pasteboard di trascinamento, senza permessi; Windows `SetWinEventHook` filtrato sulle finestre di Esplora file; Linux X11 le notifiche XFixes su `XdndSelection`. Provato su macOS; su Windows e Linux l'aggancio c'è ma non è stato provato qui.
- **Più file insieme**: coda con stato per file, annulla singolo e annulla tutto.
- **Il risultato accanto all'originale**: policy `suffix` di default, poi `overwrite`/`skip`/`fail`.
- **Ricette e intenti** incorporati e importabili in JSON, con cartelle sorvegliate (`muta watch`, regole per sottocartella e log).
- **Dati strutturati**: JSON, YAML, CSV, TSV, XML, INI, JSONL.
- **Immagini, documenti, PDF**: sharp, pdfkit, docx, mammoth, unpdf — senza LibreOffice né Pandoc; ODT letto con il lettore ZIP di casa.
- **Audio e video**: FFmpeg di sistema, se installato; trascrizione con whisper.cpp, riassunto con Ollama o con il motore incluso.
- **Aggiornamenti**: controllo opt-in con electron-updater, spento di default e solo nell'app installata; richiede pacchetti firmati (macOS) perché Squirrel li accetti.
- **Barra di sistema** con scorciatoia globale e un tasto per intento.
- **Strumenti rapidi**: ritaglia, ruota, ridimensiona, sfoca, unisci PDF — nella ruota e in CLI.
- **Fogli di calcolo**: XLSX, XLSM, XLTX e ODS → CSV, TSV, JSON, PDF senza Office.
- **Operazioni PDF**: comprimi, estrai testo, PDF/A (con Ghostscript), unisci, pagine in PNG, OCR.
- **Archivi**: crea/estrai ZIP, TAR, TGZ e CBZ, comprimi/apri GZ, senza binari esterni.

**Manca**

1. **Wayland**: un compositor Wayland non permette a un'app di sapere che un'altra ha cominciato un trascinamento. Lì resta il gesto «trascina, premi il tasto, rilascia».
2. Rimozione dello sfondo: serve un modello dedicato.
3. PDF/A-2b con un validatore vero: Ghostscript la produce, ma senza verifica la conformità non si dichiara.
4. Archivi 7z e RAR, e 3D/vettoriale (OBJ, FBX, STL, PLY, GLB, 3MF, DAE, DXF).
5. XLS (binario).
6. Controllo aggiornamenti firmati.

La regola resta quella di sempre: niente compare nel menu finché un motore non sa davvero produrlo.

## Verifiche

```bash
npm run typecheck
npm test
npm run build
```

## Prossimi passi

1. Certificati reali e notarizzazione attiva: i pacchetti oggi si costruiscono senza firma.
2. Aggiornamenti automatici firmati (electron-updater) sopra gli stessi artefatti.
3. Integrazioni native: Quick Action macOS, menu contestuale Windows 11, script Nautilus.
4. Ruota sopra qualunque finestra, non solo sopra MUTA: oggi il trascinamento si vede solo dentro l'app.
5. Il tasto di un intento che prende i file già selezionati nel Finder, invece di chiederli: su macOS è una Quick Action, sugli altri sistemi no.
6. Altri motori dietro lo stesso contratto: archivi, 3D, EPUB.
