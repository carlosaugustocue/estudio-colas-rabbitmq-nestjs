# RabbitMQ que se configura solo al arrancar: vhost, exchanges y un usuario por
# servicio (init.sh, idempotente). Así no hace falta un contenedor aparte de un
# solo uso, que Railway no maneja bien.
FROM rabbitmq:4.1-management-alpine
RUN apk add --no-cache curl
COPY init.sh entrypoint.sh /opt/bookstore/
RUN chmod +x /opt/bookstore/entrypoint.sh
ENTRYPOINT ["/opt/bookstore/entrypoint.sh"]
CMD ["rabbitmq-server"]
