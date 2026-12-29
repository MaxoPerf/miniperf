#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/cache/cached.sh"

root="${GITHUB_WORKSPACE:?}/.native-tools/testng"
mkdir -p "$root/archives"
cd "$root"

case "$(uname -m)" in
  x86_64)
    firefox_arch=linux-x86_64
    firefox_sha=3cd015b2a42a2ae679680bfc711c3fcc1e18efc76c0c1a91e3a020b5a1747c03
    gecko_arch=linux64
    gecko_sha=e815130ea95983e162ae91843b48d3a3ce991735635fce83a647afde21e09f7e
    ;;
  aarch64)
    firefox_arch=linux-aarch64
    firefox_sha=33ba86ddbf361fcc55e63dc4133370de2ed2a46d51f7d87bd753936aa54d03ff
    gecko_arch=linux-aarch64
    gecko_sha=8fd90b951422fbad5b56539fb344dff66eb3f986d615d8d6fde9f1f62dad610c
    ;;
  *) echo "Unsupported TestNG Firefox architecture: $(uname -m)" >&2; exit 1 ;;
esac

fetch() {
  local url=$1 file=$2 sha=$3 mirror=${4:-} remote
  local archive="$root/archives/$file"
  if [[ ! -f $archive ]]; then
    for remote in "$url" "$mirror"; do
      [[ -n $remote ]] || continue
      echo "Fetching $remote" >&2
      if curl --fail --location --proto '=https,http' --proto-redir '=https' --silent --show-error \
          --retry 5 --retry-all-errors --connect-timeout 15 --max-time 180 "$(cached "$remote")" --output "$archive.part"; then
        printf '%s  %s\n' "$sha" "$archive.part" | sha256sum --check
        mv "$archive.part" "$archive"
        break
      fi
    done
  fi
  printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
}

maven() {
  fetch "https://repo.maven.apache.org/maven2/$1" "$2" "$3" \
    "https://maven-central.storage-download.googleapis.com/maven2/$1"
}

maven org/eclipse/jdt/ecj/3.38.0/ecj-3.38.0.jar ecj.jar 97c566b120009c203a2fc8b291f4a9adbc171cf1ccb70f06f6b4e1828c00ce8e
maven org/junit/platform/junit-platform-console-standalone/1.10.2/junit-platform-console-standalone-1.10.2.jar junit.jar a1de557821293ce903c213c694165fff532cf92081bac4238b9e05b35f04f43f
maven org/testng/testng/7.10.2/testng-7.10.2.jar testng.jar 225fd56447f2e5e439db3b483a79cd9f294fad9f357f8352b12ee6a3411ebb15
maven com/beust/jcommander/1.82/jcommander-1.82.jar jcommander.jar deeac157c8de6822878d85d0c7bc8467a19cc8484d37788f7804f039dde280b1
maven org/slf4j/slf4j-api/2.0.16/slf4j-api-2.0.16.jar slf4j.jar a12578dde1ba00bd9b816d388a0b879928d00bab3c83c240f7013bf4196c579a
fetch https://github.com/SeleniumHQ/selenium/releases/download/selenium-4.34.0/selenium-server-4.34.0.jar selenium.jar c4ca7b2453abec28ac705cfc61321ba7ed62e886fbfd54c997b133d73c69c508
fetch "https://archive.mozilla.org/pub/firefox/releases/162.0/$firefox_arch/en-US/firefox-162.0.tar.xz" firefox.tar.xz "$firefox_sha"
fetch "https://github.com/mozilla/geckodriver/releases/download/v0.37.1/geckodriver-v0.37.1-$gecko_arch.tar.gz" geckodriver.tar.gz "$gecko_sha"
tar -xJf archives/firefox.tar.xz
tar -xzf archives/geckodriver.tar.gz
test -x "${JAVA_HOME:?}/bin/javac"
{
  printf 'MINIPERF_TEST_JAVA=%s/bin/java\n' "$JAVA_HOME"
  printf 'MINIPERF_TEST_ECJ_JAR=%s/archives/ecj.jar\n' "$root"
  printf 'MINIPERF_TEST_JUNIT_JAR=%s/archives/junit.jar\n' "$root"
  printf 'MINIPERF_TEST_TESTNG_CP=%s/archives/testng.jar:%s/archives/jcommander.jar:%s/archives/slf4j.jar\n' "$root" "$root" "$root"
  printf 'MINIPERF_TEST_SELENIUM_JAVA_CP=%s/archives/selenium.jar\n' "$root"
  printf 'MINIPERF_TEST_FIREFOX=%s/firefox/firefox\n' "$root"
  printf 'MINIPERF_TEST_GECKODRIVER=%s/geckodriver\n' "$root"
} >> "${GITHUB_ENV:?}"
