#!/bin/zsh
# Construit Orion pour iOS, l'archive, la signe et l'envoie sur TestFlight. Voir README.md.
#   pnpm testflight
# Le numéro de build (CFBundleVersion) est la date et l'heure : chaque envoi en a un nouveau, sans rien modifier.
set -euo pipefail
cd "${0:A:h}/.."

BUILD="${BUILD:-$(date +%Y%m%d%H%M)}"
# App Store Connect refuse les builds faits avec un Xcode bêta : on prend le Xcode stable, même si xcode-select vise la bêta.
export DEVELOPER_DIR="${DEVELOPER_DIR:-/Applications/Xcode.app/Contents/Developer}"
OUT=build/testflight
# L'app publiée parle au vrai orionspace.ai, jamais à un faux de développement.
unset ORION_ACCOUNT_URL

pnpm build
pnpm exec cap sync ios
rm -rf "$OUT"
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Release -destination "generic/platform=iOS" \
  -archivePath "$OUT/Orion.xcarchive" -allowProvisioningUpdates CURRENT_PROJECT_VERSION="$BUILD" archive
xcodebuild -exportArchive -archivePath "$OUT/Orion.xcarchive" -exportOptionsPlist ios/ExportOptions.plist \
  -exportPath "$OUT" -allowProvisioningUpdates

# Les apps installées lisent ce numéro (src/main/updates.ts) : un build plus récent que le leur, elles proposent la
# mise à jour dans TestFlight. Il va dans le dépôt public des versions, à côté de celles du Mac.
VERSION=$(/usr/libexec/PlistBuddy -c "Print :ApplicationProperties:CFBundleShortVersionString" "$OUT/Orion.xcarchive/Info.plist")
LATEST=$(printf '{"build":"%s","version":"%s","uploadedAt":%s}\n' "$BUILD" "$VERSION" "$(date +%s)000" | base64)
SHA=$(gh api repos/thanhtran0302/orion-releases/contents/ios.json -q .sha 2>/dev/null || true)
# Premier envoi : pas encore de fichier, et gh écrit l'erreur à la place de l'empreinte. Une liste, car zsh ne coupe pas
# `${SHA:+-f sha=…}` en deux mots : gh ne recevrait pas l'empreinte.
REPLACE=()
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] && REPLACE=(-f "sha=$SHA")
gh api -X PUT repos/thanhtran0302/orion-releases/contents/ios.json -f message="iOS : build $BUILD" -f content="$LATEST" "${REPLACE[@]}" > /dev/null
echo "Build $BUILD envoyé : il apparaît dans TestFlight après le traitement d'Apple (quelques minutes)."
echo "Les apps installées proposeront la mise à jour d'ici une vingtaine de minutes (ios.json, dans orion-releases)."
