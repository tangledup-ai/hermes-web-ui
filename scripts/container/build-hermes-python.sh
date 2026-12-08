#!/bin/sh
set -eu
export DEBIAN_FRONTEND=noninteractive
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset PYTHONPATH PYTHONHOME PYTHONUNBUFFERED PYTHONDONTWRITEBYTECODE PYTHONEXECUTABLE VIRTUAL_ENV

version=3.14.10
revision=quant2
sqlite_version=$(dpkg-query -W -f='${Version}' libsqlite3-0)
x11_version=$(dpkg-query -W -f='${Version}' libx11-6)
xrender_version=$(dpkg-query -W -f='${Version}' libxrender1)
zstd_version=$(dpkg-query -W -f='${Version}' libzstd1)
printf '%s\n' 'deb https://deb.debian.org/debian forky main' > /etc/apt/sources.list.d/python-build.list
apt-get -o Acquire::Retries=2 update
apt-get install -y --no-install-recommends -t trixie \
  build-essential pkg-config patchelf libbz2-dev libdb-dev libedit-dev libffi-dev \
  liblzma-dev libncurses-dev tk-dev uuid-dev zlib1g-dev \
  "libsqlite3-dev=$sqlite_version" "libx11-dev=$x11_version" \
  "libxrender-dev=$xrender_version" "libzstd-dev=$zstd_version" \
  /expat-packages/libexpat1-dev_*.deb /openssl-packages/libssl-dev_*.deb

mkdir /python-source /python-runtime
cd /python-source
source="Python-$version.tar.xz"
curl -fLsS --retry 2 "https://www.python.org/ftp/python/$version/$source" -o "$source"
printf '%s  %s\n' de414a57119abef52784d8993e341d53aed635fc2b05c2607d9f98a2c5b72032 "$source" | sha256sum --check
curl -fLsS --retry 2 https://github.com/python/cpython/pull/160984.patch -o hashlib-fips.patch
printf '%s  %s\n' 354b902de019de244b93822d5cf734c830a34ef055d52f466f7f560546dc6b28 hashlib-fips.patch | sha256sum --check
curl -fLsS --retry 2 https://github.com/python/cpython/commit/8aa5d657e4d3f1a4cca5ff6c976e2e868e0a9056.patch -o archive-cli.patch
printf '%s  %s\n' 8a7433a993b2544fd0059f5aea029bdcb538469d784ce458e05322b40b8da32b archive-cli.patch | sha256sum --check
tar -xf "$source"
cd "Python-$version"
git apply --whitespace=error ../hashlib-fips.patch
git apply --whitespace=error --include=Lib/gzip.py --include=Lib/runpy.py --include=Lib/tarfile.py \
  --include=Lib/zipfile/__init__.py --include=Modules/main.c --include=Python/sysmodule.c ../archive-cli.patch

CFLAGS="$(dpkg-buildflags --get CFLAGS)" \
  CPPFLAGS="$(dpkg-buildflags --get CPPFLAGS)" \
  LDFLAGS="$(dpkg-buildflags --get LDFLAGS) -Wl,-z,now -Wl,-z,noexecstack" \
  ./configure --prefix=/opt/quant-python --enable-shared --with-system-expat \
    --with-readline=editline --with-dbmliborder=bdb \
    --enable-loadable-sqlite-extensions --with-ensurepip=no
make -j4
LD_LIBRARY_PATH="$PWD" ./python -m test -j3 \
  test_pyexpat test_xml_etree test_xml_etree_c test_hashlib test_ssl \
  test_gzip test_tarfile test_zipfile test_runpy \
  test_sqlite3 test_venv test_site test_sysconfig test_embed test_tkinter
make -j3 install

patchelf --set-rpath '$ORIGIN/../lib' /opt/quant-python/bin/python3.14
patchelf --set-rpath '$ORIGIN' /opt/quant-python/lib/libpython3.so
install -m 0644 LICENSE /opt/quant-python/LICENSE
/opt/quant-python/bin/python3.14 - <<'PY'
import pyexpat
import sqlite3
import ssl
import subprocess
import tkinter

assert ssl.OPENSSL_VERSION.split()[1] == '3.5.10'
assert sqlite3.sqlite_version == '3.54.1'
assert 'libexpat.so.1' in subprocess.check_output(['ldd', pyexpat.__file__], text=True)
assert tkinter.Tcl().eval('info patchlevel')
PY

tar --sort=name --mtime=@1792886400 --owner=0 --group=0 --numeric-owner \
  -czf "/python-runtime/cpython-$version-$revision.tar.gz" -C /opt quant-python
