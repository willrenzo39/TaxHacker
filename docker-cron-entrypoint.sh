#!/bin/sh
set -e

# Refuse to start without a real auth secret (it also encrypts stored IMAP passwords).
case "${BETTER_AUTH_SECRET:-}" in
  ""|insecure-self-hosted-secret|please-set-your-key-here|random-secret-key)
    echo "BETTER_AUTH_SECRET is missing or a placeholder. Set a long random value in .env (openssl rand -base64 48)." >&2
    exit 1 ;;
esac
if [ "${#BETTER_AUTH_SECRET}" -lt 32 ]; then
  echo "BETTER_AUTH_SECRET must be at least 32 characters." >&2
  exit 1
fi

printenv | grep -E '^(DATABASE_URL|DIRECT_URL|BETTER_AUTH_SECRET|UPLOAD_PATH|NODE_ENV|SELF_HOSTED_MODE|BASE_URL|PATH)=' > /etc/cron.env
chmod 0600 /etc/cron.env

cp /mnt/crontab /tmp/crontab
chmod 0644 /tmp/crontab
crontab /tmp/crontab

touch /var/log/cron.log
cron
exec tail -F /var/log/cron.log
