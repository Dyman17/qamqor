// Dynamic config on top of app.json: expo passes the app.json "expo" object as `config`.
// android.googleServicesFile (Firebase, needed for push) is set ONLY when the file is really there, so builds keep working without it.
// google-services.json is a secret of the project: it is git-ignored and CI writes it from the GOOGLE_SERVICES_JSON secret.
const fs = require('fs');
const path = require('path');

module.exports = ({ config }) => {
  if (!fs.existsSync(path.join(__dirname, 'google-services.json'))) return config;
  return { ...config, android: { ...config.android, googleServicesFile: './google-services.json' } };
};
