FROM postgres:16-bookworm@sha256:d81f7b51697014367236d07ec58b54153fc28f828b72bf247fe5c7487520bcb0

# apt.postgresql.org drops old package builds, so fetch the pinned pgvector from the
# permanent archive. Newer 0.8.7 rebuilds require a PostgreSQL later than 16.16.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && arch="$(dpkg --print-architecture)" \
 && case "$arch" in \
      amd64) pgvector_sha256=c1f350f3ed881535b242725510fb8f4d7a6031e3cb8f4c1d8019b2e67930be75 ;; \
      arm64) pgvector_sha256=a50ea0d64ba3ab05f98910aa75f0dd238a466cfe5dbb1e1899896dd2a514e810 ;; \
      *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
    esac \
 && curl -fL --retry 2 "https://apt-archive.postgresql.org/pub/repos/apt/pool/main/p/pgvector/postgresql-16-pgvector_0.8.7-1.pgdg12+1_${arch}.deb" -o /tmp/pgvector.deb \
 && echo "$pgvector_sha256  /tmp/pgvector.deb" | sha256sum -c - \
 && curl -fL --retry 2 "https://github.com/paradedb/paradedb/releases/download/v0.26.3/postgresql-16-pg-search_0.26.3-1PARADEDB-bookworm_${arch}.deb" -o /tmp/pg_search.deb \
 && sha256sum /tmp/pg_search.deb \
 && apt-get install -y --no-install-recommends /tmp/pgvector.deb /tmp/pg_search.deb \
 && rm /tmp/pgvector.deb /tmp/pg_search.deb \
 && rm -rf /var/lib/apt/lists/*
