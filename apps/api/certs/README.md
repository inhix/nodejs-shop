Public certificates the API trusts for its database connection only (`sslrootcert` in
`DATABASE_URL`). They are not secret.

`aws-rds-eu-central-1.crt`: the authorities behind Amazon RDS in `eu-central-1`, from
https://truststore.pki.rds.amazonaws.com/eu-central-1/eu-central-1-bundle.pem (2026-12-26).
Download it again when AWS announces a new authority. A Postgres elsewhere does not need it.
