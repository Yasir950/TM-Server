// Register native incoming-call handlers before the app in development builds.
const { isExpoGo, supportsNativeCalls } = require("./lib/runtime");
if (!isExpoGo && supportsNativeCalls) require("./lib/callkit");
require("expo-router/entry");
