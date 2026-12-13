#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
IOS_DIR="$ROOT_DIR/ios"
ASSETS_DIR="$ROOT_DIR/app/src/main/assets"
BUILD_DIR="$ROOT_DIR/build/ios-stage"
OUT_IPA="$ROOT_DIR/build/rank-finale-unsigned.ipa"
APP_NAME="RankFinale"
APP_DIR="$BUILD_DIR/Payload/${APP_NAME}.app"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: Building an iOS/iPadOS .ipa requires macOS with Xcode Command Line Tools." >&2
  exit 1
fi

SDK_PATH="$(xcrun --sdk iphoneos --show-sdk-path)"
SDK_VER="$(xcrun --sdk iphoneos --show-sdk-version)"
echo "Using iOS SDK $SDK_VER at $SDK_PATH"

rm -rf "$BUILD_DIR" "$OUT_IPA"
mkdir -p "$APP_DIR" "$ROOT_DIR/build"

echo "Compiling arm64 Swift binary..."
xcrun --sdk iphoneos swiftc \
  -O \
  -parse-as-library \
  -target arm64-apple-ios14.0 \
  -sdk "$SDK_PATH" \
  -framework UIKit \
  -framework WebKit \
  -framework AVFoundation \
  -framework Network \
  -o "$APP_DIR/$APP_NAME" \
  "$IOS_DIR/Sources/LocalAssetServer.swift" \
  "$IOS_DIR/Sources/AssetSchemeHandler.swift" \
  "$IOS_DIR/Sources/GameViewController.swift" \
  "$IOS_DIR/Sources/AppDelegate.swift"

echo "Copying Info.plist, PkgInfo, and game assets..."
cp "$IOS_DIR/Info.plist" "$APP_DIR/Info.plist"
printf 'APPL????' > "$APP_DIR/PkgInfo"
cp -R "$ASSETS_DIR" "$APP_DIR/assets"

# Populate Xcode SDK metadata for Sideloadly / AltStore / SideStore / TrollStore compatibility
/usr/libexec/PlistBuddy -c "Add :DTPlatformName string iphoneos" "$APP_DIR/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Set :DTPlatformName iphoneos" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Add :DTSDKName string iphoneos${SDK_VER}" "$APP_DIR/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Set :DTSDKName iphoneos${SDK_VER}" "$APP_DIR/Info.plist"
/usr/libexec/PlistBuddy -c "Add :DTPlatformVersion string ${SDK_VER}" "$APP_DIR/Info.plist" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c "Set :DTPlatformVersion ${SDK_VER}" "$APP_DIR/Info.plist"

ICON_SRC="$ASSETS_DIR/charts/you_and_aizu_cover.png"
if [[ -f "$ICON_SRC" ]]; then
  echo "Generating iPhone & iPad AppIcon PNGs..."
  sips -z 120 120 -s format png "$ICON_SRC" --out "$APP_DIR/AppIcon60x60@2x.png" >/dev/null
  sips -z 180 180 -s format png "$ICON_SRC" --out "$APP_DIR/AppIcon60x60@3x.png" >/dev/null
  sips -z 152 152 -s format png "$ICON_SRC" --out "$APP_DIR/AppIcon76x76@2x~ipad.png" >/dev/null
  sips -z 167 167 -s format png "$ICON_SRC" --out "$APP_DIR/AppIcon83.5x83.5@2x~ipad.png" >/dev/null
fi

echo "Applying ad-hoc code signature (ready for TrollStore or re-signing via AltStore/SideStore/Sideloadly)..."
codesign --force --sign - --timestamp=none "$APP_DIR"

echo "Packaging $OUT_IPA..."
(
  cd "$BUILD_DIR"
  zip -qr -n .mp3:.mp4:.ogg:.png:.jpg "$OUT_IPA" Payload
)

echo "Verifying arm64 binary & IPA structure..."
file "$APP_DIR/$APP_NAME"
lipo -info "$APP_DIR/$APP_NAME"
unzip -l "$OUT_IPA" | grep -E "Payload/RankFinale\.app/(RankFinale|Info\.plist|assets/index\.html)$"
ls -lh "$OUT_IPA"
echo "Built $OUT_IPA successfully!"
