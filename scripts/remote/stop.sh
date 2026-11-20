# 停掉节点上的服务和数据库（保留项目文件与数据），不再占用计算资源
. /tmp/shanhai-$USER/env.sh
[ -f $W/server.pid ] && kill $(cat $W/server.pid) 2>/dev/null
P=$W/pg/package/native
LD_LIBRARY_PATH=$P/lib $P/bin/pg_ctl -D $W/pg/data -m fast -w stop 2>/dev/null
echo "剩余进程：$(pgrep -u $USER -af "shanhai|next start|next dev|postgres -D $W" | grep -v pgrep | wc -l)"
