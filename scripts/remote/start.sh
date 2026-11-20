# 常驻启动（数据库 + 网页服务）。网页服务监听 0.0.0.0:3300，同一网络里能连到节点的主机都能访问；断开 SSH 后继续运行。
# 用法（本机）：cat scripts/remote/start.sh | ssh icarus3 'bash -s'
. /tmp/shanhai-$USER/env.sh
P=$W/pg/package/native
export LD_LIBRARY_PATH=$P/lib
$P/bin/pg_ctl -D $W/pg/data status >/dev/null 2>&1 || $P/bin/pg_ctl -D $W/pg/data -o "-p 55432 -h 127.0.0.1 -k $W/pg" -l $W/pg/postgres.log -w start >/dev/null
if [ -f $W/server.pid ] && kill -0 $(cat $W/server.pid) 2>/dev/null; then echo "网页服务已在运行（pid $(cat $W/server.pid)）"; exit 0; fi
cd $W/app
[ -d .next ] || $PNPM build > $W/build.log 2>&1
AI_MODE=fake setsid nohup node node_modules/next/dist/bin/next start -H 0.0.0.0 -p 3300 > $W/server.log 2>&1 < /dev/null &
echo $! > $W/server.pid
for i in $(seq 1 40); do curl -s -o /dev/null http://127.0.0.1:3300/login && break; sleep 1; done
echo "网页服务 /login $(curl -s -o /dev/null -w %{http_code} http://127.0.0.1:3300/login)；访问 http://$(hostname).acsalab.com:3300"
