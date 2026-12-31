import { useMemo, useRef, useState } from "react";
import { ActivityIndicator, Alert, Animated, Linking, Modal, PanResponder, Pressable, StyleSheet, View, type NativeTouchEvent } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Text } from "@/components/Text";
import { supabase } from "@/lib/supabase";
import { friendlyError } from "@/lib/errors";
import { Icon } from "./Icon";

const MAX_ZOOM = 5;
const TAP_ZOOM = 2;
const WHITE = "rgba(255,255,255,0.85)";

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const spread = (t: readonly NativeTouchEvent[]) => (t.length > 1 ? Math.hypot(t[0].pageX - t[1].pageX, t[0].pageY - t[1].pageY) || 1 : 1);

async function download(bucket: string, path: string, name: string) {
  const { data, error } = await supabase.storage.from(bucket).createSignedUrl(path, 60, { download: name });
  if (error) return Alert.alert(`Couldn't download ${name}`, friendlyError(error));
  Linking.openURL(data.signedUrl).catch(() => Alert.alert(`Couldn't download ${name}`));
}

// An image over the conversation, as on the web: its name, Download and close above it. Pinch or tap to zoom, drag to
// move around, tap beside it to close.
export default function ImageViewer({ url, path, name, bucket = "attachments", onError, onClose }: { url: string; path: string; name: string; bucket?: string; onError: () => void; onClose: () => void }) {
  const insets = useSafeAreaInsets();
  const [box, setBox] = useState({ width: 0, height: 0 });
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [scale] = useState(() => new Animated.Value(1));
  const [move] = useState(() => new Animated.ValueXY());
  const now = useRef({ scale: 1, x: 0, y: 0 });

  // The size the image is drawn at before zooming
  const fit = useMemo(() => {
    if (!size?.width || !size.height) return box;
    const k = Math.min(box.width / size.width, box.height / size.height);
    return { width: size.width * k, height: size.height * k };
  }, [box, size]);

  const pan = useMemo(() => {
    // Keeps the image's edges from being dragged inside the screen's
    const place = (s: number, x: number, y: number) => {
      const mx = Math.max(0, (fit.width * s - box.width) / 2);
      const my = Math.max(0, (fit.height * s - box.height) / 2);
      now.current = { scale: s, x: clamp(x, -mx, mx), y: clamp(y, -my, my) };
      return now.current;
    };
    let fingers = 0;
    let pinched = false;
    let touch = { x: 0, y: 0 };
    let from = { scale: 1, x: 0, y: 0, dx: 0, dy: 0, spread: 1 };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: (e) => {
        fingers = 0;
        pinched = false;
        touch = { x: e.nativeEvent.locationX, y: e.nativeEvent.locationY };
      },
      onPanResponderMove: (e, g) => {
        const t = e.nativeEvent.touches;
        // A finger added or lifted starts over from where the image is, so it doesn't jump
        if (t.length !== fingers) {
          fingers = t.length;
          from = { ...now.current, dx: g.dx, dy: g.dy, spread: spread(t) };
        }
        if (fingers > 1) pinched = true;
        const s = fingers > 1 ? clamp((from.scale * spread(t)) / from.spread, 1, MAX_ZOOM) : from.scale;
        const k = s / from.scale;
        const p = place(s, from.x * k + g.dx - from.dx, from.y * k + g.dy - from.dy);
        scale.setValue(p.scale);
        move.setValue({ x: p.x, y: p.y });
      },
      onPanResponderRelease: (_, g) => {
        if (pinched || Math.abs(g.dx) > 8 || Math.abs(g.dy) > 8) return;
        const { scale: s, x, y } = now.current;
        const onImage = Math.abs(touch.x - box.width / 2 - x) <= (fit.width * s) / 2 && Math.abs(touch.y - box.height / 2 - y) <= (fit.height * s) / 2;
        if (!onImage) return onClose();
        const p = place(s > 1 ? 1 : TAP_ZOOM, 0, 0);
        Animated.parallel([
          Animated.timing(scale, { toValue: p.scale, duration: 200, useNativeDriver: false }),
          Animated.timing(move, { toValue: { x: p.x, y: p.y }, duration: 200, useNativeDriver: false }),
        ]).start();
      },
    });
  }, [box, fit, scale, move, onClose]);

  return (
    <Modal visible transparent statusBarTranslucent navigationBarTranslucent animationType="fade" onRequestClose={onClose}>
      <View style={[s.screen, { paddingBottom: insets.bottom }]} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <View style={[s.bar, { paddingTop: insets.top }]}>
          <Text style={s.name} numberOfLines={1}>
            {name}
          </Text>
          <Pressable onPress={() => download(bucket, path, name)} style={s.button} accessibilityRole="button">
            <Text style={{ color: WHITE }}>Download</Text>
          </Pressable>
          <Pressable onPress={onClose} style={s.button} accessibilityRole="button" accessibilityLabel="Close">
            <Icon name="x" size={22} color={WHITE} />
          </Pressable>
        </View>
        <View style={s.stage} onLayout={(e) => setBox({ width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height })} {...pan.panHandlers}>
          {/* Touches go to the stage, so their positions are always measured from it */}
          <View style={s.center} pointerEvents="none">
            <Animated.Image
              source={{ uri: url }}
              accessible
              accessibilityRole="image"
              accessibilityLabel={name}
              resizeMode="contain"
              onLoad={(e) => {
                const { width, height } = e.nativeEvent.source;
                setSize({ width, height });
                setState("ready");
              }}
              onError={() => {
                setState("failed");
                onError();
              }}
              style={{ width: fit.width, height: fit.height, transform: [{ translateX: move.x }, { translateY: move.y }, { scale }] }}
            />
          </View>
          {state !== "ready" && (
            <View style={s.center} pointerEvents="none">
              {state === "loading" ? <ActivityIndicator color={WHITE} /> : <Text style={{ color: WHITE }}>Couldn&apos;t show this image.</Text>}
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

// Dark in both themes, like the web viewer (slate-950 at 85%, a little more here as there is no blur behind it)
const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: "rgba(2,6,23,0.93)" },
  // Solid, so the conversation's own header doesn't show through the name
  bar: { flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 6, backgroundColor: "rgb(2,6,23)" },
  name: { flex: 1, color: WHITE },
  button: { minHeight: 44, minWidth: 44, paddingHorizontal: 10, alignItems: "center", justifyContent: "center" },
  stage: { flex: 1, overflow: "hidden" },
  center: { ...StyleSheet.absoluteFill, alignItems: "center", justifyContent: "center" },
});
