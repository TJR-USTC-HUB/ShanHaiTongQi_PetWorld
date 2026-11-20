set -eu
. /tmp/shanhai-$USER/env.sh
PGPW=$(cat $W/pgpw)
# 测试用 .env：不含任何模型密钥（AI_MODE=fake），随机生成的会话和手机号加密密钥只在节点上
if [ ! -f .env ]; then
  (umask 077; cat > .env <<EOF
APP_URL=http://127.0.0.1:3300
DATABASE_URL=postgresql://petworld:$PGPW@127.0.0.1:55432/petworld
DATABASE_URL_TEST=postgresql://petworld:$PGPW@127.0.0.1:55432/petworld_test
SESSION_SECRET=$(openssl rand -hex 32)
CRON_SECRET=$(openssl rand -hex 16)
SMS_PROVIDER=fake
DEV_OTP_CODE=246810
AI_MODE=fake
VISION_VERIFY=off
ASSISTANT_DAILY_LIMIT=30
BILLING_ENFORCED=false
FEATURE_PORTRAIT=false
POST_REVIEW_MODE=keyword
DEMO_MODE=true
STORAGE_PROVIDER=local
STORAGE_LOCAL_DIR=./uploads
PHONE_ENC_KEY=$(openssl rand -base64 32)
PHONE_HMAC_KEY=$(openssl rand -base64 32)
EOF
)
fi
echo ".env: $(grep -c = .env) 项（未打印内容）"
