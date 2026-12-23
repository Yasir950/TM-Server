// R8 keep rules for release builds, applied at `expo prebuild` / EAS build (android/ is generated, so the rules
// can't live in android/app/proguard-rules.pro directly).
// WorkManager (pulled in by expo-notifications and notifee) finds its Room database by the generated class name
// WorkDatabase_Impl; R8 renames it, and the app crashes at launch in androidx.startup's InitializationProvider.
const fs = require("fs");
const path = require("path");
const { withDangerousMod } = require("expo/config-plugins");

const MARK = "# Workchime keep rules (plugins/withKeepRules.js)";
const RULES = `
${MARK}
-keep class * extends androidx.room.RoomDatabase { <init>(); }
-keepnames class * extends androidx.room.RoomDatabase
`;

module.exports = (config) =>
  withDangerousMod(config, [
    "android",
    (cfg) => {
      const file = path.join(cfg.modRequest.platformProjectRoot, "app", "proguard-rules.pro");
      const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
      if (!text.includes(MARK)) fs.writeFileSync(file, text + RULES);
      return cfg;
    },
  ]);
