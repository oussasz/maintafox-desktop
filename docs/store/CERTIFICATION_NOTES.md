# Notes for certification (Partner Center)

Text for Partner Center > Maintafox > the submission > **Submission options > Notes for
certification**, for the resubmission after the review of 12/04/2026 (policy 10.6.3 Capabilities,
`unvirtualizedResources` refused). The owner pastes it; nobody else submits in Partner Center.

## Pour le propriétaire (FR)

- Copier le bloc anglais ci-dessous, tel quel, dans « Notes for certification ».
- Avant de coller, vérifier la phrase sur **Conuron** (dernier paragraphe) : elle dit que Conuron
  est le nom du compte développeur individuel qui publie Maintafox. Si ce n'est pas exact, la
  corriger.
- Soumettre le paquet construit à partir de cette version (le manifeste n'a plus
  `unvirtualizedResources`). Dans « Restricted capabilities », Partner Center ne doit plus demander
  de justification que pour `runFullTrust`.
- Ce qui change pour les données : voir `docs/store/MICROSOFT_STORE.md`, section « Data folder and
  uninstall ». Désinstaller l'application du Store efface la base locale : il faut une sauvegarde
  dans un dossier externe (autre disque, clé USB ou partage réseau).

## Text to paste (EN)

```text
Resubmission after the 12/04/2026 review (policy 10.6.3, Capabilities).

We followed your recommendation: the restricted capability unvirtualizedResources and the
desktop6:FileSystemWriteVirtualization setting are removed from the package. The only restricted
capability left is runFullTrust: Maintafox is a full-trust Win32 desktop app (Tauri, WebView2).

Data: the app keeps its data under its own AppData folders (%APPDATA%\systems.maintafox.desktop
and %LOCALAPPDATA%\systems.maintafox.desktop), with the standard MSIX AppData redirection, so it
stays in the package's private folder. It writes no registry keys; it only reads
HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid. Secrets (database key, activation) are stored in
Windows Credential Manager. Backups and exports go only to a folder or file the user picks.

Supported Windows versions: Windows 10 version 1903 (build 18362) or later, and Windows 11, x64.

The Store edition does not share data with our direct-download edition; each PC uses one edition.

Maintafox is a maintenance management (CMMS) app for industrial sites. Conuron is the individual
developer account that publishes Maintafox.
```

Length: under 1,500 characters, inside Partner Center's limit for this field.
