# Calendrier des classes 360Learning

Calendrier HTML (vue mois + liste, filtres présentiel/virtuel, détail du créneau, export .ics) alimenté par les classes créées dans 360Learning via l'API v2.

## Architecture

```
360Learning API v2 ──(toutes les heures)──▶ GitHub Action ──▶ classes.json ──▶ calendrier.html ──(iframe)──▶ page du groupe 360Learning
        ▲ client_id / client_secret stockés en secrets GitHub, jamais dans le HTML
```

Le navigateur n'appelle jamais l'API : les identifiants API donnent accès à toute la plateforme, ils ne doivent pas être lisibles dans une page web.

## Contenu

| Fichier | Rôle |
|---|---|
| `calendrier.html` | Le calendrier. Lit `classes.json` ; affiche des données de démo si le fichier est absent. |
| `sync-classes.mjs` | Script Node (aucune dépendance) : token → classrooms du groupe → slots → `classes.json`. |
| `.github/workflows/sync-classes.yml` | Lance le script toutes les heures et committe `classes.json` s'il a changé. |

## Mise en place (≈ 15 min)

1. **Clé API** : dans 360Learning, panneau d'administration API v2 → créer un client avec le scope `classrooms:read`. Noter `client_id` et `client_secret`.
2. **ID du groupe** : l'identifiant à 24 caractères du groupe dont on veut les classes.
3. **Dépôt GitHub** (ex. `demos-genially`) : copier `calendrier.html` et `sync-classes.mjs` dans le dossier `calendrier-classes/`, et le workflow dans `.github/workflows/`.
4. **Settings → Secrets and variables → Actions** :
   - Secrets : `L360_CLIENT_ID`, `L360_CLIENT_SECRET`
   - Variable : `L360_GROUP_ID`
5. **Actions → Sync classes 360Learning → Run workflow** pour la première synchro.
6. **GitHub Pages** : la page est disponible sur `https://<compte>.github.io/<depot>/calendrier-classes/`.
7. **Dans le groupe 360Learning** : ajouter un bloc HTML sur la page d'accueil du groupe avec :

```html
<iframe src="https://<compte>.github.io/<depot>/calendrier-classes/"
        style="width:100%;height:860px;border:0;border-radius:12px" loading="lazy"
        title="Calendrier des classes"></iframe>
```

## Options du script (variables d'environnement)

| Variable | Défaut | Effet |
|---|---|---|
| `PAST_DAYS` | 30 | Garde les créneaux terminés depuis moins de N jours |
| `INCLUDE_REGISTRATIONS` | false (true dans le workflow) | Ajoute le nombre d'inscrits → "places restantes" / "Complet" (1 appel API de plus par créneau) |
| `INCLUDE_VIRTUAL_LINKS` | false | Publie les liens Teams/Zoom. À laisser à false si la page est publique |
| `L360_BASE_URL` | https://app.360learning.com | Hôte de l'API |

## Personnalisation du calendrier

Bloc `CONFIG` en haut du `<script>` : titre, fuseau d'affichage, nombre d'événements par jour, fréquence de rafraîchissement, `platformUrl` (bouton "Voir sur la plateforme"). Couleurs en hexadécimal en dur dans le `<style>` (vert = présentiel `#0f9d6b`, violet = virtuel `#5b43e0`).

## Points d'attention

- **GitHub Pages est public** : les noms de sessions, dates et adresses sont visibles par toute personne qui a l'URL. Pour un client réel, héberger le JSON derrière une authentification (Azure Static Web Apps, Cloudflare Access, intranet…) ou passer par une fonction serverless.
- La synchro est horaire : une classe créée dans 360Learning apparaît dans l'heure (ou immédiatement via "Run workflow").
- L'API ne liste les créneaux que classe par classe : le script fait 1 appel par classe (+1 par créneau si `INCLUDE_REGISTRATIONS`). Les 429 sont relancés automatiquement.
