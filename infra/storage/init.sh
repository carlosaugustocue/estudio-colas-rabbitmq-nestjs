#!/bin/sh
# Crea el bucket de portadas (si no existe) y hace caducar en 1 día las
# subidas que nadie confirmó. Se puede repetir sin efectos.
set -eu
: "${COVERS_S3_BUCKET:?}"
MASTER="${SEAWEED_MASTER:-storage:9333}"
for _ in $(seq 1 60); do
  echo "cluster.check" | weed shell -master="$MASTER" >/dev/null 2>&1 && break
  sleep 1
done
if echo "s3.bucket.list" | weed shell -master="$MASTER" 2>/dev/null | grep -qw "$COVERS_S3_BUCKET"; then
  echo "bucket $COVERS_S3_BUCKET ya existe"
else
  echo "s3.bucket.create -name $COVERS_S3_BUCKET" | weed shell -master="$MASTER"
fi
echo "fs.configure -locationPrefix=/buckets/$COVERS_S3_BUCKET/uploads/ -ttl=1d -apply" \
  | weed shell -master="$MASTER" >/dev/null
echo "subidas sin confirmar: caducan en 1 día"
