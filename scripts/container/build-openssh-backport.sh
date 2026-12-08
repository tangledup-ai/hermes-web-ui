#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive

version=1:10.6p2-1
profile=noudeb,pkg.openssh.nognome
printf '%s\n' 'deb-src https://deb.debian.org/debian forky main' > /etc/apt/sources.list.d/openssh-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends --arch-only -P"$profile" "openssh=$version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source "openssh=$version"
cd openssh-10.6p2
# Retain the Debian package split, configuration and test suite.
{
  printf '%s\n' 'openssh (1:10.6p2-1+quant1) trixie; urgency=high' '' \
    '  * Rebuild the Debian client and common packages against trixie libraries.' '' \
    ' -- Quant build <build@quant.invalid>  Thu, 03 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.backport
mv debian/changelog.backport debian/changelog
DEB_BUILD_OPTIONS=parallel=3 dpkg-buildpackage -b -uc -us -P"$profile"
cp ../openssh-client_*.deb ../openssh-common_*.deb /backport-packages/
