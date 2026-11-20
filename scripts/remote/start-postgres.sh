set -eu
# 在节点上用户态运行 PostgreSQL 16（不需要 root、docker 或 podman 子 UID）：二进制来自 npm 镜像的 embedded-postgres 包。
# 只监听本机回环地址 55432；数据在 $W/pg/data。
. /tmp/shanhai-$USER/env.sh
mkdir -p $W/pg && cd $W/pg
if [ ! -x $W/pg/package/native/bin/postgres ]; then
  npm pack @embedded-postgres/linux-x64@16.16.0-beta.19 >/dev/null 2>&1
  tar -xzf embedded-postgres-linux-x64-*.tgz
fi
# npm pack 不保留符号链接：按包里的清单补上（libpq.so.5 等）
(cd $W/pg/package && node -e 'const fs=require("fs"),path=require("path");for(const l of require("./native/pg-symlinks.json")){if(!fs.existsSync(l.target))fs.symlinkSync(path.basename(l.source),l.target)}')
P=$W/pg/package/native
export LD_LIBRARY_PATH=$P/lib:${LD_LIBRARY_PATH:-}
if [ ! -f $W/pgpw ]; then (umask 077; openssl rand -hex 16 > $W/pgpw); fi
if [ ! -d $W/pg/data ]; then
  $P/bin/initdb -D $W/pg/data -U petworld --pwfile=$W/pgpw -A scram-sha-256 -E UTF8 --locale=C >/dev/null
  # 包里没有 psql：在单用户模式下建库
  for db in petworld petworld_test; do echo "CREATE DATABASE $db;" | $P/bin/postgres --single -D $W/pg/data postgres >/dev/null; done
fi
$P/bin/pg_ctl -D $W/pg/data -o "-p 55432 -h 127.0.0.1 -k $W/pg" -l $W/pg/postgres.log -w start >/dev/null
echo "postgres 已启动（127.0.0.1:55432）"
