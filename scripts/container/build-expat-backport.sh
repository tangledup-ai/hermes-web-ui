#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive

version=2.11.0-2
backport_version=$version+quant2
printf '%s\n' 'deb-src https://deb.debian.org/debian forky main' > /etc/apt/sources.list.d/expat-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends --arch-only "expat=$version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source "expat=$version"
cd expat-2.11.0

while read -r advisory revision checksum; do
  upstream="/backport-src/$advisory.diff"
  curl -fLsS --retry 2 "https://github.com/libexpat/libexpat/commit/$revision.diff" -o "$upstream"
  printf '%s  %s\n' "$checksum" "$upstream" | sha256sum --check
  awk '/^diff --git / { keep = ($3 ~ /^a\/expat\/lib\//) } keep' "$upstream" > "debian/patches/$advisory.patch"
  test -s "debian/patches/$advisory.patch"
  printf '%s\n' "$advisory.patch" >> debian/patches/series
done <<'PATCHES'
CVE-2026-137992 accaab524822d6191bc2ddbeeb7f01e0a56c37fc 9391b67e603ec4e67f082b7cc3ffac93c42ab583f8df7ba51c992f720012e4c3
CVE-2026-141595 d6febd894fd9e1df62af203d16bd478f7e7e50b4 40b43f4f7eab6f627d0d968fa11a46c845c8a170bdb1227c8694f1c980530df1
CVE-2026-141596 c878885fe8fbee8b63ab2d7068be70c83cd7f1b4 fb5eda8ffb053fded2bb1fb5e78d22aad9207665e46cf4a1161d01da42119751
PATCHES

{
  printf '%s\n' "expat ($backport_version) trixie; urgency=high" '' \
    '  * Backport upstream fixes for CVE-2026-137992, CVE-2026-141595 and CVE-2026-141596.' '' \
    ' -- Quant build <build@quant.invalid>  Thu, 03 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.quant
mv debian/changelog.quant debian/changelog
DEB_BUILD_OPTIONS=parallel=3 dpkg-buildpackage -B -uc -us
make -C build -j3 check

arch=$(dpkg --print-architecture)
for name in expat libexpat1 libexpat1-dev; do
  cp "../${name}_${backport_version}_${arch}.deb" /backport-packages/
done
