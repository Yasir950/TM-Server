import { NativeModules, Platform } from "react-native";
import Constants, { ExecutionEnvironment } from "expo-constants";

export const isExpoGo =
  Constants.expoGoConfig !== null ||
  (Constants.executionEnvironment === ExecutionEnvironment.StoreClient && NativeModules.EXDevLauncher == null);
export const supportsNativeCalls = !isExpoGo && Platform.OS !== "web" && NativeModules.WebRTCModule != null;
export const supportsNativePush = !isExpoGo && Platform.OS !== "web";
