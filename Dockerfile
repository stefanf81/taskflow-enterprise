# syntax=docker/dockerfile:1.29.0@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# The BuildKit frontend that parses this file runs inside the release build, so it is
# pinned to a version and index digest like every other image (Renovate's dockerfile
# manager keeps both current).

# Spring Boot / Java 25 backend image. One Dockerfile, two final targets:
#
#   prod   (--target prod)   production image: Ubuntu package refresh on every
#                            build, download tools purged, setuid bits stripped,
#                            no HEALTHCHECK (Kubernetes probes own it).
#   local  (--target local)  docker-compose image: wget installed for the
#                            HEALTHCHECK, no apt-get upgrade so local rebuilds
#                            stay cache-friendly and fast. Last stage, so it is
#                            also the default target: an untargeted
#                            `docker build .` yields an image the compose
#                            healthcheck (wget) works with.
#
# Everything above the two targets (JAR extraction, AOT cache training, tini and
# the launch command) is shared. Each target copies the same application layers
# itself, because prod's package refresh must not wait for the AOT training
# (BENCHMARKS.md §99); ContainerConfigGuardTest keeps the two lists identical.
#
# The target architecture comes from the builder, not from this file: compose
# builds for the host (`docker compose build`), the workflows pass
# `platforms: linux/amd64` for the production image, and `docker build
# --platform` overrides either. A platform hardcoded here made Linux/amd64 hosts
# build the arm64 local image under emulation (or fail without binfmt). Only
# the extractor stage pins $BUILDPLATFORM, because JAR extraction is
# architecture-independent and should run natively.
#
# Explicit -resolute (Ubuntu 26.04 LTS, glibc) because the floating 25-jre tag
# tracks the current Ubuntu release and would drift silently. Renovate updates
# the digest while the project's Java 25 policy keeps the major. Unlike the
# Java 21 image, this base ships no curl, wget or gnupg (BENCHMARKS.md §62).
# The pinned digest (created 2026-12-02) ships Temurin 25.0.5.1+2; each digest
# refresh and its scan are recorded in docs/deployment/java25-image-security.md,
# along with the known JRE risks outside Trivy's coverage. Retain the digest pin. APT cannot update
# Temurin. Track Renovate/upstream for the patched image, then rebuild the cache.
# Production approval is operator-controlled, not a CI/publication interlock.
ARG JAVA_IMAGE=eclipse-temurin:25-jre-resolute@sha256:1e7c7628a7039379d9c207e91f9532e13cfae43482c2f5c82b6efc901a0d853f

# JAR extraction is architecture-independent: run it natively on the build host
# (Apple Silicon as well as amd64 CI). Compilation is performed by Gradle before
# the Docker build; the pre-built bootJar is supplied from the build context.
FROM --platform=$BUILDPLATFORM ${JAVA_IMAGE} AS extractor
WORKDIR /app

# build.gradle disables the plain jar; this must match exactly one bootJar.
COPY build/libs/*.jar application.jar

# The default layout creates a small application.jar with a manifest Class-Path
# pointing to lib/. Standard JVM class loading makes this layout CDS-friendly.
RUN --network=none java -Djarmode=tools -jar application.jar \
    extract --layers --destination extracted

# The AOT cache (a CDS archive, JEP 483/514/515) is architecture/JVM-specific.
# Training and runtime share the exact target JRE and identity; package
# refreshes are confined to the prod target so they do not retrain it.
# No --system for useradd: a --system account expects UID < 1000 and emits a
# warning for the explicit 10001; without it shadow still locks the password.
FROM ${JAVA_IMAGE} AS java-base
WORKDIR /app
RUN groupadd --system --gid 10001 appgroup \
    && useradd --uid 10001 --gid 10001 --no-create-home \
         --home-dir /nonexistent --shell /usr/sbin/nologin appuser

FROM java-base AS cds-training

# Match runtime paths, contents, and JAR timestamps for AOT cache classpath validation.
COPY --link --from=extractor --chown=0:0 /app/extracted/dependencies/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/spring-boot-loader/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/snapshot-dependencies/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/application/ ./

USER 10001:10001

# Train on the real application in its default profile (in-memory H2) so
# Hibernate, Spring Data, Flyway, and the web/security graph are archived; a
# trimmed context missed ~30% of prod startup classes (BENCHMARKS.md §56).
# It halts at refresh, before runners, schedulers, or binding the port, and
# network isolation keeps that startup infrastructure-free. cache.type=redis
# builds the production cache manager without connecting. env -i drops
# build-injected variables such as BuildKit's OTEL_* tracing-socket endpoint,
# which Spring Boot's OTLP exporters reject. Only the cache is published.
# -XX:AOTCacheOutput records the training run and then forks a JVM that writes
# the cache: linked classes, archived heap objects and method profiles, which
# the dynamic CDS archive of Java 21 could not hold (BENCHMARKS.md §62). G1 is
# explicit because ergonomics would pick Serial on a small builder, and the
# runtime uses G1 (JAVA_TOOL_OPTIONS).
RUN --network=none env -i PATH="$PATH" LANG="$LANG" LC_ALL="$LC_ALL" \
         java -XX:+UseG1GC -XX:AOTCacheOutput=/tmp/application.aot \
         -Dspring.context.exit=onRefresh \
         -Dspring.cache.type=redis \
         -Dotel.sdk.disabled=true \
         -jar application.jar \
    && test -s /tmp/application.aot

# APT configuration for the two `apt-get` RUNs below, bind-mounted at
# /run/apt-config and passed through APT_CONFIG for those RUNs only, so none of
# it reaches an image layer. With UBUNTU_MIRROR set (ci.yml passes the runner's
# own Azure mirror), apt reads a copy of the base image's sources whose archive
# and security URIs become `mirror+file:` lists: the mirror first, the original
# host as the fallback when the mirror fails (after apt's default 3 retries,
# ~7 s). CI's traffic to archive.ubuntu.com made this build the slowest job of
# main pushes (142-478 s instead of ~58 s) and failed it four times on
# 2026-11-30 (archive unreachable); BENCHMARKS.md §88. With UBUNTU_MIRROR empty
# (pushdockerimage.yml, compose) apt.conf stays empty and the base image's own
# sources are used, as they are for a base whose sources name other hosts
# (ports.ubuntu.com on arm64). A mirror that answers but trickles is apt-fetch's
# job, below.
FROM ${JAVA_IMAGE} AS apt-config
ARG UBUNTU_MIRROR=""
RUN --network=none set -eu; \
    mkdir -p /apt-config/sources.list.d; \
    : > /apt-config/apt.conf; \
    if [ -n "$UBUNTU_MIRROR" ]; then \
      printf '%s\tpriority:1\nhttp://archive.ubuntu.com/ubuntu/\tpriority:2\n' "$UBUNTU_MIRROR" \
        > /apt-config/archive-mirrors.txt; \
      printf '%s\tpriority:1\nhttp://security.ubuntu.com/ubuntu/\tpriority:2\n' "$UBUNTU_MIRROR" \
        > /apt-config/security-mirrors.txt; \
      sed -e 's|http://archive\.ubuntu\.com/ubuntu/*|mirror+file:/run/apt-config/archive-mirrors.txt|g' \
          -e 's|http://security\.ubuntu\.com/ubuntu/*|mirror+file:/run/apt-config/security-mirrors.txt|g' \
          /etc/apt/sources.list.d/ubuntu.sources > /apt-config/sources.list.d/ubuntu.sources; \
      if grep -q 'mirror+file:' /apt-config/sources.list.d/ubuntu.sources; then \
        printf 'Dir::Etc::SourceParts "/run/apt-config/sources.list.d/";\n' >> /apt-config/apt.conf; \
      fi; \
    fi

# apt-fetch runs an apt-get command that only downloads. apt leaves a mirror that
# fails, but not one that trickles: at 25 kB/s the Azure mirror kept a CI build
# busy until the job's 20-minute timeout (BENCHMARKS.md §101). So the mirror gets
# 30 s per download (~29 MB, 2-6 s normally); after that apt-fetch drops it for
# the rest of the RUN and downloads from the original host, without a limit.
# Only downloads go through it: `timeout` must never kill dpkg halfway. The RUNs
# mount /run/apt-config `rw` for the edit; BuildKit discards what they write.
COPY --chmod=0755 <<'EOF' /apt-config/apt-fetch
#!/bin/sh
set -eu
cd "$(dirname "$0")"
if grep -qs 'priority:1$' archive-mirrors.txt; then
  if timeout 30 apt-get "$@"; then exit 0; fi
  echo "apt-fetch: the mirror failed or took over 30 s; using the original host" >&2
  for f in archive-mirrors.txt security-mirrors.txt; do
    sed '/priority:1$/d' "$f" > "$f.tmp" && mv "$f.tmp" "$f"
  done
fi
exec apt-get "$@"
EOF

# Shared runtime: tini, the diagnostics directory and the launch command. It has
# no application layers: the trained archive is one of them, and a RUN on top of
# it would wait for the training. The targets below add the prod package refresh,
# the local wget install, the application layers, the runtime user, the archive
# validation under that final identity and (local) the HEALTHCHECK.
FROM java-base AS runtime

# tini (/usr/bin/tini on the Ubuntu-based Temurin image) is the ENTRYPOINT
# below, so it is installed here, without the application layers: a new JAR
# then reuses this cached layer instead of re-running apt (and needing network)
# on every local rebuild. No `apt-get upgrade` here; the prod target refreshes
# packages on top. tini itself is not version-pinned, so a build without this
# cached layer can resolve a newer tini from the archive.
# wget is NOT installed here: it lives exclusively in the local target below so
# the prod image never carries wget bytes in any OCI layer (not even whiteout-
# deleted).
# --error-on=any: by default a transient download failure is only a warning
# and `apt-get update` still succeeds; fail the build instead.
# /run/apt-config: retries and the optional CI mirror (see the apt-config stage).
RUN --mount=type=bind,from=apt-config,source=/apt-config,target=/run/apt-config,rw \
    export APT_CONFIG=/run/apt-config/apt.conf \
    && /run/apt-config/apt-fetch update --error-on=any \
    && /run/apt-config/apt-fetch install -y --no-install-recommends --download-only tini \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends tini \
    && rm -rf /var/lib/apt/lists/*

# Mount point for JVM diagnostics (GC log, OOM heap dump), owned by the runtime
# user: with a read-only root they need a volume, and a new named volume copies
# this directory's ownership, so the non-root JVM can write to it. tmpfs would
# charge a heap-sized dump to the memory limit and lose it when the container
# stops. A layer of its own, below the application layers, so neither apt nor
# a JAR change re-runs it.
RUN install -d -o 10001 -g 10001 -m 0750 /var/log/taskflow

# The Ubuntu base sets its own title and description labels, which every image
# built on it inherits; replace them with this image's identity.
LABEL org.opencontainers.image.title="TaskFlow Backend" \
      org.opencontainers.image.description="TaskFlow Spring Boot backend" \
      org.opencontainers.image.source="https://github.com/stefanf81/taskflow-enterprise"

EXPOSE 8080

# Sizing and GC tuning are owned by the deployment (docker-compose.yml and the
# Kubernetes manifest's JAVA_TOOL_OPTIONS). CMD carries only environment-
# invariant flags so image arguments cannot override that tuning. tini forwards
# shutdown signals and reaps children; exec-form CMD starts Java directly with
# the extracted application JAR, not the original executable JAR.
# -XX:AOTCache runs in the default AOTMode=auto: an unusable cache is skipped
# and the JVM starts without it; diagnostics can include [error][aot] lines.
# Do not combine AOTCache with -Xshare:* (including in JAVA_TOOL_OPTIONS): the
# JVM rejects that combination regardless of argument order.
ENTRYPOINT ["/usr/bin/tini", "--", "java"]
CMD [ \
    "-XX:+ExitOnOutOfMemoryError", \
    "-XX:AOTCache=application.aot", \
    "-jar", \
    "application.jar" \
]

# -----------------------------------------------------------------------------
# prod: the production image (the workflows build it with --target prod for
# linux/amd64; build it by hand with --platform linux/amd64 --target prod).
# -----------------------------------------------------------------------------
FROM runtime AS prod

# CI changes APT_BUST on every build to obtain Ubuntu package fixes. This keeps
# the JVM base pinned, but package resolution intentionally remains build-time.
# Temurin's JRE lives in /opt/java/openjdk and is not managed by dpkg. tini
# comes from the shared runtime stage; it was installed explicitly, so the
# --auto-remove below keeps it, and the upgrade refreshes it.
# The Java 21 base shipped curl, wget and gnupg (plus ~30 dependencies: krb5,
# LDAP, GnuTLS, libssh2, SQLite); the Java 25 base does not, and wget is now
# installed only in the local target below. Keep the purge before the upgrade as
# defense-in-depth (apt skips any package that is not installed) so none of them
# can ever slip in from a future base refresh, then drop setuid/setgid bits in
# case a pod is admitted with escalation. Kubernetes probes must be httpGet
# rather than exec curl/wget.
# The base also ships Canonical's Pebble service manager at /usr/bin/pebble
# (not dpkg-managed, so apt cannot patch it) and a world-writable
# /var/lib/pebble state directory. Nothing starts either one; its static Go
# binary can only be fixed by an upstream rebuild, and Go stdlib 1.26.7 tripped
# the Trivy HIGH gate (CVE-2026-97031/78667/78669, fixed upstream in
# 1.26.9/1.27.2), so remove both.
# --error-on=any: without it, a failed index download is only a warning and the
# upgrade below can succeed without checking every repository.
ARG APT_BUST=stable
RUN --mount=type=bind,from=apt-config,source=/apt-config,target=/run/apt-config,rw \
    : "${APT_BUST}" \
    && export APT_CONFIG=/run/apt-config/apt.conf \
    && /run/apt-config/apt-fetch update --error-on=any \
    && DEBIAN_FRONTEND=noninteractive apt-get purge -y --auto-remove curl wget gnupg \
    && /run/apt-config/apt-fetch -y upgrade --download-only \
    && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /usr/bin/pebble \
    && rm -rf /var/lib/pebble \
    && find / -xdev -type f -perm /6000 -exec chmod a-s {} +

# The application layers come after the package refresh, so BuildKit runs the
# refresh (16-32 s in CI) while the cds-training stage trains the cache.
# Stable dependencies first; root-owned application files are readable but not
# writable by the runtime user, including outside a read-only deployment.
COPY --link --from=extractor --chown=0:0 /app/extracted/dependencies/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/spring-boot-loader/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/snapshot-dependencies/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/application/ ./
COPY --link --from=cds-training --chown=0:0 --chmod=0444 /tmp/application.aot ./application.aot

USER 10001:10001

# Without a profile the application starts on its development defaults: in-memory H2, admin /
# admin-password, no rate limit. The checks that refuse unsafe settings live in the prod profile, so
# they would not run either. A deployment that forgets the variable now fails on its missing secrets
# instead. The training and validation runs use `env -i` and are not affected.
ENV SPRING_PROFILES_ACTIVE=prod

# Validate the cache after the package refresh, under the final identity and
# classpath, by booting the application with it exactly like the training run
# (-XX:AOTMode=on fails instead of silently falling back). A plain
# `java -version` only maps the JDK classes: an archive that crashes the real
# startup passed it (reproduced with a fat-JAR CDS archive on Ubuntu's OpenJDK
# 21.0.12: -version exit 0, application boot SIGSEGV). Fail the build on
# incompatibility; production retains the AOTMode=auto fallback. Temporary JVM
# files do not become part of the image.
RUN --network=none --mount=type=tmpfs,target=/tmp \
    env -i PATH="$PATH" LANG="$LANG" LC_ALL="$LC_ALL" \
    java -XX:+UseG1GC -XX:AOTMode=on -XX:AOTCache=application.aot -Xlog:aot=info \
         -Dspring.context.exit=onRefresh \
         -Dspring.cache.type=redis \
         -Dotel.sdk.disabled=true \
         -jar application.jar

# Kubernetes owns production probes (homelab/TF/gitops/apps/taskflow/backend.yaml
# livenessProbe/readinessProbe), so this target deliberately adds no health
# check; only the local target below has one.

# -----------------------------------------------------------------------------
# local: the docker-compose image (compose builds it with `target: local`).
# Last stage, so it is also the default target of an untargeted build.
# -----------------------------------------------------------------------------
FROM runtime AS local

# Local development: install wget here (before the application layers) for the
# HEALTHCHECK below. Installing wget in `local` rather than `runtime` keeps it
# completely out of the `prod` image's OCI layers, while placing it before the
# COPY instructions ensures a new JAR still hits this cached layer without
# re-running apt or needing network. `apt-get upgrade` is intentionally omitted
# so local rebuilds stay cache-friendly and fast.
RUN --mount=type=bind,from=apt-config,source=/apt-config,target=/run/apt-config,rw \
    export APT_CONFIG=/run/apt-config/apt.conf \
    && /run/apt-config/apt-fetch update --error-on=any \
    && /run/apt-config/apt-fetch install -y --no-install-recommends --download-only wget \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends wget \
    && rm -rf /var/lib/apt/lists/*

# The application layers are the same as in prod.
COPY --link --from=extractor --chown=0:0 /app/extracted/dependencies/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/spring-boot-loader/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/snapshot-dependencies/ ./
COPY --link --from=extractor --chown=0:0 /app/extracted/application/ ./
COPY --link --from=cds-training --chown=0:0 --chmod=0444 /tmp/application.aot ./application.aot

USER 10001:10001

# Validate the cache under the final identity and classpath by booting the
# application with it (same check as the prod target). Temporary JVM files do
# not become part of the image.
RUN --network=none --mount=type=tmpfs,target=/tmp \
    env -i PATH="$PATH" LANG="$LANG" LC_ALL="$LC_ALL" \
    java -XX:+UseG1GC -XX:AOTMode=on -XX:AOTCache=application.aot -Xlog:aot=info \
         -Dspring.context.exit=onRefresh \
         -Dspring.cache.type=redis \
         -Dotel.sdk.disabled=true \
         -jar application.jar

# Health check for standalone docker run and compose service_healthy dependency.
# Shell form on purpose: `|| exit 1` maps wget's exit codes (4, 8, ...) onto the
# 0/1 contract Docker defines for health checks. hadolint 2.15 reports DL3025
# (meant for CMD/ENTRYPOINT) on HEALTHCHECK's CMD too.
# --start-interval (Docker Engine 25+; older engines ignore it) probes every 2 s
# during the start period instead of waiting a full 30 s interval for the first
# probe; 60 s covers slow boots without the AOT cache. Same timing as docker-compose.yml.
# hadolint ignore=DL3025
HEALTHCHECK --interval=30s --timeout=5s --retries=3 --start-period=60s --start-interval=2s CMD wget -qO /dev/null http://localhost:8080/actuator/health/liveness || exit 1
