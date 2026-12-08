#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive

version=3.13.5-2+deb13u5
revision=quant2
printf '%s\n' 'deb-src https://deb.debian.org/debian trixie main' > /etc/apt/sources.list.d/python-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends --arch-only "python3.13=$version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source "python3.13=$version"
cd python3.13-3.13.5

apply_cpython_patch() {
  name=$1
  upstream_commit=$2
  digest=$3
  shift 3
  curl -fLsS --retry 2 "https://github.com/python/cpython/commit/$upstream_commit.patch" -o "/backport-src/$name.patch"
  printf '%s  %s\n' "$digest" "/backport-src/$name.patch" | sha256sum --check
  awk -v sources="$*" '
    BEGIN {
      count = split(sources, paths, " ")
      for (i = 1; i <= count; i++) selected["a/" paths[i]] = 1
    }
    /^diff --git / { include = $3 in selected }
    include
  ' \
    "/backport-src/$name.patch" > "debian/patches/$name.patch"
  test -s "debian/patches/$name.patch"
  patch --batch --forward --fuzz=0 --no-backup-if-mismatch -p1 -i "debian/patches/$name.patch"
  printf '%s\n' "$name.patch" >> debian/patches/series
}

apply_cpython_patch CVE-2026-19445 d8717ed01717a9641686e6e6f83f0ab8af235e2c \
  ce4e3df09e9109c39a2acb1096844863f9aca2acfb940ed920434747cdb40371 Modules/_ssl.c
apply_cpython_patch CVE-2026-19553 f4e43ba525187282f2011da0e6ffc0d2b08d8062 \
  858c259bc5c99a471c688f91c0c5fd37f919d4465e09a6f3a147134696ff3b52 Lib/ssl.py
# Apply the CPython 3.13 proposal to Debian's shipped sources.
apply_cpython_patch CVE-2026-115791 4e1d94f1ea6ea92996b86c0efc8867e77962a16c \
  8f36ed35ac405aa59223ca18e45942aa06f5f4fea2fde14b042e27fc6d24c201 \
  Lib/gzip.py Lib/runpy.py Lib/tarfile.py Lib/zipfile/__init__.py Modules/main.c Python/sysmodule.c

# Adapt CPython 3.13 fixes to Debian's older HTML, Expat and archive code.
install -m 0644 /tmp/python3.13-stable-adaptations.patch debian/patches/quant-security.patch
patch --batch --forward --fuzz=0 --no-backup-if-mismatch -p1 -i debian/patches/quant-security.patch
printf '%s\n' quant-security.patch >> debian/patches/series

{
  printf '%s\n' "python3.13 ($version+$revision) trixie; urgency=high" '' \
    '  * Backport CPython fixes for CVE-2026-19445 and CVE-2026-19553.' \
    '  * Adapt the CPython fixes for CVE-2026-15308, CVE-2026-7210 and CVE-2026-82049.' \
    '  * Backport safe import paths for the archive CLIs (CVE-2026-115791).' '' \
    ' -- Quant build <build@quant.invalid>  Sat, 05 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.quant
mv debian/changelog.quant debian/changelog
# Hermes configures buffering and bytecode for deployed services. Debian's
# build suite tests Python's defaults in child processes.
unset PYTHONUNBUFFERED PYTHONDONTWRITEBYTECODE
DEB_BUILD_OPTIONS=parallel=3 dpkg-buildpackage -B -uc -us

arch=$(dpkg --print-architecture)
for name in python3.13 python3.13-dev python3.13-minimal python3.13-venv \
  libpython3.13 libpython3.13-dev libpython3.13-minimal libpython3.13-stdlib; do
  cp "../${name}_${version}+${revision}_${arch}.deb" /backport-packages/
done
