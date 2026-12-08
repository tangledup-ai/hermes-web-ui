#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

base_version=3.5.9-1~deb13u1
upstream_version=3.5.10
version=$upstream_version-0+deb13u1+quant1
archive=openssl_$upstream_version.orig.tar.gz
printf '%s\n' 'deb-src https://deb.debian.org/debian trixie main' > /etc/apt/sources.list.d/openssl-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends "openssl=$base_version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source --download-only --diff-only "openssl=$base_version"

# The digest was verified against the OpenSSL release signature and its
# published signing key B146647E45A7B33947AB226B2A2C87D161692D40.
curl -fLsS --retry 2 -o "$archive" \
  "https://github.com/openssl/openssl/releases/download/openssl-$upstream_version/openssl-$upstream_version.tar.gz"
printf '%s  %s\n' 809c73022dfbda5dc7c6c6908cb838d59cbbace61c02f4e6b5cbf0b3c456ca03 "$archive" | sha256sum --check
tar -xf "$archive"
cd "openssl-$upstream_version"
tar -xf "../openssl_$base_version.debian.tar.xz"

{
  printf '%s\n' "openssl ($version) trixie; urgency=medium" '' \
    '  * Rebuild the upstream OpenSSL 3.5.10 security release against Debian 13.' '' \
    ' -- Quant build <build@quant.invalid>  Thu, 03 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.quant
mv debian/changelog.quant debian/changelog

HARNESS_JOBS=4 DEB_BUILD_OPTIONS='parallel=4 terse' dpkg-buildpackage -b -uc -us

arch=$(dpkg --print-architecture)
for package in openssl openssl-provider-legacy libssl3t64 libssl-dev; do
  cp "../${package}_${version}_${arch}.deb" /backport-packages/
done
