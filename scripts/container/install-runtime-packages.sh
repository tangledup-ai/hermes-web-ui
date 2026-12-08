#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive

case "$(dpkg --print-architecture)" in
  amd64)
    arch=amd64
    docker_digest=d75fe7383c11d1399736f937b2146019f0b38801c96358664dd3c85ca97188f0
    ;;
  arm64)
    arch=arm64
    docker_digest=33d2004c19254a4eca1425f53cc4493d9a1d230d6d85428e6a5bdab0381832b5
    ;;
  *) echo 'Unsupported Hermes container architecture' >&2; exit 1 ;;
esac

docker_package=/tmp/docker-ce-cli.deb
curl -fLsS --retry 2 -o "$docker_package" \
  "https://download.docker.com/linux/debian/dists/trixie/pool/stable/$arch/docker-ce-cli_29.9.3-1~debian.13~trixie_${arch}.deb"
printf '%s  %s\n' "$docker_digest" "$docker_package" | sha256sum --check

apt-get -o Acquire::Retries=2 update
set -- \
  /backport-packages/openssh-client_*.deb /backport-packages/openssh-common_*.deb \
  /libxml-packages/libxml2_*.deb "$docker_package"
for backport in /curl-packages/*.deb /python-packages/*.deb /expat-packages/*.deb /git-packages/*.deb /openssl-packages/*.deb; do
  name=$(dpkg-deb --field "$backport" Package)
  if dpkg-query --status "$name" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    set -- "$@" "$backport"
  fi
done

# The entries are from Debian's signed Forky package indexes. Install only
# upgrades for packages already in the base; keep Trixie as the sole APT source.
mkdir /tmp/debian-runtime-packages
while read -r package_arch name digest path; do
  if [ "$package_arch" != "$arch" ] && [ "$package_arch" != all ]; then
    continue
  fi
  if dpkg-query --status "$name" 2>/dev/null | grep -qx 'Status: install ok installed'; then
    package="/tmp/debian-runtime-packages/${path##*/}"
    curl -fLsS --retry 2 -o "$package" "https://deb.debian.org/debian/$path"
    printf '%s  %s\n' "$digest" "$package" | sha256sum --check
    set -- "$@" "$package"
  fi
done < /tmp/debian-runtime-packages.list

# docker-ce-cli replaces the base image's docker-cli in the same transaction.
apt-get install -y --no-install-recommends systemd-standalone-sysusers libtk8.6 docker-cli- "$@"
# The pinned Hermes base provides an unpackaged library ahead of Debian's.
rm -f /usr/local/lib/libsqlite3.so /usr/local/lib/libsqlite3.so.0 /usr/local/lib/libsqlite3.so.3.53.4
ldconfig
test "$(/usr/bin/python3.13 -c 'import sqlite3; print(sqlite3.sqlite_version)')" = '3.54.1'
test "$(/usr/bin/python3.13 -c 'import ssl; print(ssl.OPENSSL_VERSION.split()[1])')" = '3.5.10'
audit=$(dpkg --audit)
if [ -n "$audit" ]; then
  printf '%s\n' "$audit" >&2
  exit 1
fi
ssh -V
docker --version
git --version
curl --version
openssl version
/usr/bin/python3.13 --version
rm -rf /var/lib/apt/lists/* "$docker_package" /tmp/debian-runtime-packages
