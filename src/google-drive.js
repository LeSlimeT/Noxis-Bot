const fs = require('node:fs');
const path = require('node:path');
const { google } = require('googleapis');

const ROOT = path.resolve(__dirname, '..');
const CREDENTIALS_PATH = path.resolve(ROOT, process.env.GOOGLE_OAUTH_CREDENTIALS_PATH || 'credentials.json');
const TOKEN_PATH = path.join(ROOT, 'data', 'google-token.json');
const SCOPES = ['https://www.googleapis.com/auth/drive'];

function readJson(file, label) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error(`${label} introuvable : ${file}`);
    throw new Error(`${label} illisible ou JSON invalide : ${file}`);
  }
}

function getOAuthClient() {
  const raw = readJson(CREDENTIALS_PATH, 'Fichier d’identifiants OAuth');
  const config = raw.installed || raw.web;
  if (!config?.client_id || !config?.client_secret) {
    throw new Error('Le fichier credentials.json doit être un JSON de client OAuth Google (Application de bureau).');
  }
  const redirectUri = config.redirect_uris?.[0] || 'http://localhost';
  return new google.auth.OAuth2(config.client_id, config.client_secret, redirectUri);
}

function persistTokens(auth, newTokens) {
  fs.mkdirSync(path.dirname(TOKEN_PATH), { recursive: true });
  let previous = {};
  try { previous = JSON.parse(fs.readFileSync(TOKEN_PATH, 'utf8')); } catch (_) {}
  const merged = { ...previous, ...newTokens };
  fs.writeFileSync(TOKEN_PATH, JSON.stringify(merged, null, 2), { mode: 0o600 });
  try { fs.chmodSync(TOKEN_PATH, 0o600); } catch (_) {}
  auth.setCredentials(merged);
}

function getDriveClient() {
  const auth = getOAuthClient();
  const tokens = readJson(TOKEN_PATH, 'Jeton OAuth Google');
  if (!tokens.refresh_token && !tokens.access_token) {
    throw new Error('Aucune autorisation OAuth enregistrée. Arrête le bot et lance `npm run drive-auth` dans son dossier.');
  }
  auth.setCredentials(tokens);
  auth.on('tokens', newTokens => {
    try { persistTokens(auth, newTokens); }
    catch (error) { console.error('Impossible de sauvegarder le renouvellement du jeton Google :', error.message); }
  });
  return google.drive({ version: 'v3', auth });
}

module.exports = { getDriveClient, SCOPES, CREDENTIALS_PATH, TOKEN_PATH, getOAuthClient, persistTokens };
