# Image de production : PHP 8.3 + Apache, racine web = public/
FROM php:8.3-apache

RUN apt-get update \
 && apt-get install -y --no-install-recommends libpq-dev \
 && docker-php-ext-install pdo_pgsql \
 && rm -rf /var/lib/apt/lists/*

ENV APACHE_DOCUMENT_ROOT=/var/www/html/public
RUN sed -ri -e 's!/var/www/html!${APACHE_DOCUMENT_ROOT}!g' /etc/apache2/sites-available/*.conf \
 && echo 'ServerTokens Prod' > /etc/apache2/conf-enabled/zz-onvote.conf \
 && echo 'ServerSignature Off' >> /etc/apache2/conf-enabled/zz-onvote.conf \
 && mv "$PHP_INI_DIR/php.ini-production" "$PHP_INI_DIR/php.ini" \
 && echo 'expose_php = Off' > "$PHP_INI_DIR/conf.d/onvote.ini"

WORKDIR /var/www/html
COPY --chown=www-data:www-data . .

# Applique les migrations au démarrage, puis lance Apache.
CMD ["sh", "-c", "php bin/migrate.php && exec apache2-foreground"]
