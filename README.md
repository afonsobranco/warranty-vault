# Warranty Vault

**Live:** https://afonsobranco.github.io/warranty-vault/

A small, private web app for receipts and warranties. Photograph the receipt when you buy something. The app then shows when each warranty ends and how long you have to return the item. Everything stays on your device: there are no accounts and no servers.

- **Items:** name, store, purchase date, price, category (editable list), serial number, notes, condition (new or used), warranty length, an optional extended-warranty end date, and any number of receipt and product photos. Photos can come from the camera (`capture="environment"`) or the gallery.
- **Portuguese defaults:** new items start with the legal guarantee and the online withdrawal period (see below). Every value can be changed per item. You also enter the shop's own return window (e.g. 30 days) yourself.
- **Overview:** return windows closing soon, warranties ending in the next 30 or 90 days, and how many items are covered, all with "ends in 23 days" style labels.
- **Items:** active and expired lists, search (name, store, serial, notes) and filters by category and store.
- **Photos:** shrunk on the device with a canvas (longest side 1600 px, JPEG quality 0.8, plus a 320 px thumbnail) and stored in IndexedDB. Tap a photo to see it full screen, with pinch, double-tap, wheel and button zoom.
- **Claims:** "Share for a claim" sends the item's details and receipt photos through the Web Share API, so you can pass them to the store or brand. Where sharing isn't available, the text is copied and the receipt can be downloaded.
- **Calendar reminders:** export an `.ics` file for one item or all items. It holds all-day events for each warranty end and return deadline, with alerts at 09:00 (by default 30 days and 1 week before a warranty ends, and 2 days before a return window closes). UIDs are stable, so re-importing updates the events.
- **Backup:** one ZIP file holds every item and photo. Import checks the file, shows a preview, then merges or replaces your data. The app shows a gentle "last backup 40 days ago" reminder.
- **Storage:** the app asks the browser to keep the data persistent (`navigator.storage.persist()`) and shows how much space is used.
- Undo for deletes, a first-run empty state with optional examples, light and dark mode (follows the system, with a toggle), and an installable PWA that works fully offline. Built phone first. Numbers and dates use pt-PT formatting; the interface is in English.

## Portuguese legal defaults and sources

| Default | Rule | Source |
|---|---|---|
| 3 years (36 months) for new goods | The seller is responsible for any lack of conformity that appears within 3 years of delivery, for goods bought from 1 January 2022 | Decreto-Lei 84/2021, art. 12(1) |
| 18 months for used goods | For used goods the 3 years can be reduced to 18 months, but only by agreement between the parties. Without that agreement the 3 years apply. Goods sold as refurbished keep the 3 years. | Decreto-Lei 84/2021, art. 12(3) |
| 2 years (1 year used) before 2022 | Purchases before 1 January 2022 stay under the previous regime | Decreto-Lei 67/2003 |
| 14 days for online and other distance purchases | Right of withdrawal without giving a reason, counted from when you receive the goods | Decreto-Lei 24/2014, art. 10 |

The warranty and the withdrawal period are counted from the delivery date when you enter one, and from the purchase date otherwise. A shop's own return window is counted from the purchase date. Periods counted in months that land on a missing day end on the last day of the month, so a purchase on 29 Feb 2024 with 3 years ends on 28 Feb 2027.

Sources checked in December 2026:

- [Decreto-Lei 84/2021, Diário da República](https://diariodarepublica.pt/dr/detalhe/decreto-lei/84-2021-172938301)
- [APCMC circular 149/2021](https://www.apcmc.pt/wp-content/uploads/Circular-149-2021.pdf) (summarises art. 12 of DL 84/2021, including the 18-month rule for used goods and the refurbished exception)
- [Morais Leitão legal alert on DL 84/2021](https://www.mlgts.pt/xms/files/site_2018/Newsletters/2021/Direitos_do_consumidor_na_compra_e_venda_de_bens_moveis_e_imoveis_e_de_conteudos_e_servicos_digitais_-_Legal_Alert.pdf)
- [VdA flash, November 2021: consumer rights in the sale of goods](https://www.vda.pt/xms/files/05_Publicacoes/2021/Flash/VdA_-_Direitos_do_Consumidor_na_Compra_e_Venda_de_Bens_-Novembro_2021-.pdf)
- [Decreto-Lei 24/2014 (consolidated), Diário da República](https://diariodarepublica.pt/dr/legislacao-consolidada/decreto-lei/2014-57580075)
- [DECO PROteste: right of withdrawal and form](https://www.deco.proteste.pt/info/institucional/formulario-de-livre-resolucao)

The info sheet in the app gives this as general information, not legal advice.

## Google Drive sync

Optional, off until you connect it from the sync chip in the header. It uses the shared [Tuna Sync](https://github.com/afonsobranco/afonsobranco.github.io/tree/main/sync) module from the hub, which keeps a copy in your own Google Drive (the hidden app folder) and nowhere else. Every photo is stored there as its own file, named by its SHA-256, so a photo is uploaded once and an edit uploads only the small JSON. If both devices changed, the app asks which version to keep. The app works the same without it, offline, or if the sync script can't load. The manual backup is unchanged.

Synced: items, categories, reminder alarms, and every receipt and product photo (with its thumbnail). Not synced: theme, filters, the last-backup date. "Delete everything" also empties the Drive copy while sync is on (the dialog says so).

## Privacy and storage

- Items and photos are kept in IndexedDB, in a database named `warranty-vault`. Small settings are kept in `localStorage` under keys prefixed `warranty-vault-` (the origin is shared with the other tools on afonsobranco.github.io).
- The app makes no network calls except loading [JSZip 3.10.1](https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js) from cdnjs. That file is pinned to an exact version and checked with Subresource Integrity, and the service worker caches it, so backups work offline too.

## Files

| File | What it does |
|------|--------------|
| `index.html` | Markup and styles |
| `core.js` | Date maths, legal defaults, statuses and labels, search, validation, backup parsing, iCalendar, claim text (no DOM) |
| `db.js` | IndexedDB storage for items and photos |
| `app.js` | UI, photo compression, viewer, sharing, backup ZIP |
| `sw.js`, `manifest.webmanifest`, `icons/` | PWA |
| `test/core.test.mjs` | Tests for `core.js`: run `node test/core.test.mjs` |

There is no build step. To run it locally, serve the folder with any static server and open it.
