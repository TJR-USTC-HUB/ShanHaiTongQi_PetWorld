# 在 icarus3 上使用的公共环境（source 本文件）。所有缓存、依赖、容器存储都放在本地盘 /tmp/shanhai-$USER，测完整体删除。
W=/tmp/shanhai-$USER
unset http_proxy https_proxy HTTP_PROXY HTTPS_PROXY all_proxy ALL_PROXY
export npm_config_registry=https://registry.npmmirror.com
export npm_config_cache=$W/.npm
export npm_config_store_dir=$W/.pnpm-store
export PRISMA_ENGINES_MIRROR=https://registry.npmmirror.com/-/binary/prisma
export PLAYWRIGHT_DOWNLOAD_HOST=https://registry.npmmirror.com/-/binary/playwright
export PLAYWRIGHT_BROWSERS_PATH=$W/.cache/ms-playwright
export XDG_CACHE_HOME=$W/.cache
export COREPACK_HOME=$W/.corepack
export NEXT_TELEMETRY_DISABLED=1
export CI=1
PODMAN="podman --root $W/podman/root --runroot $W/podman/run"
PNPM="npx -y pnpm@11.25.0"
cd $W/app
