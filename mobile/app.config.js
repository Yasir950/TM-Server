// google-services.json is gitignored, so EAS doesn't upload it with the project. Cloud builds read it from the
// GOOGLE_SERVICES_JSON file environment variable on EAS instead; local builds keep using ./google-services.json.
module.exports = ({ config }) => ({
  ...config,
  android: {
    ...config.android,
    googleServicesFile: process.env.GOOGLE_SERVICES_JSON ?? config.android.googleServicesFile,
  },
});
