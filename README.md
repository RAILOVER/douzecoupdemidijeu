# Quiz Game — « Les 12 Coups de Midi » à N joueurs

Jeu de quiz multijoueur en français, jouable dans le navigateur, inspiré du format de l'émission
« Les 12 Coups de Midi » et adapté à **2 à 20+ joueurs**.

- Serveur : Node.js + Express + Socket.IO (`server/index.js`, logique dans `server/game.js`)
- Frontend : HTML/CSS/JS vanilla servi par Express (`public/`)
- Pas de base de données : les salles vivent en mémoire (supprimées après 5 min sans connexion)
- 209 questions (`server/questions.json`) et 12 étoiles mystérieuses de 25 indices (`server/etoiles.json`)

## Déroulement

1. **Lobby** : un joueur crée une salle (code à 4 caractères), les autres la rejoignent. L'hôte lance.
2. **Le Coup de Midi** puis **Coup par coup** : 6 questions enchaînées par manche, 20 s chacune.
   Chaque joueur **écrit** sa réponse (pas de choix multiples), sans correction.
   Pendant la manche on voit seulement « X/Y ont répondu ». La difficulté augmente à chaque manche.
3. **Correction par l'hôte** : en fin de manche, l'hôte (qui joue aussi) voit toutes les réponses écrites
   et valide ou refuse chacune d'un clic. Tout le monde suit la correction en direct.
   Les réponses proches de la bonne (accents, articles, petites fautes, nombres) sont pré-validées.
4. **Récapitulatif** : réponses de chacun, scores, temps moyen. Le dernier tiers est éliminé
   (au moins 2 joueurs gardés). Égalité → le plus rapide en moyenne passe.
   Le nombre de manches est calculé automatiquement (ex. 8 → 5 → 3 → 2).
5. **Le Coup Fatal** : duel des 2 finalistes sur 6 questions difficiles. Le gagnant devient **Maître de Midi**.
6. **L'Étoile Mystérieuse** : le Maître écrit ses réponses et l'hôte les valide en direct ; chaque bonne réponse lui fait révéler une case-indice
   d'une grille de 25. Il peut proposer une réponse à tout moment (3 essais). Les autres regardent en direct.
7. **Podium** final. L'hôte peut relancer une partie dans la même salle.

Les éliminés, les déconnectés et les joueurs arrivés en cours de partie sont **spectateurs**.
Un candidat qui se reconnecte en moins de 10 s garde sa place.

## Lancer en local

Prérequis : Node.js 18 ou plus.

```bash
npm install
npm start          # http://localhost:3000
```

- Port : variable `PORT` (par défaut `3000`), ex. `PORT=8080 npm start`
- Mode dev avec rechargement : `npm run dev`
- Tests : `npm test`
- Santé : `GET /health`

Pour jouer à plusieurs sur le même réseau, ouvrez `http://<IP-de-la-machine>:3000` sur chaque appareil.

## Déploiement

Le serveur garde l'état en mémoire : déployez **une seule instance** (pas de scaling horizontal).
Les WebSockets sont supportés nativement par Render et Railway.

### Render

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/RAILOVER/douzecoupdemidijeu)

Le fichier `render.yaml` configure tout (plan gratuit, `npm install`, `npm start`, `/health`).
Cliquez le bouton, connectez GitHub, puis **Apply**. Ou à la main :

1. Poussez le projet sur GitHub.
2. Render → **New → Web Service** → choisissez le dépôt.
3. Runtime `Node`, Build command `npm install`, Start command `npm start`.
4. Health check path (optionnel) : `/health`.
5. Render fournit `PORT` automatiquement.

Remarque : sur le plan gratuit, le service s'endort après inactivité et les salles en cours sont perdues.

### Railway

1. Poussez le projet sur GitHub.
2. Railway → **New Project → Deploy from GitHub repo** → choisissez le dépôt.
3. Railway détecte Node.js et lance `npm start` (le port vient de `PORT`).
4. **Settings → Networking → Generate Domain** pour obtenir une URL publique.

## Questions

Format de `server/questions.json` :

La bonne réponse attendue est `choix[reponse]` ; les autres choix ne sont pas affichés.

```json
{ "id": 1, "categorie": "Histoire", "difficulte": "facile", "question": "…", "choix": ["A", "B", "C", "D"], "reponse": 2 }
```

Catégories : Histoire, Géographie, Arts & Littérature, Sciences, Sport, Actualité, Logique.
Questions rédigées pour ce projet à partir de faits de culture générale (dans l'esprit d'Open Trivia DB),
sans reprise de contenu protégé. Pour en ajouter, respectez le format ci-dessus et lancez `npm test`.

## Licence

MIT
