#!/bin/sh
set -e
cd /app

echo "Running Prisma migrations..."
npx prisma migrate deploy

exec "$@"
