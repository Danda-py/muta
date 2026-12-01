# Parità con FLIP

FLIP 1.0.1 (The Tiny Foundry, GPL-3.0-only, Windows 10/11 x64, .NET 10) è il riferimento
funzionale. MUTA ne segue le funzioni senza copiarne il codice, e deve restare su macOS,
Windows e Linux.

Questo file è la lista di controllo: ogni funzione di FLIP, lo stato in MUTA, e cosa serve
per arrivarci. Una riga «fatto» significa che esiste, è provata da un test o da una verifica
manuale riportata nel README; una riga «manca» significa che non c'è, e non è simulata.

## Ruota e gesto

| Funzione FLIP | Stato | Cosa serve |
|---|---|---|
| Ruota di formati sotto il cursore | **fatto** | la ruota **è** la finestra: anello trasparente sempre in primo piano, bersaglio di rilascio |
| Due facce, fronte e retro | **fatto** | fronte: famiglie, azioni e scelte; retro: gli strumenti rapidi. Si gira con un clic sull'hub |
| Tre corone che si aggiungono (famiglia → azione → scelta) | **fatto** | concentriche, nessuna sostituzione: la prima resta al suo posto quando si apre la seconda e la terza. `Esc` toglie solo l'anello esterno; i file restano in attesa tra un anello e l'altro |
| Ruota che segue il cursore su più schermi | **fatto** | il tasto la centra sul cursore, dentro lo schermo in cui si trova; se è già aperta e la vuoi altrove la sposta, se ce l'hai sotto la chiude |
| Tasto-gesto durante il trascinamento da Esplora file/Finder | **fatto** | trascina dal Finder, premi `⌘⇧M`: la ruota si apre sotto il cursore e riceve il rilascio. Verificato che il tasto globale arriva con il mouse premuto; il rilascio da Finder in sé non è riproducibile con eventi sintetici, quindi è da provare a mano |
| Sottocorone che si aprono con il file ancora in mano | **fatto** | il processo principale segue il cursore di sistema ogni 60 ms e manda al renderer la posizione relativa alla finestra; sostando 260 ms su un settore con figli si apre la corona successiva, senza rilasciare il file. Non dipende più dagli eventi `dragover` della pagina, che con un trascinamento vero non arrivavano in modo affidabile |
| Animazioni e transizioni | **fatto** | dissolvenza della finestra all'apertura e alla chiusura (140 ms), settori ed etichette a cascata con curva elastica, settore che si accende durante l'attesa (260 ms), centro che risponde ai cambi di stato, arco di avanzamento animato, anteprima in dissolvenza; `prefers-reduced-motion` rispettato |
| Ruota che si apre da sola, senza premere niente | **fatto** (macOS) / parziale (Windows, Linux) | un aiutante per piattaforma riconosce l'inizio del drag: su macOS il pasteboard di trascinamento (`src/desktop/dragwatch.ts`), senza permesso Accessibilità; su Windows `SetWinEventHook` fuori processo, filtrato sulle finestre di Esplora file; su Linux X11 le notifiche XFixes su `XdndSelection`. Wayland non espone un equivalente. La ruota si apre dove sta, non sotto il cursore, così non ruba il rilascio all'app sotto. Provato su macOS (drag simulato con il pasteboard: `start`/`end`, testo ignorato; aiutante ~23 MB di RSS); su Windows e Linux l'aggancio non è stato provato qui |
| Tasto configurato (frecce, Spazio, `<>`, altra lettera) | **fatto** | la schermata impostazioni cambia la combinazione; se è occupata lo dice e riprende la precedente |
| Cambiare formato o strumento | **fatto** | famiglie con due anelli interni e retro con gli strumenti; da tastiera frecce, `Tab`/`⇧Tab`, `Home`/`End`, cifre `1`…`9`, `Invio` o `↓` entrano, `↑` e `Esc` tornano indietro; la rotellina gira la corona più profonda |
| Esc annulla il gesto | **fatto** | rilasciare fuori dall'anello non fa nulla, e la ruota lo dice |
| Più file insieme | **fatto** | un rilascio con più file li converte tutti nella stessa coda |
| Formato diverso per ogni file in una finestra dedicata | manca | servirebbe una lista per file: MUTA converte con un intento per rilascio |
| Progresso nella ruota (arco, percentuale, spunta) | **fatto** | arco che si chiude, percentuale al centro, spunta e conteggio a fine lavoro |
| Ruota aperta durante conversioni lunghe | **fatto** | resta visibile con l'avanzamento; se la nascondi, l'esito arriva come notifica |

## Strumenti

| Funzione FLIP | Stato | Cosa serve |
|---|---|---|
| QuickLook con Spazio (3D, palette, testo, onde) | parziale | `Spazio` apre l'anteprima del file in attesa: immagine, prima pagina del PDF, prime righe dei testi, scheda con tipo e peso per il resto (`src/core/preview.ts`). Mancano i modi 3D, tavolozza e onde, che vogliono i rispettivi motori |
| Ritaglia, ruota, ridimensiona, sfoca | **fatto** | `src/core/tools.ts` (sharp), secondo giro della ruota e `muta tool`; test in `test/tools.test.ts` |
| Unisci PDF | **fatto** | pdf-lib: pagine in fila in `unito.pdf`, accetta solo PDF e lo dice |
| Comprimi PDF | **fatto** | riscrittura con flussi di oggetti (pdf-lib), niente ricodifica immagini; «già compatto» invece di una copia inutile |
| Estrai testo da PDF | **fatto** | `unpdf`, tutte le pagine in un `.txt`; un PDF senza testo è un errore |
| PDF/A-2b | parziale | delega a Ghostscript e il settore lo dice quando `gs` manca; qui non è installato, quindi la conformità non è verificata con un validatore |
| Pagina PDF come immagine | **fatto** | operazione «Pagine»: PDF.js rasterizza ogni pagina in PNG a scala 2 con `@napi-rs/canvas`; test in `test/pdf.test.ts`, CLI `muta pdf pages` |
| Rimuovi sfondo | manca | modello locale (es. onnxruntime + U2Net) e un download separato |
| OCR (estrazione testo) | **fatto** | su macOS Vision via osascript (nessun binario, ~1 s a pagina in modalità veloce); altrove Tesseract se nel PATH, altrimenti la voce non compare. Un PDF che ha già testo non passa dall'OCR. Test in `test/ocr.test.ts`, CLI `muta ocr` |
| Trascrizione con Whisper (TXT/SRT) | **fatto** (opzionale) | `src/core/transcribe.ts`: whisper.cpp (`whisper-cli`) + un modello `ggml-*.bin` trovato in `~/.cache/whisper`, `~/whisper.cpp/models`, Homebrew o indicato con `MUTA_WHISPER_MODEL`. Produce `<nome>.trascrizione.txt` e `.srt`; la voce è disabilitata e spiega cosa manca se non c'è. Test con un finto `whisper-cli` in `test/transcribe.test.ts` |
| Bundle ZIP di più file | **fatto** | corona Archivi: Crea ZIP/TAR da più file o da una cartella, con i propri scrittori ZIP e TAR |

## Formati

| Famiglia FLIP | Stato in MUTA | Note |
|---|---|---|
| Immagini PNG, JPEG, WebP, TIFF, GIF, AVIF | **fatto** | sharp |
| Immagini BMP, ICO | **fatto** | lettura e scrittura: decodificatori in `src/core/engines/raster.ts` (BMP 24/32 bit non compresso, ICO con PNG o DIB), encoder in `image.ts` (BMP 24 bit, ICO con PNG, lato massimo 256 px); test in `test/raster.test.ts` e `test/convert.test.ts` |
| PDF, DOCX, Markdown, TXT | **fatto** | pdfkit, docx, mammoth, unpdf; anche PDF → TXT |
| ODT | **fatto** | `src/core/odt.ts`: l'ODT è uno ZIP con `content.xml`, letto con il lettore ZIP di casa; titoli e paragrafi diventano Markdown, tabelle e immagini sono dichiarate come perdita. Test in `test/odt.test.ts` |
| Dati JSON, YAML, CSV, TSV, XML, INI, JSONL, TOML | **fatto** | parser propri + `yaml` + `smol-toml`, nessuna dipendenza di sistema |
| Fogli XLSX, ODS → PDF/CSV/TSV/JSON | **fatto** | lettore ZIP e parser XML propri (`src/core/zip.ts`, `xml.ts`), esportazione in `sheets.ts`; test in `test/sheets.test.ts` |
| Fogli XLSM, XLTX | **fatto** | stesso lettore ZIP/XML di XLSX: `SHEET_SOURCE` in `src/core/sheets.ts`; test in `test/sheets.test.ts` |
| Fogli XLS | manca | è binario (BIFF): serve un parser dedicato |
| 3D OBJ, FBX, STL, PLY, GLB, GLTF, 3MF, DAE | manca | serve una libreria di conversione 3D (gltf-transform copre solo GLB/GLTF) |
| Vettoriale SVG, DXF | parziale | SVG è letto in ingresso e rasterizzato da `sharp` (SVG → PNG/JPEG/…); non si scrive SVG e DXF richiede un parser dedicato |
| Archivi ZIP e TAR (crea ed estrai) | **fatto** | `src/core/archives.ts`: scrittore ZIP (deflate + CRC32) e TAR ustar, estrazione con protezione dai percorsi ostili; test in `test/archives.test.ts` |
| Archivi GZ, TGZ, CBZ | **fatto** | TGZ = TAR + gzip (zlib di Node), CBZ = ZIP con altra estensione, GZ = un file solo; estrazione inclusa. Test in `test/archives.test.ts` |
| Archivi 7z, RAR | manca | serve un decoder dedicato |
| Audio e video MP3, WAV, MP4, WebM | **fatto** | FFmpeg di sistema, se installato |
| Audio e video FLAC, OGG, M4A, AAC, MKV, AVI, MOV; estrazione audio | parziale | catalogo, mappatura e azione «Estrai audio» (MP3/WAV/FLAC/M4A/OGG) ci sono, ma qui FFmpeg non è installato: senza una prova vera la riga resta parziale, non «fatto» |

## App e distribuzione

| Funzione FLIP | Stato | Cosa serve |
|---|---|---|
| Barra di sistema con icona e menu | **fatto** | ruota, intenti, avvio al login, esci |
| Scorciatoia globale per mostrare la ruota | **fatto** | ⌘⇧M con fallback e ripresa dopo sospensione |
| Un tasto per intento | **fatto** | ⌘⌥1…⌘⌥9, senza aprire la ruota |
| Cartelle sorvegliate | **fatto in CLI** | `muta watch` con regole e log; manca nella ruota |
| Preset e ricette | **fatto** | intenti incorporati e ricette importabili in JSON |
| Schermata impostazioni | **fatto** | combinazione, sempre visibile, posizione (angolo/centro), intento del rilascio al centro |
| Controllo aggiornamenti | manca | serve una release pubblica da interrogare |
| Microsoft Store / installer firmato | manca | certificati e account Store; oggi dmg/zip/nsis senza firma |
| Voce nel menu contestuale di Windows 11 | manca | richiede l'installer e una DLL shell extension |
| Undo che ripristina gli originali | manca | gli originali non vengono mai toccati; l'undo riguarderebbe i file prodotti |
| Accessibilità (selezione con lo sguardo, Tobii) | manca | hardware e API dedicate |

## Dove MUTA è già oltre

- **Tre sistemi operativi** con lo stesso codice, non solo Windows.
- Nessun runtime .NET, nessun LibreOffice, nessun Pandoc: il core è TypeScript e i motori
  sono npm o binari opzionali.
- **CLI completa** (`convert`, `plan`, `watch`, `recipes`, `formats`) oltre alla ruota.
- **Ricette come file** esportabili/importabili, con validazione dei formati promessi.
- **Costo a riposo** misurato: ~103 MB, processo GPU spento; la ruota aperta costa ~200 MB.
- **Strumenti e fogli di calcolo senza binari esterni**: sharp per le immagini, pdf-lib per unire i PDF, lettore ZIP e parser XML propri per XLSX/ODS. Niente LibreOffice, niente Office.
- Nessuna promessa vuota: un formato compare nella ruota solo se un motore disponibile
  sa produrlo.

## Ordine di lavoro proposto

1. **Formato preciso** nella ruota, dopo il giro degli strumenti: per chi l'intento non lo basta.
2. **Audio/video completo** (FLAC, OGG, M4A, AAC, MKV, AVI, MOV, estrazione audio) con
   FFmpeg installato e una matrice di prove vere.
3. **OCR, Whisper e rimozione sfondo**: modelli locali da scaricare a parte, con un opt-in esplicito.
4. **3D/vettoriale e 7z/RAR**: librerie 3D e un decoder per i formati compressi che restano; ZIP, TAR, TGZ, CBZ e GZ sono fatti.
5. **Aggiornamenti e firma**, quando esistono release pubbliche e certificati.
