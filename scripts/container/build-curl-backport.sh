#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive

version=8.14.1-2+deb13u7
printf '%s\n' 'deb-src https://deb.debian.org/debian trixie main' > /etc/apt/sources.list.d/curl-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends --arch-only "curl=$version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source "curl=$version"
cd curl-8.14.1

download_archive() {
  curl -fLsS --retry 2 "https://snapshot.ubuntu.com/ubuntu/$2/pool/main/c/curl/$1" -o "/backport-src/$1"
  printf '%s  %s\n' "$3" "/backport-src/$1" | sha256sum --check
}

apply_archive_patch() {
  tar -xOf "/backport-src/$1" "debian/patches/$2.patch" > /backport-src/curl-upstream.patch
  awk '/^(--- |diff --git )/ { include = ($2 ~ "^(a|curl-8[.]14[.]1[.]orig)/(lib|src|include|docs/libcurl)/") } include' \
    /backport-src/curl-upstream.patch > "debian/patches/$2.patch"
  test -s "debian/patches/$2.patch"
  patch --batch --forward --fuzz=0 --no-backup-if-mismatch -p1 -i "debian/patches/$2.patch"
  printf '%s\n' "$2.patch" >> debian/patches/series
}

# Archive SHA-256 values are from Ubuntu's signed questing-security and noble-security indexes.
questing=curl_8.14.1-2ubuntu1.5.debian.tar.xz
noble=curl_8.5.0-2ubuntu10.16.debian.tar.xz
download_archive "$questing" 20260712T000000Z 1a8c8aaefae0e37a035fec13efd961fd56784c62cbd76ec4ebfc8888f5602fbd
download_archive "$noble" 20261203T000000Z 4ccc6c6a0c4b41c4d753d60c2991541c7f2a41d81c0000f582cf6b4901c746a4
for cve in CVE-2026-8926 CVE-2026-9079 CVE-2026-10536 CVE-2026-8458 CVE-2026-12064; do
  apply_archive_patch "$questing" "$cve"
done
apply_archive_patch "$noble" CVE-2026-11856

install -m 0644 /tmp/curl-8.14.1-stable-adaptations.patch debian/patches/quant-security.patch
patch --batch --forward --fuzz=0 --no-backup-if-mismatch -p1 -i debian/patches/quant-security.patch
printf '%s\n' quant-security.patch >> debian/patches/series

{
  printf '%s\n' "curl ($version+quant2) trixie; urgency=high" '' \
    '  * Backport CVE-2026-8926, CVE-2026-9079, CVE-2026-10536 and CVE-2026-11856.' '' \
    '  * Backport CVE-2026-8458 and CVE-2026-12064.' '' \
    '  * Adapt the curl fixes for CVE-2026-18924, CVE-2026-86414 and CVE-2026-92388.' '' \
    ' -- Quant build <build@quant.invalid>  Thu, 03 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.quant
mv debian/changelog.quant debian/changelog
DEB_BUILD_OPTIONS=parallel=3 dpkg-buildpackage -B -uc -us

arch=$(dpkg --print-architecture)
for name in curl libcurl3t64-gnutls libcurl4t64 libcurl4-gnutls-dev libcurl4-openssl-dev; do
  cp "../$name"_"$version"+quant2_"$arch".deb /backport-packages/
done
