#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/cache/cached.sh"

cache="${XDG_CACHE_HOME:-$HOME/.cache}/miniperf-jvm-load"
mkdir -p "$cache"
cd "$RUNNER_TEMP"

acquire() {
  local name=$1 path=$2 sha=$3 base
  local archive="$cache/$name" partial="$cache/$name.part"
  if [[ ! -f $archive ]]; then
    for base in https://repo.maven.apache.org/maven2 https://maven-central.storage-download.googleapis.com/maven2; do
      if curl --fail --location --proto '=https,http' --proto-redir '=https' --retry 5 --retry-all-errors --connect-timeout 15 --max-time 180 \
          "$(cached "$base/$path")" --output "$partial"; then
        printf '%s  %s\n' "$sha" "$partial" | sha256sum --check
        mv "$partial" "$archive"
        break
      fi
      rm -f "$partial"
    done
  fi
  # The same pin verifies a cache hit and a fresh download. A mismatching mirror fails the job.
  printf '%s  %s\n' "$sha" "$archive" | sha256sum --check
  unzip -qo "$archive"
}

acquire gatling.zip io/gatling/highcharts/gatling-charts-highcharts-bundle/3.13.5/gatling-charts-highcharts-bundle-3.13.5.zip \
  fdd75671381cac8919f94fca835f2fb08607e88ee2d72fee91a4108c1f10cb19
acquire gatling-3.9.5.zip io/gatling/highcharts/gatling-charts-highcharts-bundle/3.9.5/gatling-charts-highcharts-bundle-3.9.5-bundle.zip \
  a2be52b221ab31b60a8d46a8ed42451f9f43af90ad37af8adebcd7eac880cc53
echo "MINIPERF_GATLING_395=$RUNNER_TEMP/gatling-charts-highcharts-bundle-3.9.5" >> "$GITHUB_ENV"
acquire grinder.zip net/sf/grinder/grinder/3.11/grinder-3.11-binary.zip \
  fa71e8e47d6ab7f3401b91f0087c20d6964e08712e303faeb1f12ea6e5d25ccd

# The verified Gatling bundle supplies Maven itself and the repository used by the adapter's offline goal.
project="$RUNNER_TEMP/gatling-charts-highcharts-bundle-3.13.5"
repo="$project/.m2/repository"
test -s "$project/.mvn/wrapper/dists/apache-maven-3.9.9-bin/33b4b2b4/apache-maven-3.9.9-bin.zip"
test -s "$repo/io/gatling/gatling-maven-plugin/4.16.1/gatling-maven-plugin-4.16.1.jar"
java -version
printf 'MINIPERF_GATLING_PROJECT=%s\nMINIPERF_GATLING_MAVEN_REPOSITORY=%s\nMINIPERF_GATLING_JAVA_HOME=%s\nMINIPERF_GRINDER_HOME=%s/grinder-3.11\n' \
  "$project" "$repo" "$JAVA_HOME" "$RUNNER_TEMP" >> "$GITHUB_ENV"

# Compile the fixture once online. All workload tests then run against the prepared repository offline.
scala_project="$RUNNER_TEMP/scala-fixture-cache"
scala_repo="$RUNNER_TEMP/scala-repository"
cp -R "$GITHUB_WORKSPACE/test/fixtures/gatling-scala-seed" "$scala_project"
cp -R "$repo" "$scala_repo"
unzip -qo "$project/.mvn/wrapper/dists/apache-maven-3.9.9-bin/33b4b2b4/apache-maven-3.9.9-bin.zip" -d "$RUNNER_TEMP/scala-maven"
mvn="$RUNNER_TEMP/scala-maven/apache-maven-3.9.9/bin/mvn"
seed=(--batch-mode --strict-checksums --no-transfer-progress "-Dmaven.repo.local=$scala_repo" --file "$scala_project/pom.xml")
if ! "$mvn" "${seed[@]}" test-compile; then
  # The mirror uses the same repository ID so the adapter can resolve the verified artifacts offline.
  "$mvn" "${seed[@]}" --settings "$GITHUB_WORKSPACE/scripts/ci/maven-central-mirror.xml" --update-snapshots test-compile
fi
printf 'MINIPERF_GATLING_SCALA_MAVEN_REPOSITORY=%s\n' "$scala_repo" >> "$GITHUB_ENV"
