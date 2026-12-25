import { NativeModules, Platform } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";

// Only Expo Go reports StoreClient; dev and store builds report Bare. (expoGoConfig is no test: it is
// set from the dev server's manifest in a dev build, and is the embedded app.config in a release build.)
export const isExpoGo = Constants.executionEnvironment === ExecutionEnvironment.StoreClient;
export const supportsNativeCalls = !isExpoGo && Platform.OS !== "web" && NativeModules.WebRTCModule != null;
// Apple takes in-app purchase or nothing: the iPhone app shows no prices, upgrade buttons or links to buy a plan
export const showsPlans = Platform.OS !== "ios";
export const supportsNativePush = !isExpoGo && Platform.OS !== "web";
