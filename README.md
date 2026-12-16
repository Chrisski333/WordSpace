# WordSpace 0.3.2

Textverarbeitung aus der Office-Suite **PAD Office**, geschrieben mit Electron, HTML und JavaScript.
WordSpace ist der Nachfolger von TextPAD (C++/Qt) und übernimmt dessen Oberfläche und Funktionen
schrittweise. Lizenz: GNU General Public License v3 oder neuer.

> **Status:** Version 0.3.2 (frühe Entwicklungsversion, erste Etappe der Umstellung auf Electron).
> Die Grundfunktionen sind vorhanden; was aus TextPAD noch fehlt, steht unter „Noch offen“.

## Starten und bauen

Voraussetzung: Node.js 20 oder neuer.

```bash
npm install
npm start
```

Installationspakete (im Ordner `dist/`):

```bash
npm run dist:win     # Windows: Installer (NSIS) und ZIP
npm run dist:mac     # macOS: DMG und ZIP (Universal, Apple silicon und Intel)
npm run dist:linux   # Linux: AppImage, DEB und tar.gz
```

Bei jedem Push baut GitHub Actions die Pakete für alle drei Systeme (Reiter „Actions“ → Lauf →
„Artifacts“). Ein Tag `v*` hängt sie zusätzlich an das Release dieses Tags. Die Programme sind nicht
signiert: Unter Windows erscheint beim ersten Start die SmartScreen-Warnung („Weitere Informationen“ →
„Trotzdem ausführen“); unter macOS beim ersten Start mit Rechtsklick → „Öffnen“ starten.

Tests: `npm test` (prüft u. a., dass alle Texte der Oberfläche übersetzt sind).

## Funktionen (Stand 0.3.2)

| Bereich | Stand |
|---|---|
| Menüband wie in TextPAD: Tabs *Start*, *Einfügen*, *Referenzen*, *Layout*, *Überprüfen*, *Ansicht*; Gruppen mit Namen, große und kleine Schaltflächen, Formatvorlagen-Galerie; Kontext-Tabs *Tabelle* und *Bild*; einklappbar | umgesetzt |
| Datei-Ansicht (Backstage): Neu, Öffnen, Speichern, Speichern unter, PDF-Export, Drucken, Einstellungen, zuletzt verwendete Dokumente | umgesetzt |
| Schnellzugriff (Speichern, Rückgängig, Wiederholen), Statusleiste mit Seite, Wörtern, Ansichten und Zoom-Regler | umgesetzt |
| Eigenes Symbol-Set (SVG-Vorlagen aus TextPAD), passt sich hellem und dunklem Design an | umgesetzt |
| Oberfläche in sieben Sprachen: Deutsch, Englisch, Französisch, Italienisch, Niederländisch, Portugiesisch, Spanisch | umgesetzt |
| Drucklayout mit echten Seiten: Absätze werden zwischen zwei Zeilen auf die nächste Seite umbrochen; Seitenumbruch (Strg+Eingabe) | umgesetzt |
| Kopf- und Fußzeilen (für alle Seiten, erste Seite, gerade Seiten), direkt auf der Seite bearbeitbar (Doppelklick in den Rand); Seitenzahlen `{PAGE}`/`{PAGES}` in den Formaten 1, I, i, a, A mit Startnummer | umgesetzt |
| Zoom 10–500 % (Regler, −/+, Strg+Mausrad, Seitenbreite) | umgesetzt |
| Ansichten: Lesen, Seitenlayout (Druck), Weblayout, Gliederung (Überschriften als Baum, Klick springt zur Stelle) | umgesetzt |
| Zeichenformat: Schriftart (Liste der installierten Schriften), Größe, fett, kursiv, unterstrichen, durchgestrichen, hoch-/tiefgestellt, Kapitälchen, Unterschneidung, Zeichenabstand, Schrift- und Markierungsfarbe; Schriftart-Dialog (Strg+D) mit Unterstreichungsart und -farbe, überstrichen, Groß-/Kleinschreibung, Skalierung und OpenType-Funktionen: Ligaturen, Ziffernformen und -abstand, Stilsätze 1–20, kontextbezogene Alternativen, Brüche, Ordinalzeichen, Null mit Schrägstrich, Zierbuchstaben, Formen für Großbuchstaben (gespeichert in `.wsd`/`.txtp` und DOCX) | umgesetzt |
| Absatzformat: Ausrichtung, Zeilenabstand, Abstand vor/nach, Einzüge | umgesetzt |
| Listen wie in Word: Bibliotheken für Aufzählungszeichen, Nummerierung und mehrstufige Listen (Teilschaltflächen im Menüband), „Neues Aufzählungszeichen definieren“ (Symbol, Schrift, Farbe), „Neues Zahlenformat definieren“ (Zahlenformat, Text um die Nummer, Ausrichtung), „Neue mehrstufige Liste definieren“ (9 Ebenen: Format, Startwert, Nummern übergeordneter Ebenen, rechtliche Nummerierung, Ausrichtung, Einzug, Zeichen nach der Nummer, Schrift, fett, Farbe, Größe), Listeneinzüge anpassen, Listenebene ändern, Nummerierungswert festlegen, neu beginnen mit 1 / Nummerierung fortsetzen (auch über Absätze hinweg), Tab/Umschalt+Tab, Eingabe in leerem Element beendet die Liste, Rücktaste entfernt die Nummer, automatische Listen beim Tippen; Einfügen von Text und Listen in Listen ohne überlagerte Nummern; Definitionen bleiben in `.wsd`/`.txtp`, DOCX, ODT, RTF und HTML erhalten | umgesetzt |
| Formatvorlagen wie in Word: *Standard*, *Kein Leerraum*, *Überschrift 1–6*, *Titel*, *Untertitel*, *Zitat*, *Intensives Zitat*, *Listenabsatz*, *Beschriftung*, *Fußnotentext*, *Endnotentext*, *Kopfzeile*, *Fußzeile*; Zeichenformatvorlagen *Schwache Hervorhebung*, *Hervorhebung*, *Intensive Hervorhebung*, *Fett*, *Schwacher/Intensiver Verweis*, *Buchtitel*, *Fußnoten-/Endnotenzeichen*, *Link*; eigene Absatz- und Zeichenvorlagen; Formatvorlagenkatalog mit Vorschau, Dialog „Formatvorlage ändern“ (Schrift, Kapitälchen/Großbuchstaben, Zeichenabstand, Ausrichtung, Abstände, Einzüge, Rahmen, Schattierung, „Keinen Abstand zwischen Absätzen gleicher Formatierung“, Vorschau); Vorlagen bleiben in `.wsd`/`.txtp`, DOCX, ODT und RTF erhalten (Word- und LibreOffice-Namen werden erkannt) | umgesetzt (0.3.2) |
| Farbauswahl wie in Word: Designfarben mit Abstufungen (heller/dunkler), Standardfarben, zuletzt verwendete Farben, „Automatisch“/„Keine Farbe“, Dialog „Weitere Farben“ mit Wabenpalette und benutzerdefinierten Farben (RGB/HSL, Hex); für Schrift-, Unterstreichungs-, Zellen-, Rahmen-, Form- und Listenfarben | umgesetzt (0.3.2) |
| Weitere Listenformate wie in Word: 01/001/0001, 1st, Eins, Erste (in allen sieben Sprachen), ①, Chicago-Symbole; Bildaufzählungszeichen, kursive Nummern, „Liste neu beginnen nach“ | umgesetzt (0.3.2; RTF kennt kein Format 001 und speichert es als 01) |
| Tabellen: einfügen (Raster), Zeilen/Spalten einfügen und löschen, Zellen verbinden und teilen, Spaltenbreite, Zeilenhöhe, Zellfarbe, Rahmen, vertikale Ausrichtung, Kopfzeile wiederholen, Export als XLSX, ODS, XLS (Excel 97–2003) und CSV mit Zahlen, verbundenen Zellen, Zellfarben und fetter Kopfzeile | umgesetzt |
| Bilder: einfügen, Größe, drehen, spiegeln, zuschneiden, Textumfluss; Formen (Rechteck, Ellipse, Dreieck, Raute, Stern, Pfeil) als Bild | umgesetzt |
| Links, Inhaltsverzeichnis aus den Überschriften (erneut ausführen aktualisiert es) | umgesetzt |
| Fuß- und Endnoten: einfügen (Strg+Alt+F / Strg+Alt+D), automatische Nummerierung (1, I, a, A oder Symbole), Bearbeiten direkt auf der Seite (Klick auf die Marke; Esc oder Klick auf die Nummer springt zurück); Fußnoten am Ende ihrer Seite, Endnoten nach dem Text – am Bildschirm, im Druck und im PDF gleich | umgesetzt (in `.wsd`/`.txtp`; HTML und Text hängen die Noten an den Text an) |
| Suchen und Ersetzen (Groß-/Kleinschreibung beachten, alle ersetzen) | umgesetzt |
| Seite einrichten: A4, A3, A5, Letter, Legal, individuell; Hoch-/Querformat; Ränder | umgesetzt |
| Rechtschreibprüfung beim Tippen mit Vorschlägen im Kontextmenü (Wörterbücher von Chromium, Sprache in den Einstellungen) | umgesetzt |
| Literaturverwaltung: Quellen verwalten (Buch, Artikel, Kapitel, Webseite, …), Import/Export BibTeX und RIS, Zitate (Autor–Jahr oder Nummern, mit Seitenangabe; Doppelklick bearbeitet), Literaturverzeichnis; gespeichert in .wsd/.txtp (kompatibel mit TextPAD) | umgesetzt |
| Audio und Video im Dokument (MP3, WAV, OGG, FLAC, M4A, MP4, WebM, …, bis 40 MB): als Bild im Text (Player-Leiste bzw. erstes Videobild), Abspielen per Doppelklick oder „Abspielen“; gespeichert in .wsd/.txtp (kompatibel mit TextPAD) | umgesetzt |
| Textspalten (Layout → Spalten): bis zu vier Spalten je Abschnitt, Abstand, Trennlinie, ausgeglichene Spalten am Abschnittsende; für das ganze Dokument, den Abschnitt oder ab einem Absatz (neue Seite); in der Seitenansicht, beim Drucken und im PDF; gespeichert in .wsd/.txtp (wie TextPAD), DOCX, ODT und RTF (lesen und schreiben) | umgesetzt |
| Bilder links/rechts mit Textumfluss sowie hinter oder vor dem Text (mit der Maus verschiebbar); in DOCX, ODT und .wsd/.txtp gespeichert | umgesetzt |
| Grammatikprüfung beim Tippen (blau markiert): doppelte Wörter, mehrere Leerzeichen, Leerzeichen vor bzw. fehlend nach Satzzeichen, Kleinbuchstabe am Satzanfang, Klammern ohne Gegenstück; Korrektur und „Ignorieren“ im Kontextmenü | umgesetzt |
| Vorlesen (Sprachausgabe des Systems), Wörter zählen | umgesetzt |
| Dateiformate: WordSpace-Dokument `.wsd` (XML), TextPAD-Dokument `.txtp` (lesen und schreiben; Teile, die WordSpace noch nicht kennt, z. B. Quellen und Medien, bleiben beim Speichern erhalten), HTML, Text (UTF-8/UTF-16, Windows-1252) | umgesetzt |
| Word-Dokumente `.docx` lesen und schreiben: Formatvorlagen (Standard, Überschriften, eigene), Zeichen- und Absatzformat, Listen (auch mehrstufig, mit Startnummer), Tabellen (verbundene Zellen, Breiten, Farben, Rahmen), Bilder, Links, Seitenumbrüche, Fuß- und Endnoten (mit Zahlenformat), Kopf- und Fußzeilen mit Seitenzahlen, Seitenformat und Ränder | umgesetzt (Bilder werden beim Speichern im Text eingebettet, nicht schwebend; Änderungsverfolgung, Textfelder und Textspalten aus Word werden noch nicht übernommen) |
| OpenDocument-Texte `.odt` lesen und schreiben (LibreOffice, OpenOffice): Formatvorlagen, Zeichen- und Absatzformat, Listen, Tabellen mit verbundenen Zellen, Bilder (auch mit Textumfluss), Links, Seitenumbrüche, Fuß- und Endnoten, Kopf- und Fußzeilen mit Seitenzahlfeldern, Seitenformat | umgesetzt (Änderungsverfolgung, Textfelder und Bereiche mit Spalten werden noch nicht übernommen) |
| Rich Text Format `.rtf` lesen und schreiben: Formatvorlagen, Zeichen- und Absatzformat, Listen (Listentabellen von Word und ältere `\pn`-Nummerierung), Tabellen mit verbundenen Zellen, Farben und Rahmen, Bilder (PNG/JPEG), Links, Seitenzahlfelder, Fuß- und Endnoten, Kopf- und Fußzeilen, Seitenformat; Zeichensätze und Unicode | umgesetzt |
| E-Books `.epub` (EPUB 3) lesen und schreiben: beim Schreiben ein Kapitel mit Formatvorlagen als CSS, Bildern, Noten und Inhaltsverzeichnis aus den Überschriften; beim Lesen alle Kapitel in Lesereihenfolge mit Bildern (kopiergeschützte Bücher werden abgelehnt) | umgesetzt |
| Word 97–2003 `.doc` lesen: Text, Überschriften, Zeichenformat (fett, kursiv, unterstrichen, Größe, Schrift, Farbe, Hervorhebung, hoch/tief), Absatzformat, Listen, Tabellen mit verbundenen Zellen, Links, Fuß- und Endnoten, Seiteneinrichtung, Textspalten, Kopf- und Fußzeilen mit Seitenzahlen, eingebettete und umflossene Bilder (PNG, JPEG, BMP); als `.doc` benannte RTF- und DOCX-Dateien werden erkannt | umgesetzt (WMF-/EMF-Grafiken werden übersprungen; gespeichert wird in einem anderen Format) |
| PDF-Export (mit Lesezeichen aus den Überschriften und Tags) und Drucken: die Seiten erscheinen genau wie in der Seitenansicht, mit Kopf- und Fußzeilen und Noten | umgesetzt |
| Codeansicht für Quelltexte (CSS, JavaScript, PHP, C, C++, C#, Rust, Python, Swift, XML, TeX): feste Schriftbreite, Zeilennummern, Syntaxhervorhebung (hell und dunkel), Einrückung bei Enter, Tab/Umschalt+Tab, Suchen und Ersetzen, Zeile/Spalte, Zeilen und Zeichen in der Statusleiste; Zeilenenden bleiben erhalten | umgesetzt (einfacher Scanner wie in TextPAD, kein vollständiger Parser; HTML-Dateien öffnen als Dokument) |
| Kommentare: zu markiertem Text hinzufügen, im Bereich neben den Seiten bearbeiten, beantworten, als erledigt markieren, löschen, vorheriger/nächster; Name aus den Einstellungen; gespeichert in `.wsd`/`.txtp`, DOCX (mit Antworten und Status), ODT (mit Antworten und Status) und RTF | umgesetzt |
| Rückgängig/Wiederholen, Nachfrage beim Schließen ungespeicherter Dokumente, Dateien per Doppelklick oder Kommandozeile öffnen | umgesetzt |

## Noch offen

Aus TextPAD noch nicht übernommen (folgt in den nächsten Etappen):

- DOCX/ODT: Änderungsverfolgung, Textfelder
- Textspalten mit unterschiedlichen Breiten werden gespeichert, aber gleich breit angezeigt
- Eigener PDF-Leser und -Editor sowie PDF/A und frei wählbare PDF-Versionen (Umstellung des C++-Codes aus TextPAD)
- Diktieren
- Signierte Installationspakete

## Aufbau

- `app/main/` – Hauptprozess: Fenster, Dateizugriff (nur auf ausgewählte Dateien), Einstellungen,
  PDF-Export und Drucken, Kontextmenü mit Rechtschreibvorschlägen.
- `app/renderer/` – Oberfläche: Menüband (`ribbon.js`), Editor (`editor.js`, `history.js`), Seiten und
  Seitenumbruch (`pages.js`), Formatvorlagen (`styles.js`), Tabellen, Bilder, Suchen, Dialoge,
  Dateiformate (`formats/`), Übersetzungen (`locales/`, erzeugt).
- `tools/` – Übersetzungstabelle `data.txt` mit `make-locales.js`, Symbol-Vorlagen `icons/icons.py` mit `gen_icons.py`.

## Lizenz

GNU General Public License, Version 3 oder neuer (siehe `LICENSE`).
