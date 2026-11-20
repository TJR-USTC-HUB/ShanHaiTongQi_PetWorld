set -u
. /tmp/shanhai-$USER/env.sh
export AI_MODE=fake
s=$(date +%s); $PNPM build > $W/build.log 2>&1; echo "[build] exit=$? $(( $(date +%s)-s ))s"
# 服务只监听节点本机回环地址 3300，不对外开放
nohup node node_modules/next/dist/bin/next start -H 127.0.0.1 -p 3300 > $W/server.log 2>&1 &
echo $! > $W/server.pid
for i in $(seq 1 60); do curl -s -o /dev/null http://127.0.0.1:3300/login && break; sleep 1; done
B=http://127.0.0.1:3300
code(){ curl -s -o /dev/null -w "%{http_code}" "$@"; }
echo "[smoke] /login $(code $B/login)  /admin/login $(code $B/admin/login)  /demo/start $(code $B/demo/start)  /pet-world.html $(code $B/pet-world.html)"
# 测试用审核员账号：随机生成，只用于这次测试，不输出
U=kbtest-$(openssl rand -hex 3); PW=$(openssl rand -hex 16)
ADMIN_BOOTSTRAP_USERNAME=$U ADMIN_BOOTSTRAP_PASSWORD=$PW ADMIN_BOOTSTRAP_DISPLAY_NAME="测试兽医" $PNPM exec tsx scripts/bootstrap-admin.ts > $W/bootstrap.log 2>&1; echo "[bootstrap] exit=$?"
J=$W/cookies.txt; rm -f $J
echo "[admin login] $(code -c $J -H 'content-type: application/json' -H "Idempotency-Key: $(openssl rand -hex 8)" -d "{\"username\":\"$U\",\"password\":\"$PW\"}" $B/api/admin/auth/login)"
echo "[admin page /admin/knowledge] $(code -b $J $B/admin/knowledge)"
cards=$(curl -s -b $J "$B/api/admin/knowledge/cards?library=C")
echo "[GET cards?library=C] $(echo "$cards" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const c=j.data.cards;console.log(`${c.length} 张；待审核 ${c.filter(x=>x.card.status==="draft").length} 张；示例 ${c[0].card.id} ${c[0].card.level}`)})')"
rev=$(curl -s -b $J -H 'content-type: application/json' -H "Idempotency-Key: $(openssl rand -hex 8)" -d '{"decision":"REVISE","card":{"sources":[{"tier":"VET","title":"测试：执业兽医审核意见","accessed":"2026-11-20"}]},"note":"节点联调测试"}' $B/api/admin/knowledge/cards/C-cat-urinary-block)
echo "[POST review C-cat-urinary-block] $(echo "$rev" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.data?`status=${j.data.card.status} v${j.data.card.version} reviewer=${j.data.card.reviewer}`:JSON.stringify(j.error))})')"
bad=$(curl -s -b $J -H 'content-type: application/json' -H "Idempotency-Key: $(openssl rand -hex 8)" -d '{"decision":"REVISE","card":{"reason":"可能是膀胱炎，建议吃药"}}' $B/api/admin/knowledge/cards/C-cat-urinary)
echo "[POST 含诊断的改写] $(echo "$bad" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);console.log(j.error?`被拒绝：${j.error.message.slice(0,40)}`:"未被拒绝")})')"
echo "[GET signals] $(code -b $J $B/api/admin/knowledge/signals)  [GET answers] $(code -b $J $B/api/admin/knowledge/answers)  [未登录 GET cards] $(code $B/api/admin/knowledge/cards)"
grep -ciE "error|unhandled" $W/server.log | sed 's/^/[server.log 错误行数] /'
