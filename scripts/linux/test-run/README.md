# Maintafox — Linux test app (not a release)

`COMMIT.txt` names the source commit. The Windows test installer of the same run is built from the
same commit.

## Start

Unzip everything into one folder, open a terminal in that folder, then:

```bash
bash start-test.sh --check
```

checks the sealed box and the screen without opening a window. Then:

```bash
bash start-test.sh
```

Needs Ubuntu 24.04 or newer with `bubblewrap`, `python3-gi`, `python3-cryptography` and
`gir1.2-gtk-3.0`. Some systems do not allow bubblewrap; the script then says so and stops.

**Start it only with `start-test.sh`.** Started any other way, the app file would use the data and
the keys of your installed Maintafox.

## Your own Maintafox is not touched

The test app runs in a box that shows it the system folders only: not your home folder, not your
other drives, not your login keyring. Your screen and clipboard are shared, as with any program.
Its data is in `~/maintafox-test/box`; delete that `box` folder to start again from nothing (deleting
the whole `maintafox-test` folder also makes it a new PC for the licence). It uses the
**production** server: a test licence and test data only. For the licence it is a separate PC.

## What differs in the box

- No desktop pop-up notifications.
- "Open folder" and links to other programs may not work, or show only the box.
- To import a photo or a file, first copy it to `~/maintafox-test/box/files`.

---

# Français

Dézippez tout dans un même dossier, ouvrez un terminal dans ce dossier, puis
`bash start-test.sh --check` (vérification sans fenêtre) et `bash start-test.sh`.
**Ne lancez l'application qu'avec `start-test.sh`** : autrement elle utiliserait les données de votre
Maintafox installé. Les données de test sont dans `~/maintafox-test`. Serveur de production : licence
et données de test uniquement.
