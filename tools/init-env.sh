#!/bin/sh
set -eu
umask 077
set -C
secret=$(openssl rand -hex 48)
password=$(openssl rand -hex 32)
plan=$(openssl rand -hex 32)
sed -e "s/^WERFT_SECRET=$/WERFT_SECRET=$secret/" -e "s/^DB_PASSWORD=$/DB_PASSWORD=$password/" -e "s/^WERFT_PLAN_KEY=$/WERFT_PLAN_KEY=$plan/" .env.example >.env
