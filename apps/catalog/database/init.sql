-- The official image runs this once, on a new volume.
\getenv catalog_password CATALOG_PASSWORD
CREATE ROLE catalog LOGIN PASSWORD :'catalog_password';
CREATE DATABASE library_dev;
CREATE DATABASE library_test;
\connect library_dev
CREATE SCHEMA catalog AUTHORIZATION catalog;
\connect library_test
CREATE SCHEMA catalog AUTHORIZATION catalog;
