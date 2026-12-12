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

# Extract server part from DATABASE_URL (remove database name)
SERVER_URL=$(printf '%s' "${DIRECT_URL:-$DATABASE_URL}" | sed 's/\/[^/]*$//')

# Wait for database to be ready using psql and SERVER_URL
echo "Waiting for the direct PostgreSQL connection..."
until psql "$SERVER_URL" -c '\q' >/dev/null 2>&1; do
  echo "PostgreSQL server is unavailable - sleeping"
  sleep 1
done
echo "PostgreSQL server is ready!"

# Run database migrations
echo "Running database migrations..."
DATABASE_URL="${DIRECT_URL:-$DATABASE_URL}" npx prisma migrate deploy

echo "Starting: $*"
exec "$@"
