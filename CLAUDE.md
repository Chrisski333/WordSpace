# WordSpace – Hinweise für Claude Code

WordSpace ist die Textverarbeitung von PAD Office (GPL-3.0-or-later), gebaut mit Electron, HTML und
JavaScript (ES-Module im Renderer, CommonJS im Hauptprozess, keine weiteren Laufzeit-Abhängigkeiten).
Vorgänger war TextPAD (C++/Qt); dessen Funktionen werden schrittweise übernommen. Stand und offene
Punkte stehen in `README.md` (Deutsch).

## Arbeitsweise

- Code und Kommentare auf Englisch, README und Antworten an den Nutzer auf Deutsch.
- Nach Änderungen `npm test` ausführen; die App mit `npm start` prüfen.
- README.md bei neuen Funktionen nachführen (Tabelle „Funktionen“, Abschnitt „Noch offen“).
- Das Repository ist öffentlich: keine persönlichen Daten, Zugangsdaten oder lokalen Pfade einchecken.

## Sicherheit

- Renderer mit `contextIsolation`, `sandbox`, ohne `nodeIntegration`; Zugriff nur über `window.ws`
  (`app/main/preload.js`). Neue Funktionen des Hauptprozesses dort und in `main.js` (IPC) ergänzen.
- Dateien liest und schreibt der Hauptprozess nur, wenn der Nutzer sie ausgewählt hat
  (Dialog, Liste der zuletzt verwendeten Dateien, Kommandozeile).
- Eingelesenes HTML läuft immer durch `sanitizeFragment` (`app/renderer/sanitize.js`, Positivlisten).

## Übersetzungen

- Oberfläche in sieben Sprachen: de, en, fr, it, nl, pt, es. Texte im Code mit `t('English text')`.
- Quelle: `tools/data.txt`, eine Zeile je Text: `Englischer Quelltext|de|fr|it|nl|pt|es`.
- `npm run locales` erzeugt `app/renderer/locales/*.js` und meldet fehlende Texte als `MISSING '<Text>'`;
  fehlende Zeilen in `data.txt` ergänzen, bis `ok` erscheint. Die erzeugten Dateien nicht von Hand ändern.

## Symbole

- SVG-Vorlagen in `tools/icons/icons.py` (Platzhalter `{fg}`, `{bg}`, `{ac}`, `{rd}` für Farben).
- `npm run icons` (`python tools/gen_icons.py`) schreibt `app/renderer/icons.js` und `build/icon.svg`;
  `build/icon.png` (512 px) daraus erzeugen. `icons.js` nicht von Hand ändern.

## Architektur (Kurzüberblick)

- `editor.js` – Editor auf `contentEditable`, Auswahl als Zeichen-Offsets, eigenes Rückgängig (`history.js`).
- `pages.js` – Seitenansicht: Blätter hinter dem Text, Seitenumbruch durch Abstände bzw. `.ws-push`-Elemente
  zwischen Zeilen; `cleanForSave` entfernt diese Hilfen vor dem Speichern.
- `notes.js` – Fuß- und Endnoten: Der Text einer Note steht im Attribut `data-note` ihrer Marke
  (`<sup class="ws-note">`), so wirken Rückgängig und Kopieren ohne Extra-Verwaltung. `pages.js` reserviert Platz
  für die Fußnoten jeder Seite und stellt die Noten zum Bearbeiten dar (`Editor.areas`).
- `print.js` – Druck und PDF: jede Seite genau wie in der Seitenansicht (Absätze an den Hilfs-Abständen geteilt).
- `formats/` – `txtp.js` (WordSpace `.wsd` und TextPAD `.txtp`, gleiches XML; unbekannte Abschnitte bleiben
  roh erhalten), `html.js`, `text.js`, `zip.js` (ZIP lesen/schreiben mit `CompressionStream`, Grenzen gegen
  ZIP-Bomben), `docx-read.js` und `docx-write.js` (Word), `odt-read.js` und `odt-write.js` (OpenDocument), `rtf-read.js` und `rtf-write.js` (RTF), `epub.js` (EPUB), `doc-read.js` (Word 97–2003: Compound File, Piece Table, CHPX/PAPX, SEPX, Kopf-/Fußzeilen, Bilder aus PICF und OfficeArt), `sheet.js` (Tabellen-Export XLSX/ODS/XLS/CSV). Maße: Längen in px (96 dpi), Schriftgrößen in pt,
  Seiten in mm; in DOCX Twips (1/1440 Zoll, px = Twips/15), halbe Punkte für Schriftgrößen, EMU für Bilder.
- `code.js` (Codeansicht: Scanner für die Syntaxhervorhebung, `CodeView` mit Textfeld über eingefärbtem `<pre>`; `doc.kind` 'rich' oder 'code'),
  `comments.js` (Kommentare: Markierung `<span data-comment="id">`, Speicher `Comments`, Bereich `CommentsPane`), `bibliography.js` (Literaturverwaltung: `Library`, BibTeX/RIS, Zitat `<span data-cite="schlüssel;…|seite|id" class="ws-cite" contenteditable="false">`, Verzeichnis `<p data-bibliography>`; Dialoge in `bibliography-ui.js`), `columns.js` (Textspalten: Abschnitt `<div class="ws-columns" data-columns="TPCOL1|…">`, in der Seitenansicht CSS-Mehrspaltensatz mit `column-height`/`column-wrap`, eine Zeile je Seite; Umwandlung für .txtp, DOCX, ODT, RTF), `media.js` (Audio und Video: `MediaStore`, Bild `<img data-media="id">`, Abspieler `MediaPlayer`), `grammar.js` (Grammatikregeln, Markierung über die CSS Custom Highlight API `::highlight(ws-grammar)`, eigenes Kontextmenü), `typography.js` (OpenType-Funktionen: `font-feature-settings` ↔ Attribut `features` „liga=0,tnum=1“), `styles.js` (Formatvorlagen wie in Word: Absatz- und Zeichenvorlagen, eingebaute Vorlagen mit Word-IDs/-Namen `WORD_STYLE_IDS`/`WORD_STYLE_NAMES`, `builtInIdOf` erkennt Word- und LibreOffice-Namen; Absatzvorlage `data-style` am Block, Zeichenvorlage `<span data-style>`), `colors.js` (Farbauswahl wie in Word: `colorPalette`, `colorButton`, `moreColorsDialog`), `numwords.js` (Zahlwörter und Ordnungszahlen für Listenformate in sieben Sprachen), `tables.js`, `images.js`, `find.js`, `dialogs.js`, `ribbon.js`, `ui.js`.
- `lists.js` – Listen wie in Word: `<ol>/<ul>/<li>` bleiben, die oberste Liste trägt die Definition (9 Ebenen, JSON) in `data-list`,
  `data-continue` setzt die vorige Liste fort, `li[value]` setzt einen Nummerierungswert. `renumberLists` berechnet die Nummern
  (`li[data-marker]`, gezeichnet über `::before`, CSS-Variablen `--wsl-*`), `repairLists` räumt ungültige Verschachtelung auf
  (z. B. nach dem Einfügen); `cleanForSave` entfernt die berechneten Attribute. Dialoge in `lists-ui.js`.
- `app.js` – Befehle, Menüband, Statusleiste, Backstage, Öffnen/Speichern.
