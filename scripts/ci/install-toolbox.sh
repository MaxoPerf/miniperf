#!/usr/bin/env bash
# Installs every Linux test tool on a hosted Ubuntu 24.04 runner and checks each version.
# .github/actions/toolbox sources this file after npm ci and the build. Apache Bench, Siege and
# Tsung are not here: their pinned packages exist only for Ubuntu 26.04 (install-classic.sh).
set -euo pipefail
source scripts/ci/cache/cached.sh
: "${RUNNER_TEMP:?}" "${GITHUB_WORKSPACE:?}" "${GITHUB_ENV:?}" "${GITHUB_PATH:?}"
: "${JAVA_HOME:?}" "${JAVA_8_HOME:?}" "${JAVA_25_HOME:?}" "${PYTHON_311:?}" "${PYTHON_312:?}"

cd "$GITHUB_WORKSPACE"
arch=$(uname -m)
case "$arch" in
  x86_64)
    k6_arch=amd64 k6_sha=c7f03434854f837b6790ee81572e4b0f955241974c79a43cbb9f8d0fef069589
    dotnet_arch=x64 dotnet_sha=452c6e473408c85cfad683798e2ba744e002ca4f99423c6c1285b4f93dae0626
    jdk_arch=x64 jdk_sha=810d3773df7e0d6c4394e4e244b264c8b30e0b05a0acf542d065fd78a6b65c2f
    chrome=131.0.6778.204 chrome_arch=linux64
    chrome_sha=fba7d5e87cdcf0dc974c9ac8a0a9dbcf5686c935455d5e6beed337c6ada88bc2
    chromedriver_sha=7a444e38b944dee838f6063712382c3dff7ccae395821dbb9dbde28ec5d08468
    ;;
  aarch64)
    k6_arch=arm64 k6_sha=6be08e8578af0ca79ce7d5f8f6e1adb4cae080d6752a342295260fe246655b1f
    dotnet_arch=arm64 dotnet_sha=11bc60565c8cfe309e8af679b1ca8b6ec2cd7bb026aa608f21decceae00fe3c1
    jdk_arch=aarch64 jdk_sha=edf0da4debe7cf475dbe320d174d6eed81479eb363f41e38a2efb740428c603a
    chrome=159.0.8154.112 chrome_arch=linux-arm64 # Chrome 131 has no build for ARM.
    chrome_sha=e843c235a8544e90d5db31d8113d49b3cffc40e57e3701280791a455c2994b5d
    chromedriver_sha=2e8fe68aceaf8dbcb2333ea7340f94e7c1804cbab17cb425b14da5dba5ddf8af
    ;;
  *) echo "Unsupported toolbox architecture: $arch" >&2; exit 1 ;;
esac

tools="$GITHUB_WORKSPACE/.native-tools"
downloads="$tools/downloads"
k6="$tools/k6-v0.54.0-linux-$k6_arch"
js="$GITHUB_WORKSPACE/.native-js/node_modules"
wdio="$GITHUB_WORKSPACE/.native-wdio/node_modules"
appium="$GITHUB_WORKSPACE/.native-appium"
python="$RUNNER_TEMP/functional-venv/bin"
load="$RUNNER_TEMP/load-venv/bin"
archives="$RUNNER_TEMP/load-archives"
jdk21="$RUNNER_TEMP/jdk21"
dotnet="$RUNNER_TEMP/dotnet"
tmp="$RUNNER_TEMP/native-tmp"
logs="$RUNNER_TEMP/toolbox-logs"
mkdir -p "$downloads" "$jdk21" "$dotnet" "$tmp" "$logs" "$HOME/.nuget/packages"
export npm_config_cache="$tools/npm" npm_config_prefer_offline=true PIP_CACHE_DIR="$tools/pip"

# fetch <file> <sha256> <url>...: keeps the archive for the cache and verifies it on every use. The next attempt
# continues a stopped download. It starts over after a wrong checksum, or when a host cannot continue (curl code 33).
fetch() {
  local file="$downloads/$1" sha=$2 url code
  shift 2
  for url in "$@"; do
    [ ! -s "$file" ] || break
    code=0
    curl --fail --location --continue-at - --retry 3 --retry-all-errors --retry-delay 5 --connect-timeout 20 --max-time 600 \
      --speed-limit 50000 --speed-time 30 "$(cached "$url")" -o "$file.part" || code=$?
    case $code in 0) mv "$file.part" "$file" ;; 33) rm -f "$file.part" ;; esac
  done
  printf '%s  %s\n' "$sha" "$file" | sha256sum --check || { rm -f "$file"; return 1; }
}

k6() {
  fetch k6.tar.gz "$k6_sha" "https://github.com/grafana/k6/releases/download/v0.54.0/k6-v0.54.0-linux-$k6_arch.tar.gz"
  tar -xzf "$downloads/k6.tar.gz" -C "$tools"
}

dotnet_sdk() {
  fetch dotnet.tar.gz "$dotnet_sha" "https://builds.dotnet.microsoft.com/dotnet/Sdk/8.0.406/dotnet-sdk-8.0.406-linux-$dotnet_arch.tar.gz"
  tar -xzf "$downloads/dotnet.tar.gz" -C "$dotnet"
}

jmeter() {
  # Apache hosts are often unreachable from ARM runners. The checksum covers every source.
  fetch jmeter.tgz f68efc17fe060f698c48a6abe2599a933927486bda2924dbe14c74895318ddde \
    https://dlcdn.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz \
    https://downloads.apache.org/jmeter/binaries/apache-jmeter-5.6.3.tgz \
    https://archive.apache.org/dist/jmeter/binaries/apache-jmeter-5.6.3.tgz \
    'https://www.apache.org/dyn/closer.lua?action=download&filename=jmeter/binaries/apache-jmeter-5.6.3.tgz'
  tar -xzf "$downloads/jmeter.tgz" -C "$tools"
}

chrome() {
  local base=https://storage.googleapis.com/chrome-for-testing-public/$chrome/$chrome_arch
  fetch chrome.zip "$chrome_sha" "$base/chrome-$chrome_arch.zip"
  fetch chromedriver.zip "$chromedriver_sha" "$base/chromedriver-$chrome_arch.zip"
  unzip -qo "$downloads/chrome.zip" -d "$tools"
  unzip -qo "$downloads/chromedriver.zip" -d "$tools"
}

vegeta() { bash scripts/ci/install-vegeta.sh; }

testng_firefox() { bash scripts/ci/install-testng.sh; }

gatling_grinder() {
  fetch temurin21.tar.gz "$jdk_sha" "https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.9%2B10/OpenJDK21U-jdk_${jdk_arch}_linux_hotspot_21.0.9_10.tar.gz"
  tar -xzf "$downloads/temurin21.tar.gz" --strip-components=1 -C "$jdk21"
  rm -rf "$RUNNER_TEMP/scala-fixture-cache" "$RUNNER_TEMP/scala-repository"
  JAVA_HOME="$jdk21" PATH="$jdk21/bin:$PATH" XDG_CACHE_HOME="$downloads" bash scripts/ci/install-jvm-load.sh
}

functional_python() {
  "$PYTHON_312" -m venv "$RUNNER_TEMP/functional-venv"
  "$python/python" -m pip install 'pytest==8.3.4' 'pytest-xdist==3.6.1' 'execnet==2.1.1' 'robotframework==7.2.2' 'apiritif==1.1.3' 'selenium==4.37.0'
}

locust_molotov() {
  "$PYTHON_311" -m venv "$RUNNER_TEMP/load-venv"
  "$load/python" -m pip download --dest "$archives" --require-hashes --only-binary=:all: -r scripts/ci/load-python-build.txt
  "$load/python" -m pip install --no-index --find-links "$archives" --require-hashes -r scripts/ci/load-python-build.txt
  "$load/python" -m pip download --dest "$archives" --require-hashes --no-build-isolation --only-binary=:all: --no-binary=molotov -r scripts/ci/load-python.txt
  "$load/python" -m pip install --no-index --find-links "$archives" --require-hashes --no-build-isolation -r scripts/ci/load-python.txt
  "$load/python" -m pip check
}

npm_tools() { npm install --prefix "$1" --no-save --ignore-scripts --no-audit --no-fund "${@:2}"; }

playwright_mocha_newman() {
  npm_tools .native-js '@playwright/test@1.50.1' 'mocha@11.1.0' 'newman@6.2.1'
  # Playwright deletes cached browsers of a version whose package is missing, so both packages come first.
  # Another job installs the system libraries, so the check for them would only warn too early.
  export PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS=1 PLAYWRIGHT_SKIP_BROWSER_GC=1
  node node_modules/playwright-core/cli.js install ffmpeg chromium firefox webkit
  "$js/.bin/playwright" install chromium
}

webdriverio() {
  npm_tools .native-wdio '@wdio/cli@9.32.0' '@wdio/local-runner@9.32.0' '@wdio/mocha-framework@9.32.0' '@wdio/junit-reporter@9.32.0'
}

appium() { npm_tools .native-appium 'appium@1.22.0'; }

docker_images() {
  docker pull --quiet maven:3.9-eclipse-temurin-21
  docker pull --quiet eclipse-temurin:21-jre
}

# Everything that uses apt is in this one job, because apt cannot run twice at the same time.
ubuntu_mqtt_jmeter_plugins() {
  # The packages of the browsers have over 200 MB, so they are kept in the cache too.
  mkdir -p "$tools/apt/partial"
  echo "Acquire::Retries \"5\"; Acquire::http::Timeout \"30\"; Dir::Cache::archives \"$tools/apt\";" | sudo tee /etc/apt/apt.conf.d/80toolbox >/dev/null
  # The mirror of the runner's cloud can be very slow. Try again without it when the list has another one.
  if [ "$attempt" != 1 ] && grep -q 'priority:2' /etc/apt/apt-mirrors.txt; then sudo sed -i '/priority:1$/d' /etc/apt/apt-mirrors.txt; fi
  sudo dpkg --configure -a # A stopped attempt can leave packages half installed.
  # Playwright runs apt-get update itself; a 403 from the Microsoft repo is not retryable, so drop that source first.
  { grep -rlE '^(deb|URIs:).*packages\.microsoft\.com' /etc/apt/sources.list.d || true; } | xargs -r sudo rm -f
  bash scripts/ci/install-ubuntu.sh openssh-server libnss3-tools xvfb x11-utils python3-pytest
  sudo mkdir -p /run/sshd
  node node_modules/playwright-core/cli.js install-deps chromium firefox webkit
  bash scripts/ci/install-mqtt.sh
  # Only root can read these, and the cache is saved without root.
  sudo rm -rf "$tools/apt/partial" "$tools/apt/lock"
  rm -rf "$tools/control-plugins"
  node --input-type=module <<'JS'
import {stageJmeterPlugins,jmeterConcurrencyPlugin,jmeterCommonPlugin,jmeterThroughputPlugin} from './dist/executors/load/jmeter-plugins.js';
import {resolve} from 'node:path';
await stageJmeterPlugins([jmeterConcurrencyPlugin,jmeterCommonPlugin,jmeterThroughputPlugin],resolve('.native-tools/control-plugins'),undefined,{'cache-dir':resolve('.native-tools/cache')},process.env,AbortSignal.timeout(120000));
JS
}

source scripts/ci/limited.sh
names=(k6 dotnet_sdk jmeter vegeta testng_firefox gatling_grinder functional_python locust_molotov playwright_mocha_newman appium docker_images ubuntu_mqtt_jmeter_plugins chrome webdriverio)
pids=()
for name in "${names[@]}"; do
  limited "$name" > "$logs/$name.log" 2>&1 &
  pids+=("$!")
done
failed=()
for i in "${!names[@]}"; do
  wait "${pids[$i]}" || failed+=("${names[$i]}")
  echo "::group::${names[$i]}"
  cat "$logs/${names[$i]}.log"
  echo '::endgroup::'
done
if [ "${#failed[@]}" -gt 0 ]; then
  for name in "${failed[@]}"; do
    echo "::error::Toolbox could not install $name"
    tail -n 5 "$logs/$name.log"
  done
  exit 1
fi

# Tests that build .NET projects run in the workspace or in TMPDIR. Without the pin they use the runner's newer SDK.
printf '%s\n' '{"sdk":{"version":"8.0.406","rollForward":"disable"}}' | tee global.json > "$tmp/global.json"

printf '%s\n' "$python" "$k6" "$dotnet" >> "$GITHUB_PATH"
cat >> "$GITHUB_ENV" <<E2
TMPDIR=$tmp
NODE_PATH=$js
MINIPERF_K6_PATH=$k6/k6
MINIPERF_NATIVE_K6_BINARY=$k6/k6
MINIPERF_NATIVE_K6_ARCHIVE=$downloads/k6.tar.gz
MINIPERF_JMETER_PATH=$tools/apache-jmeter-5.6.3/bin/jmeter
MINIPERF_JMETER_HOME=$tools/apache-jmeter-5.6.3
MINIPERF_NATIVE_JMETER_ARCHIVE=$downloads/jmeter.tgz
MINIPERF_JMETER_PLUGINS=$tools/control-plugins
MINIPERF_URL_PLUGIN_CACHE=$tools/cache
MINIPERF_LOCUST_PATH=$load/locust
MINIPERF_LOCUST_BINARY=$load/locust
MINIPERF_MOLOTOV_PATH=$load/molotov
MINIPERF_LOAD_PYTHON_ARCHIVES=$archives
MINIPERF_LOAD_PYTHON_INTERPRETER=$PYTHON_311
MINIPERF_GATLING_PATH=$RUNNER_TEMP/scala-maven/apache-maven-3.9.9/bin/mvn
MINIPERF_GRINDER_JAVA=$JAVA_8_HOME/bin/java
MINIPERF_JAVA_GOOD_HOME=$JAVA_HOME
MINIPERF_NATIVE_JAVA=$JAVA_HOME/bin/java
MINIPERF_JAVA_BAD_HOME=$JAVA_25_HOME
MINIPERF_INCOMPATIBLE_JAVA_PATH=$JAVA_25_HOME/bin/java
MINIPERF_APPIUM_BINARY=$appium/node_modules/.bin/appium
MINIPERF_TEST_PYTEST=$python/pytest
MINIPERF_TEST_APIRITIF_PYTEST=$python/pytest
MINIPERF_TEST_SELENIUM_PYTEST=$python/pytest
MINIPERF_PYTEST_PATH=$python/pytest
MINIPERF_TEST_PYTEST_PYTHON311=$load/pytest
MINIPERF_TEST_SELENIUM_PYTHON=$python/python
MINIPERF_REAL_BRIDGE_PYTHON=$python/python
MINIPERF_TEST_ROBOT=$python/robot
MINIPERF_TEST_ROBOT_PYTHON=$python/python
MINIPERF_TEST_DOTNET=$dotnet/dotnet
DOTNET_ROOT=$dotnet
MINIPERF_TEST_NUGET_PACKAGES=$HOME/.nuget/packages
MINIPERF_TEST_PLAYWRIGHT=$js/.bin/playwright
MINIPERF_TEST_MOCHA=$js/.bin/mocha
MINIPERF_TEST_NEWMAN=$js/.bin/newman
MINIPERF_TEST_WEBKIT=1
MINIPERF_TEST_HTTP_DRIVERS=k6,jmeter,locust,gatling
MINIPERF_QUALIFY_FUNCTIONAL_INSTALL=1
MINIPERF_ALLOW_UNSIGNED_PLUGINS=1
MINIPERF_NATIVE_DIAG=1
MINIPERF_TEST_CHROME=$tools/chrome-$chrome_arch/chrome
MINIPERF_TEST_CHROMEDRIVER=$tools/chromedriver-$chrome_arch/chromedriver
MINIPERF_TEST_WDIO=$wdio/.bin/wdio
MINIPERF_TEST_WDIO_NODE_MODULES=$wdio
E2
echo "$tools/chromedriver-$chrome_arch" >> "$GITHUB_PATH"
if [ "$arch" = x86_64 ]; then
  # A second pair, from the runner image.
  cat >> "$GITHUB_ENV" <<E2
MINIPERF_CHROMEDRIVER=$CHROMEWEBDRIVER/chromedriver
SYSTEM_CHROME=$(command -v google-chrome)
MINIPERF_TEST_EDGE=$(command -v microsoft-edge)
E2
fi

# GITHUB_ENV reaches later steps only, so read back what this script and the installers wrote.
while IFS='=' read -r name value; do
  [ -n "$value" ] || { echo "::error::Toolbox variable $name is empty: the runner lacks this tool"; exit 1; }
  export "$name=$value"
  [[ $value = /* ]] || continue
  IFS=: read -ra paths <<< "$value"
  for path in "${paths[@]}"; do
    [ -e "$path" ] || { echo "::error::Toolbox variable $name names a missing file: $path"; exit 1; }
  done
done < "$GITHUB_ENV"

# probe <tool> <version pattern> <command>...
probe() {
  local tool=$1 version=$2 output code=0
  shift 2
  output=$(timeout 60 "$@" 2>&1) || code=$?
  # Robot Framework exits with 251 after it prints its version.
  [ "$tool:$code" != 'Robot Framework:251' ] || code=0
  if [ "$code" != 0 ] || ! grep -Eq -- "$version" <<< "$output"; then
    printf '%s\n' "$output"
    echo "::error::Toolbox check failed for $tool: exit code $code, expected version $version"
    exit 1
  fi
  echo "Verified $tool"
}
probe k6 'k6 v0\.54\.0\b' "$MINIPERF_K6_PATH" version
probe JMeter '\b5\.6\.3\b' "$MINIPERF_JMETER_PATH" --version
probe Locust '\b2\.47\.0\b' "$MINIPERF_LOCUST_PATH" --version
probe Molotov '\b2\.6\b' "$MINIPERF_MOLOTOV_PATH" --version
probe Gatling '<gatling\.version>3\.13\.5<' cat "$MINIPERF_GATLING_PROJECT/pom.xml"
probe Maven 'Apache Maven 3\.9\.9\b' "$MINIPERF_GATLING_PATH" --version
probe Grinder '^Implementation-Version: 3\.11\b' unzip -p "$MINIPERF_GRINDER_HOME/lib/grinder.jar" META-INF/MANIFEST.MF
probe Vegeta '\bv12\.13\.0\b' "$MINIPERF_VEGETA_PATH" -version
probe 'Java 8' '\b1\.8\.0_472\b' "$MINIPERF_GRINDER_JAVA" -version
probe 'Java 17' '\b17\.0\.13\b' java -version
probe 'Java 21' '\b21\.0\.9\b' "$MINIPERF_GATLING_JAVA_HOME/bin/java" -version
probe 'Java 25' '\b25\.0\.1\b' "$MINIPERF_INCOMPATIBLE_JAVA_PATH" -version
probe .NET '^8\.0\.406$' "$MINIPERF_TEST_DOTNET" --version
probe pytest 'pytest 8\.3\.4\b' "$MINIPERF_TEST_PYTEST" --version
probe Apiritif '^1\.1\.3$' "$MINIPERF_REAL_BRIDGE_PYTHON" -c "from importlib.metadata import version; print(version('apiritif'))"
probe Selenium '^4\.37\.0$' "$MINIPERF_TEST_SELENIUM_PYTHON" -c 'import selenium; print(selenium.__version__)'
probe 'Robot Framework' 'Robot Framework 7\.2\.2\b' "$MINIPERF_TEST_ROBOT" --version
probe Playwright '\b1\.50\.1\b' "$MINIPERF_TEST_PLAYWRIGHT" --version
probe Mocha '\b11\.1\.0\b' "$MINIPERF_TEST_MOCHA" --version
probe Newman '\b6\.2\.1\b' "$MINIPERF_TEST_NEWMAN" --version
probe Appium '^1\.22\.0$' "$MINIPERF_APPIUM_BINARY" --version
probe Firefox 'Mozilla Firefox 162\.0[[:space:]]*$' "$MINIPERF_TEST_FIREFOX" --version
probe geckodriver '^geckodriver 0\.37\.1\b' "$MINIPERF_TEST_GECKODRIVER" --version
probe Chrome "\b${chrome//./\\.}\b" "$MINIPERF_TEST_CHROME" --version
probe chromedriver "\b${chrome//./\\.}\b" "$MINIPERF_TEST_CHROMEDRIVER" --version
probe WebdriverIO '\b9\.32\.0\b' "$MINIPERF_TEST_WDIO" --version
# The first start reads Chrome from a cold disk and can use up the time limit of a test, so it happens here.
probe 'the start of Chrome' '<html>' "$MINIPERF_TEST_CHROME" --headless=new --no-first-run --dump-dom about:blank
[ "$arch" != x86_64 ] ||
  probe 'the start of the installed Chrome' '<html>' "$SYSTEM_CHROME" --headless=new --no-first-run --dump-dom about:blank
