FROM php:8.2-fpm

RUN apt-get update && apt-get install -y \
    libzip-dev libicu-dev libpng-dev libjpeg-dev libfreetype6-dev \
    libxml2-dev libcurl4-openssl-dev libonig-dev unzip git cron \
    && docker-php-ext-configure gd --with-freetype --with-jpeg \
    && docker-php-ext-install \
        pdo pdo_mysql mbstring intl zip gd xml curl opcache bcmath \
    && pecl install redis && docker-php-ext-enable redis \
    && apt-get clean && rm -rf /var/lib/apt/lists/*

COPY --from=composer:2 /usr/bin/composer /usr/bin/composer

WORKDIR /var/www/server

COPY composer.json composer.lock ./
RUN composer install --no-dev --optimize-autoloader --no-interaction --no-scripts --ignore-platform-reqs

COPY . .

RUN composer run-script post-install-cmd --no-interaction || true

# Remove duplicate #[ReturnTypeWillChange] attributes in lcobucci/jwt (PHP 8.2 compat)
RUN sed -i '/^[[:space:]]*#\[\\ReturnTypeWillChange\]/{N;/\n[[:space:]]*#\[\\ReturnTypeWillChange\]/s/\n[[:space:]]*#\[\\ReturnTypeWillChange\]//}' \
    vendor/lcobucci/jwt/src/Claim/Basic.php 2>/dev/null || true

RUN mkdir -p runtime/logs web/assets \
    && chown -R www-data:www-data runtime web/assets \
    && chmod -R 0775 runtime web/assets

RUN echo '* * * * * cd /var/www/server && /usr/local/bin/php yii schedule/run --scheduleFile=@console/config/schedule.php >> /var/log/cron.log 2>&1' > /etc/cron.d/bidbison-cron \
    && chmod 0644 /etc/cron.d/bidbison-cron \
    && crontab /etc/cron.d/bidbison-cron \
    && touch /var/log/cron.log

COPY docker-entrypoint.sh /usr/local/bin/
RUN chmod +x /usr/local/bin/docker-entrypoint.sh

EXPOSE 9000

ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["php-fpm"]
