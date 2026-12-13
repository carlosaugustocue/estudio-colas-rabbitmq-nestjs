# Postgres con el script que crea una base y un rol por servicio. El script
# corre solo la primera vez (volumen vacío). Se usa en local y en Railway, donde
# no se pueden montar archivos en el contenedor.
FROM postgres:17-alpine
COPY init-databases.sh /docker-entrypoint-initdb.d/10-init-databases.sh
