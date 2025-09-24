# bioladen*/Weiling Händler-Extractor — v3.9.1

- 50 km **erzwingen + verifizieren** (Select + hidden).
- **Alle Typen an** (Bioläden, Marktstände, Lieferservice).
- **DETAILS-Loop**: Klickt *jede* Details-Schaltfläche sequentiell, wartet Modal, parst, schließt.
- **Parsing** (Name, Straße, PLZ, Ort, Telefon, E-Mail, Webseite).
- **Periodisches Push**: Nach jeder PLZ werden neue Datensätze ins Dataset geschrieben (Migration-safe).

## Input (optional)
```json
{ "zips": ["20095","80331","50667","60311","70173"] }
```
Ohne Input werden genau diese PLZ verwendet.
