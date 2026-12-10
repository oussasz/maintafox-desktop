# Jeu de données de formation : la Laiterie des Hauts Plateaux

Une petite usine fictive (aucune entreprise réelle) à charger **avec les imports de Maintafox** sur
un poste neuf, avant la formation. Elle contient : 1 site, 4 zones, 30 équipements, 12 articles en
stock, 7 personnes, 2 équipes, 10 plans préventifs (29 tâches) et 22 interventions passées
(dont 17 vraies pannes et 2 interventions correctives « pas une panne »), pour que les indicateurs
(MTBF, MTTR, disponibilité, tableaux de bord) affichent des chiffres dès le premier écran.

Les fichiers sont dans `docs/training/dataset/` (CSV, séparateur `;`, sauf personnel et équipements :
`,`). Un test automatique vérifie qu'ils se chargent tous, dans cet ordre, sans ligne refusée.

## Avant de commencer (une fois, 3 minutes)

1. **Organisation > Modèle** : créer les types de nœud **Site** (type racine) et **Zone** (dans « Ce que les unités de ce niveau peuvent
   porter », cochez **Équipements** et **Travaux**), la règle « Site contient Zone », puis **publier** le modèle.
2. Se connecter avec un compte administrateur. Le magasin **MAIN** et son emplacement **MAIN-BIN**,
   les classes d'équipement (pompe, moteur, vanne…), les criticités A à D, les modes de défaillance
   et les causes sont déjà fournis par l'application : rien à saisir.

## Charger les fichiers, dans cet ordre

Pour chaque fichier : choisir le type, déposer le fichier, lire la vérification (aucune ligne en
rouge), puis **Appliquer**. Une seule ligne orange est normale : le plan au compteur d'heures
(`PM-COM-UTIL-101`) n'a pas de date de dernière réalisation, il part du jour de l'import.

| # | Fichier | Où l'importer | Type |
|---|---------|---------------|------|
| 1 | `01-organisation.csv` | Imports de données | Organisation (sites, zones, lignes) |
| 2 | `02-personnel.csv` | Personnel > Importer | (mode « créer et mettre à jour ») |
| 3 | `03-equipes.csv` | Imports de données | Équipes |
| 4 | `04-membres-equipes.csv` | Imports de données | Membres d'équipe |
| 5 | `05-fournisseurs.csv` | Imports de données | Fournisseurs |
| 6 | `06-articles.csv` | Imports de données | Articles |
| 7 | `07-stock-initial.csv` | Imports de données | Stock d'ouverture |
| 8 | `08-equipements.csv` | Équipements > Importer | |
| 9 | `09-compteurs.csv` | Imports de données | Compteurs des équipements |
| 10 | `10-pieces-par-equipement.csv` | Imports de données | Pièces de rechange des équipements |
| 11 | `11-plans-preventifs.csv` | Imports de données | Plans préventifs |
| 12 | `12-taches-des-plans.csv` | Imports de données | Tâches des plans préventifs |
| 13 | `13-historique-ot.csv` | Imports de données | Historique des interventions |

L'ordre compte : chaque fichier s'appuie sur les précédents (la page Imports de données le rappelle).
Les plans préventifs arrivent en **brouillon** : les publier avant la formation.

## Ce qui ne s'importe pas (à saisir à la main, 5 minutes)

Les demandes d'intervention en cours n'ont pas d'import. Saisir, par exemple :

| Équipement | Demande | Urgence |
|------------|---------|---------|
| POM-REC-102 | Fuite de lait au raccord de la pompe de secours | Haute |
| MOT-COND-102 | Bruit anormal sur le moteur du convoyeur de sortie | Normale |
| SON-TRA-101 | Température de pasteurisation instable | Haute |
| CNV-COND-102 | Courroie usée sur le convoyeur de sortie | Basse |

## À savoir

- Les montants sont en dinars (DA), la TVA est celle des Données de référence (TVA 20 % par défaut).
- Recharger un fichier ne crée pas de doublon : les lignes déjà présentes sont ignorées ou mises à jour.
