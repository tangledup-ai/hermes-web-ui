#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive

version=2.12.7+dfsg+really2.9.14-2.1+deb13u3
printf '%s\n' 'deb-src https://deb.debian.org/debian trixie main' > /etc/apt/sources.list.d/libxml-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends --arch-only "libxml2=$version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source "libxml2=$version"
cd libxml2-2.12.7+dfsg+really2.9.14

apply_upstream_patch() {
  curl -fLsS --retry 2 "https://github.com/GNOME/libxml2/commit/$2.patch" -o "debian/patches/$1.patch"
  printf '%s  %s\n' "$3" "debian/patches/$1.patch" | sha256sum --check
  patch --batch --forward --fuzz=0 -p1 -i "debian/patches/$1.patch"
  printf '%s\n' "$1.patch" >> debian/patches/series
}

apply_upstream_patch CVE-2026-86138 a4cba4b5b5a8c42e155ed42d2d2a44955465a2e4 f207c148a8defa5fcf564a05396748b1cf23e9788ae174a750556efdf9261f29
apply_upstream_patch CVE-2026-86140 d1686f91dbda141a752200419d35639fd6b38340 5e51f8dcadfe3294a15d9e8644d61e8d92bd5b9e72c10cf13ef010eccfbfa4df

# Ubuntu's Noble update backports these fixes to the same 2.9.14 baseline.
# Verify the source packaging archive against the Ubuntu signed archive index.
ubuntu_archive=libxml2_2.9.14+dfsg-1.3ubuntu3.10.debian.tar.xz
curl -fLsS --retry 2 \
  "https://snapshot.ubuntu.com/ubuntu/20261203T000000Z/pool/main/libx/libxml2/$ubuntu_archive" \
  -o "/backport-src/$ubuntu_archive"
printf '%s  %s\n' d2d821830eb60edbcfcbe30e2827420e9e439e98c85c812352969cdda764d60b \
  "/backport-src/$ubuntu_archive" | sha256sum --check
for cve in CVE-2026-6653 CVE-2026-74860 CVE-2026-86142 CVE-2026-86143 CVE-2026-86144; do
  tar -xOf "/backport-src/$ubuntu_archive" "debian/patches/$cve.patch" > "debian/patches/$cve.patch"
  patch --batch --forward --fuzz=0 -p1 -i "debian/patches/$cve.patch"
  printf '%s\n' "$cve.patch" >> debian/patches/series
done

# CVE-2026-76781 needs different context around Debian's catalog deduplication.
install -m 0644 /tmp/libxml2-catalog-backport.patch debian/patches/CVE-2026-76781.patch
patch --batch --forward --fuzz=0 -p1 -i debian/patches/CVE-2026-76781.patch
printf '%s\n' CVE-2026-76781.patch >> debian/patches/series

{
  printf '%s\n' "libxml2 ($version+quant3) trixie; urgency=high" '' \
    '  * Apply upstream fixes for CVE-2026-86138 and CVE-2026-86140.' '' \
    '  * Apply Ubuntu Noble backports for CVE-2026-6653, CVE-2026-74860,' \
    '    CVE-2026-86142, CVE-2026-86143 and CVE-2026-86144.' '' \
    '  * Adapt the CVE-2026-76781 fix to the Debian catalog patches.' '' \
    ' -- Quant build <build@quant.invalid>  Thu, 03 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.backport
mv debian/changelog.backport debian/changelog
DEB_BUILD_OPTIONS=parallel=3 dpkg-buildpackage -B -uc -us
cp ../libxml2_*_"$(dpkg --print-architecture)".deb /backport-packages/
