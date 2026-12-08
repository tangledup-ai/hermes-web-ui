#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
export PATH=/usr/sbin:/usr/bin:/sbin:/bin

packaging_version=2.55.0-1
upstream_version=2.55.1
version=$upstream_version-1+quant1
printf '%s\n' 'deb-src https://deb.debian.org/debian sid main' > /etc/apt/sources.list.d/git-source.list
apt-get -o Acquire::Retries=2 update
apt-get -y build-dep --no-install-recommends "git=1:$packaging_version"

mkdir -p /backport-src /backport-packages
cd /backport-src
apt-get source "git=1:$packaging_version"

# Digest verified against Junio C Hamano's detached signature for the upstream release.
archive=git_"$upstream_version".orig.tar.xz
curl -fLsS --retry 2 "https://mirrors.edge.kernel.org/pub/software/scm/git/git-$upstream_version.tar.xz" -o "$archive"
printf '%s  %s\n' 7bc345dba23c9089fa71bcf4e793d13d204fdc99b96abc118b3a29c18159eb16 "$archive" | sha256sum --check
tar -xf "$archive"
cp -a git-2.55.0/debian "git-$upstream_version/"
cd "git-$upstream_version"

# Keep the Linux fsmonitor capabilities of Debian 13's Git. Its replacement
# tests found a crash in the new built-in daemon when a directory moves up.
printf '%s\n' 'FSMONITOR_DAEMON_BACKEND =' 'FSMONITOR_OS_SETTINGS =' >> config.mak

{
  printf '%s\n' "git (1:$version) trixie; urgency=high" '' \
    '  * Rebuild upstream Git 2.55.1 against Debian 13.' \
    '  * Preserve the Linux fsmonitor capabilities of the Debian 13 package.' '' \
    ' -- Quant build <build@quant.invalid>  Thu, 03 Dec 2026 00:00:00 +0000' ''
  cat debian/changelog
} > debian/changelog.quant
mv debian/changelog.quant debian/changelog
unset PYTHONUNBUFFERED PYTHONDONTWRITEBYTECODE
DEB_BUILD_OPTIONS='parallel=3 terse' dpkg-buildpackage -b -uc -us

arch=$(dpkg --print-architecture)
cp "../git_$version"_"$arch".deb "../git-man_$version"_all.deb /backport-packages/
