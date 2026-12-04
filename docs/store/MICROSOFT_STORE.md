# Microsoft Store distribution

Maintafox reaches Windows users two ways, built from the same code:

| | Direct download (`release.yml`) | Microsoft Store (`store.yml`) |
|---|---|---|
| Package | NSIS installer `Maintafox_X.Y.Z_x64-setup.exe` | MSIX `Maintafox_X.Y.Z_x64.msix` / `.msixupload` |
| Signed by | not code-signed (SmartScreen warns); minisign for the updater | the Microsoft Store (owner decision 2026-10-24: no certificate) |
| Updates | in-app updater, control API manifest, rings internal / pilot / stable | the Store; in-app updater absent (`MAINTAFOX_DISTRIBUTION=store`) |
| Data folder | `%APPDATA%\systems.maintafox.desktop` | the package's private folder (normal MSIX AppData redirection); deleted on uninstall, see [Data](#data-folder-and-uninstall) |

## Store flavour

`MAINTAFOX_DISTRIBUTION=store` at build time (`src-tauri/build.rs`):

- no updater key is embedded and the updater plugin is not registered (`updater::STORE_DISTRIBUTION`);
- an update check answers `store_managed`: the update screens say the Store installs updates
  (Microsoft Store > Library > Get updates); the licence's forced-update screen says the same;
- before migrating an existing database to a new version, the app backs up the database and the
  attached files itself (a `pre_update` run, file
  `maintafox-pre-store-update-<version>-<time>.mfxbackup` in the backup folder),
  because the Store replaced the app without the in-app updater's pre-update backup. If that
  backup fails, the database is not touched and the start-up screen says why.

Everything else is the direct-download app: same identifier, OS credential store entries
(database key, device secret, activation), device fingerprint (MachineGuid, host name, OS). Store
updates keep data and activation. One PC runs one edition, never both side by side (next
section explains why).

## Data folder and uninstall

The Store package declares no restricted capability other than `runFullTrust`, so Windows applies
its normal MSIX AppData redirection (Windows 10 1903 and later). The app still asks for the usual
Tauri paths; Windows keeps every file the app creates there in the package's private folder
`%LOCALAPPDATA%\Packages\<package family name>\LocalCache\` (`Roaming\...` and `Local\...`).

| What | Path the app uses | Where Windows keeps it (Store edition) |
|---|---|---|
| Database `maintafox.db` (SQLCipher-encrypted), restore staging files | `%APPDATA%\systems.maintafox.desktop` | `...\LocalCache\Roaming\systems.maintafox.desktop` |
| Work-order and request attachments, personnel and asset photos, library documents, inspection evidence, report files | sub-folders of the same folder | same |
| Backups the app writes by itself: scheduled ones when no external folder is set or it is unreachable, and the safety copies before a restore, a factory reset or a Store update | `...\systems.maintafox.desktop\backups` | same |
| Window size and position `window_state.json` | same folder | same |
| Logs `maintafox.log.*` | `%LOCALAPPDATA%\systems.maintafox.desktop\logs` | `...\LocalCache\Local\systems.maintafox.desktop\logs` |
| WebView2 profile | `%LOCALAPPDATA%\systems.maintafox.desktop\EBWebView` | `...\LocalCache\Local\...` |
| Database key, device secret, activation | Windows Credential Manager | Credential Manager (not package data) |
| Backups to the external folder, manual backups, exports | a folder or file the user picks | where the user picked: not redirected |

Registry: the app writes nothing. It reads `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`
(device fingerprint) with `reg query`. No other program reads the app's AppData files (no file is
opened in another program from there; "open folder" is used only on files the user saved).

**Uninstall risk.** Uninstalling the Store app, or Settings > Apps > Maintafox > Reset, deletes the
private folder: the plant database, attachments, photos, documents and the backups the app wrote
there. Store updates keep it. Protection:

- In Settings > Backup & Ops (Paramètres › Sauvegarde & Ops; shown to users who can manage
  settings), set the external backup folder on another disk, a USB disk or a network
  share (a folder on the data's own drive is refused). Scheduled backups go there; the screen
  warns when the last copy outside the PC is older than 7 days. A manual backup can be saved to
  any folder the user picks (Documents, USB disk). These folders are not redirected and survive
  an uninstall. Restore picks a backup file from any folder.
- A backup (`.mfxbackup` file) holds the database **and** the attachment, photo, document,
  inspection evidence, site logo and report files, and a restore brings them back together. No
  folder has to be copied by hand before uninstalling: a recent backup in a folder outside the
  package is enough. Older `.db` backups hold the database only.
- Backups are encrypted with this PC's database key, kept in Windows Credential Manager, which an
  uninstall does not touch. Keep the recovery key (Settings > Backup & Ops, Database encryption
  section) safe: when the credential entry is lost (new PC, Windows reinstall, profile reset),
  Restore from backup… (Restaurer une sauvegarde…) asks for it and opens the backup with it.
- The backups screen shows the application backup folder as `%APPDATA%\systems.maintafox.desktop\backups`;
  in File Explorer those files are in the `LocalCache\Roaming` folder above.

**One edition per PC.** On Windows 1903 and later a packaged app also reads (and edits in place) a
file that already exists in the real AppData folder, while the files it creates go to the private
folder. A Store install next to an existing direct-download data folder would therefore use the
old database but put new files in the private folder. To move a PC from the direct-download build
to the Store build: back up to an external folder, uninstall the
direct-download build and move its `%APPDATA%\systems.maintafox.desktop` folder out of AppData,
install the Store build, then restore the backup. Skipping the move leaves the app working on two
folders at once (not tested on Windows): new personnel photos and the site logo would be refused
as "outside the data folder", and old scheduled backups would no longer be pruned. There are no
customer installs yet, so no PC
needs this today.

## Package

- Manifest: `src-tauri/windows/msix/AppxManifest.template.xml` (full-trust desktop app:
  `runFullTrust`, `internetClient`; normal AppData redirection; Windows 10 1903 or later and
  Windows 11, x64).
- No other restricted capability. `unvirtualizedResources` with
  `desktop6:FileSystemWriteVirtualization` disabled was refused at certification (policy 10.6.3
  Capabilities, review of 12/04/2026: Microsoft reserves it mainly for some games) and was removed.
  Add a restricted capability only with a written reason and the certification answers it needs.
- Notes for certification (text the owner pastes in Partner Center): `docs/store/CERTIFICATION_NOTES.md`.
- Images: `src-tauri/windows/msix/Assets`, made from `src-tauri/icons/app-icon.png` by
  `scripts/store/make-store-assets.ps1`; Store listing logos in `docs/store/listing`.
- Packing: `scripts/store/build-msix.ps1` (Windows SDK `makepri` + `makeappx`; unsigned).
- CI: `.github/workflows/store.yml`. Identity values are repository variables
  `MSSTORE_IDENTITY_NAME`, `MSSTORE_PUBLISHER`, `MSSTORE_PUBLISHER_DISPLAY_NAME` (Partner Center >
  the app > Product management > Product identity). On a release tag it runs once they are set; a
  pull request touching the packaging runs a packaging check with a test identity (artifact named
  NOT-FOR-STORE).

## Known limits

- **No rollback from the Store.** The Store cannot install an older version. A failed database
  update on a Store PC stops at the start-up error with the pre-update backup kept; once a fixed
  version is in the Store, Maintafox support puts that backup back if the data needs it.
- **Rings.** Release rings (internal / pilot / stable) decide what the direct-download build is
  offered. Store PCs get what the Store submission publishes; use Partner Center package flights
  for internal / pilot testers. Licence entitlements (features, seats, expiry) are signed by the
  licence server and apply to both builds the same way.
- **Forced update floor.** Raise a licence's minimum version only after the Store shows that
  version as published (Store certification takes up to a few working days), or Store PCs stay
  blocked until it is.
- **WebView2.** An MSIX cannot run the WebView2 installer. Windows 11 and up-to-date Windows 10
  include the WebView2 runtime; a PC without it must install it from Microsoft before Maintafox
  starts.
- **Uninstall deletes data.** See [Data folder and uninstall](#data-folder-and-uninstall).
- **To check on the first Store test install:** Windows notifications (toast) from the packaged
  app; the database, attachments and logs created in the `LocalCache` folder; a Store update
  keeping them; a backup to a USB disk and its restore after uninstall and reinstall, attachments
  and photos included; the database key still in Credential Manager after uninstall. Run the
  Windows App Certification Kit on the `.msix` before submitting.
