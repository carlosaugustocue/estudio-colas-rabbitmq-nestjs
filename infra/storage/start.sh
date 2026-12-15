#!/bin/sh
# Arranca SeaweedFS (almacenamiento compatible con S3) para las portadas.
# La configuración de acceso se genera aquí desde las variables de entorno,
# para no guardar credenciales en el repositorio:
#   - catalog: único usuario, y solo sobre su bucket.
#   - anónimo: solo lectura de covers/ (las portadas ya procesadas). Las
#     subidas pendientes (uploads/) son privadas: aún traen sus metadatos.
set -eu
: "${COVERS_S3_BUCKET:?}" "${COVERS_S3_ACCESS_KEY_ID:?}" "${COVERS_S3_SECRET_ACCESS_KEY:?}"
umask 077
cat > /tmp/s3.json <<JSON
{"identities":[
  {"name":"catalog",
   "credentials":[{"accessKey":"${COVERS_S3_ACCESS_KEY_ID}","secretKey":"${COVERS_S3_SECRET_ACCESS_KEY}"}],
   "actions":["Read:${COVERS_S3_BUCKET}","Write:${COVERS_S3_BUCKET}","List:${COVERS_S3_BUCKET}","Tagging:${COVERS_S3_BUCKET}"]},
  {"name":"anonymous","actions":["Read:${COVERS_S3_BUCKET}/covers/*"]}
]}
JSON
exec weed server -dir=/data -s3 -s3.port=8333 -s3.config=/tmp/s3.json
