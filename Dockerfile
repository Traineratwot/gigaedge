# syntax=docker/dockerfile:1.7

ARG UBUNTU_IMAGE=ubuntu:24.04
ARG BUN_IMAGE=oven/bun:1.5.0

FROM ${UBUNTU_IMAGE} AS sdk-build
ARG TARGETARCH
ARG SDK_COMMIT=2b6ffad3c4f07be7a1447f267c1e12009698c6eb
ARG BUILD_JOBS=4
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential cmake git python3 perl ninja-build pkg-config ca-certificates curl \
    gcc-aarch64-linux-gnu g++-aarch64-linux-gnu binutils-aarch64-linux-gnu \
    && rm -rf /var/lib/apt/lists/*
RUN git clone https://github.com/salute-developers/giga-edge-sdk.git /src \
    && git -C /src checkout "${SDK_COMMIT}" \
    && sed -i '0,/#include <array>/s//#include <algorithm>\n#include <array>/' \
       /src/giga_edge/modules/tts/src/interpreter/backends/vits/text/latin.cpp
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) os=linux_x86_64 ;; \
      arm64) os=linux_aarch64 ;; \
      *) echo "Unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    /src/tools/scripts/build_giga_edge.sh --target-os "${os}" --preset offline_assistant --skip-tests --jobs "${BUILD_JOBS}"; \
    if [ "${os}" = linux_aarch64 ]; then \
      cmake -S /src/example/offline_assistant -B /src/build/offline_assistant \
        -DCMAKE_BUILD_TYPE=Release -DGIGA_EDGE_DEPS_BUILD="/src/build_${os}" \
        -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
        -DCMAKE_TOOLCHAIN_FILE=/src/tools/cmake/linux_aarch64.toolchain.cmake \
        -DCMAKE_FIND_ROOT_PATH="/src/build_${os}/install"; \
    else \
      cmake -S /src/example/offline_assistant -B /src/build/offline_assistant \
        -DCMAKE_BUILD_TYPE=Release -DGIGA_EDGE_DEPS_BUILD="/src/build_${os}" \
        -DCMAKE_POLICY_VERSION_MINIMUM=3.5; \
    fi; \
    cmake --build /src/build/offline_assistant -j"${BUILD_JOBS}" --target offline_assistant_demo; \
    mkdir -p /out; \
    cp /src/build/offline_assistant/offline_assistant_demo /out/offline_assistant_demo

FROM sdk-build AS media-build
ARG TARGETARCH
ARG BUILD_JOBS=4
COPY src/native /src/example/media_adapter
RUN set -eux; \
    case "${TARGETARCH}" in \
      amd64) os=linux_x86_64 ;; \
      arm64) os=linux_aarch64 ;; \
      *) echo "Unsupported TARGETARCH=${TARGETARCH}" >&2; exit 1 ;; \
    esac; \
    if [ "${os}" = linux_aarch64 ]; then \
      cmake -S /src/example/media_adapter -B /src/build/media_adapter \
        -DCMAKE_BUILD_TYPE=Release -DGIGA_EDGE_DEPS_BUILD="/src/build_${os}" \
        -DCMAKE_POLICY_VERSION_MINIMUM=3.5 \
        -DCMAKE_TOOLCHAIN_FILE=/src/tools/cmake/linux_aarch64.toolchain.cmake \
        -DCMAKE_FIND_ROOT_PATH="/src/build_${os}/install"; \
    else \
      cmake -S /src/example/media_adapter -B /src/build/media_adapter \
        -DCMAKE_BUILD_TYPE=Release -DGIGA_EDGE_DEPS_BUILD="/src/build_${os}" \
        -DCMAKE_POLICY_VERSION_MINIMUM=3.5; \
    fi; \
    cmake --build /src/build/media_adapter -j"${BUILD_JOBS}" --target gigaedge_media_adapter gigaedge_tts; \
    cp /src/build/media_adapter/gigaedge_media_adapter /src/build/media_adapter/gigaedge_tts /out/

FROM media-build AS sdk-package
ARG TARGETARCH
RUN case "${TARGETARCH}" in \
      amd64) strip --strip-unneeded /out/offline_assistant_demo /out/gigaedge_media_adapter /out/gigaedge_tts ;; \
      arm64) aarch64-linux-gnu-strip --strip-unneeded /out/offline_assistant_demo /out/gigaedge_media_adapter /out/gigaedge_tts ;; \
      *) exit 1 ;; \
    esac

FROM python:3.12-slim AS models
ARG MODELS_REVISION=d73a095e41605a0c943b3058d37b63e62c77fb5f
ARG LLM_REVISION=90f4c04fa7611ecec7f8c9294d2055cf5070befc
RUN pip install --no-cache-dir "huggingface_hub[cli]==0.36.2"
RUN hf download ai-sage/GigaEdge-Models --revision "${MODELS_REVISION}" \
      --include "*/*" "LICENSE.txt" --local-dir /model \
    && hf download ai-sage/GigaEdge-LLM --revision "${LLM_REVISION}" \
      --include "function_calling/*" "LICENSE.txt" --local-dir /model \
    && test -f /model/spotter/model/hotword.tflite \
    && test -f /model/asr/model/model.onnx \
    && test -f /model/eou/model/eou.onnx \
    && test -f /model/function_calling/model/function_calling.gguf \
    && test -f /model/tts/model/models/decoder.onnx
RUN rm -rf /model/.cache

FROM ${BUN_IMAGE} AS bun-toolchain

FROM ${UBUNTU_IMAGE} AS web-build
COPY --from=bun-toolchain /usr/local/bin/bun /usr/local/bin/bun
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json bun.lock tsconfig.json vite.config.ts index.html ./
RUN bun install --frozen-lockfile
COPY src ./src
COPY public ./public
RUN bun run build

FROM ${UBUNTU_IMAGE} AS runtime
ARG SDK_COMMIT=2b6ffad3c4f07be7a1447f267c1e12009698c6eb
ARG MODELS_REVISION=d73a095e41605a0c943b3058d37b63e62c77fb5f
ARG LLM_REVISION=90f4c04fa7611ecec7f8c9294d2055cf5070befc
LABEL org.opencontainers.image.title="GigaEdge Web" \
      org.opencontainers.image.description="Local GigaEdge voice assistant for Home Assistant" \
      org.opencontainers.image.source="https://github.com/salute-developers/giga-edge-sdk" \
      org.opencontainers.image.revision="${SDK_COMMIT}" \
      ru.gigaedge.models.revision="${MODELS_REVISION}" \
      ru.gigaedge.llm.revision="${LLM_REVISION}"
ENV DEBIAN_FRONTEND=noninteractive \
    GIGAEDGE_DATA_DIR=/data \
    GIGAEDGE_PORT=8080 \
    LC_ALL=C.UTF-8
RUN apt-get update && apt-get install -y --no-install-recommends \
    alsa-utils libasound2t64 pipewire-alsa libstdc++6 libgcc-s1 ca-certificates ffmpeg tini \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /data /opt/gigaedge/licenses
COPY --from=sdk-package /out/offline_assistant_demo /opt/gigaedge/offline_assistant_demo
COPY --from=sdk-package /out/gigaedge_media_adapter /opt/gigaedge/gigaedge_media_adapter
COPY --from=sdk-package /out/gigaedge_tts /opt/gigaedge/gigaedge_tts
COPY --from=sdk-build /src/LICENSE /src/NOTICE /opt/gigaedge/licenses/
COPY --from=sdk-build /src/example/offline_assistant/model/meta.json /opt/gigaedge/model/meta.json
COPY --from=models /model /opt/gigaedge/model
COPY --from=web-build /app/dist/gigaedge-web /opt/gigaedge/gigaedge-web
COPY --from=web-build /app/dist/public /opt/gigaedge/public
RUN chmod 0755 /opt/gigaedge/gigaedge-web /opt/gigaedge/offline_assistant_demo /opt/gigaedge/gigaedge_media_adapter /opt/gigaedge/gigaedge_tts \
    && ldd /opt/gigaedge/offline_assistant_demo /opt/gigaedge/gigaedge_media_adapter /opt/gigaedge/gigaedge_tts \
    && test -z "$(ldd /opt/gigaedge/offline_assistant_demo /opt/gigaedge/gigaedge_media_adapter /opt/gigaedge/gigaedge_tts | awk '/not found/')"
VOLUME ["/data"]
EXPOSE 8080
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["/opt/gigaedge/gigaedge-web", "--healthcheck"]
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/opt/gigaedge/gigaedge-web"]
