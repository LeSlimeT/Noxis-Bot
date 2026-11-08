require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const { authenticate } = require('@google-cloud/local-auth');
const { SCOPES, CREDENTIALS_PATH, TOKEN_PATH } = require('./google-drive');

async function main() {
  if (!fs.existsSync(CREDENTIALS_PATH)) {
    throw new Error(`Place le JSON OAuth téléchargé depuis Google Cloud à cet emplacement : ${CREDENTIALS_PATH}`);
  }
  console.log('Une fenêtre de navigateur va s’ouvrir. Connecte-toi au Gmail propriétaire des dossiers Drive et accepte les autorisations demandées.');
  console.log('Si Google affiche « application non vérifiée », vérifie que le projet et l’application sont bien les tiens avant de continuer.');
  const auth = await authenticate({ scopes: SCOPES, keyfilePath: CREDENTIALS_PATH });
  if (!auth.credentials?.refresh_token && !auth.credentials?.access_token) {
    throw new Error('Google n’a pas retourné de jeton. Relance la procédure et accepte les autorisations.');
  }
  fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(auth.credentials, null, 2), { mode: 0o600 });
  try { fs.chmodSync(TOKEN_PATH, 0o600); } catch (_) {}
  console.log(`Autorisation Google enregistrée dans : ${TOKEN_PATH}`);
  console.log('Tu peux maintenant démarrer le bot avec `npm start`. Ne partage jamais credentials.json ni data/google-token.json.');
}
main().catch(error => { console.error(`Échec de l’autorisation Google : ${error.message}`); process.exit(1); });
