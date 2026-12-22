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

Needs Ubuntu 24.04 or newer with `bubblewrap`, `python3-gi` and `python3-cryptography`.

**Start it only with `start-test.sh`.** Started any other way, the app file would use the data and
the keys of your installed Maintafox.

## Your own Maintafox is not touched

The test app runs in a box that hides your home folder and your login keyring. Its data is in
`~/maintafox-test` (delete that folder to start again from nothing). It uses the **production**
server: a test licence and test data only. For the licence it is a separate PC.

## What differs in the box

- No desktop pop-up notifications.
- "Open folder" and links to other programs do nothing.
- To import a photo or a file, first copy it to `~/maintafox-test/box/files`.

---

# Français

Dézippez tout dans un même dossier, ouvrez un terminal dans ce dossier, puis
`bash start-test.sh --check` (vérification sans fenêtre) et `bash start-test.sh`.
**Ne lancez l'application qu'avec `start-test.sh`** : autrement elle utiliserait les données de votre
Maintafox installé. Les données de test sont dans `~/maintafox-test`. Serveur de production : licence
et données de test uniquement.
