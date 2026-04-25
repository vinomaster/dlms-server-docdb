# dlms-server-docdb

**Document Lifecycle Management Service — AWS DocumentDB Edition**

A feature-compatible alternative to [`dlms-server`](https://github.com/discoverfinancial/dlms-server) and [`dlms-server-pg`](https://github.com/vinomaster/dlms-server-pg) that replaces MongoDB with **Amazon DocumentDB** as the system of record and adds **Amazon OpenSearch Service** as a dedicated full-text search layer.

> See [ACKNOWLEDGMENTS.md](./ACKNOWLEDGMENTS.md) for the AI-assisted development history of this repo.

---

## Architecture

```
Client
  │ HTTPS
  ▼
ALB → ECS Fargate (DLMS Server)
         │                    │
         ▼                    ▼
  Amazon DocumentDB    Amazon OpenSearch
  5.0  (SoR)          Service (Search)
         │                    ▲
         └──── zero-ETL CDC ──┘
                    │
              Amazon S3
         (Attachments + Backups)
```

| Layer | Service | Role |
|---|---|---|
| System of Record | Amazon DocumentDB 5.0 | All CRUD, source of truth |
| Search | Amazon OpenSearch Service 2.x | Full-text, fuzzy, cross-collection |
| Binary storage | Amazon S3 | File attachments + logical backups |
| Compute | Amazon ECS Fargate | Stateless app containers |

---

## Workspace Structure

```
dlms-server-docdb/
├── base/               # Shared TypeScript interfaces (unchanged from dlms-base)
│   └── src/
│       ├── interfaces.ts
│       └── util.ts
├── server/             # Express server + DocumentDB adapter + OpenSearch adapter
│   └── src/
│       ├── db/
│       │   ├── docdbAdapter.ts   ← DocumentDB (MongoDB-wire) — replaces pgAdapter
│       │   ├── osAdapter.ts      ← OpenSearch (identical to PG edition)
│       │   └── s3Store.ts        ← S3 attachments (identical to PG edition)
│       ├── docMgr.ts             ← Business logic (3 lines differ from PG edition)
│       ├── server.ts             ← Express app wiring
│       └── controllers/          ← REST controllers (identical to PG edition)
├── backup/             # Backup/restore/reindex CLI
│   └── src/
│       ├── index.ts    ← backup(), restore(), reindex(), listBackups()
│       ├── cli.ts      ← commander CLI
│       └── main.ts     ← HTTP-based export/import client
├── infra/
│   └── terraform/
│       ├── main.tf                  ← VPC, DocumentDB, OpenSearch, S3, ECS, ALB
│       └── osis-pipeline.yaml.tpl   ← Zero-ETL ingestion pipeline template
├── decisions/
│   ├── ADR-001-DocDB-Architecture/README.md
│   └── ADR-002-DocDB-OpenSearch/README.md
├── scripts/
│   └── localstack-init.sh
├── docker-compose.yml  ← Local dev: MongoDB + OpenSearch + LocalStack
└── .env.example
```

---

## Quick Start (Local Development)

### Prerequisites
- Node.js 20+
- Docker + Docker Compose

### 1. Start local services
```bash
docker compose up -d
# Wait for all services to be healthy (~30s)
docker compose ps
```

### 2. Configure environment
```bash
cp .env.example .env
# Defaults work for local docker compose — no edits needed
```

### 3. Build and run
```bash
npm install
cd server && npm run build && cd ..
cd server && npm run server
```

The server starts on `http://localhost:3000`. Swagger UI at `/api/swagger`.

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `DOCDB_URI` | `mongodb://localhost:27017/dlms` | DocumentDB connection URI |
| `DOCDB_DATABASE` | `dlms` | Database name |
| `DOCDB_TLS_ENABLED` | `false` (local) / `true` (AWS) | Enable TLS for DocumentDB |
| `DOCDB_TLS_CA_FILE` | bundled cert | Path to global-bundle.pem |
| `OPENSEARCH_ENDPOINT` | `http://localhost:9200` | OpenSearch URL |
| `OPENSEARCH_USE_AWS_AUTH` | `false` | Use IAM SigV4 signing (production) |
| `OPENSEARCH_REPLICAS` | `0` (local) / `1` (prod) | Index replica count |
| `ATTACHMENTS_BUCKET` | `dlms-attachments` | S3 bucket for file attachments |
| `BACKUP_BUCKET` | `dlms-backups` | S3 bucket for logical backups |
| `S3_ENDPOINT` | *(unset in prod)* | LocalStack endpoint for local dev |
| `AWS_REGION` | `us-east-1` | AWS region |
| `PORT` | `3000` | Server port |
| `IDS_ADMIN` | `admin` | Comma-separated admin user IDs |
| `API_TOKEN` | *(set this)* | Bearer token for service accounts |
| `BASIC_AUTH_ENABLED` | `true` | Enable HTTP Basic Auth |
| `OAUTH_ENABLED` | `false` | Enable OIDC/OAuth |

---

## DocumentDB vs. DocumentDB + OpenSearch

Both modes use the same codebase. OpenSearch is **optional** — the `OsAdapter` is only invoked when `OPENSEARCH_ENDPOINT` is configured.

| Mode | When to use |
|---|---|
| **DocumentDB only** | Structured CRUD + simple field filtering; no free-text search needed |
| **DocumentDB + OpenSearch** | Full-text search, fuzzy matching, cross-collection search, highlighted results |

The `/api/docs/:type/search` endpoint returns `501 Not Implemented` when OpenSearch is not configured, with a clear message explaining how to enable it.

---

## REST API

Identical surface to `dlms-server` and `dlms-server-pg`:

| Method | Path | Description |
|---|---|---|
| `PUT` | `/api/docs/:type` | Create document |
| `PUT` | `/api/docs/:type/:id` | Create document with specific id |
| `POST` | `/api/docs/:type` | Query documents (with match/options body) |
| `GET` | `/api/docs/:type` | List documents |
| `GET` | `/api/docs/:type/:id` | Get document |
| `PATCH` | `/api/docs/:type/:id` | Update document |
| `DELETE` | `/api/docs/:type/:id` | Delete document |
| `DELETE` | `/api/docs/:type` | Delete many documents |
| `POST` | `/api/action/:type/:id` | Invoke state action |
| `GET` | `/api/docs/:type/search` | **Full-text search (OpenSearch)** |
| `GET` | `/api/docs/:type/:id/comment/:cid` | Get comment |
| `PUT` | `/api/docs/:type/:id/comment` | Add comment |
| `PATCH` | `/api/docs/:type/:id/comment/:cid` | Update comment |
| `DELETE` | `/api/docs/:type/:id/comment/:cid` | Delete comment |
| `GET` | `/api/user_groups` | List user groups |
| `PUT` | `/api/user_groups` | Create user group |
| `GET` | `/api/admin/export` | Export all data |
| `GET` | `/api/admin/export_ids` | Export document ids |
| `GET` | `/api/admin/export/:collection/:id` | Export single document |
| `PUT` | `/api/admin/import/:collection/:id` | Import single document |
| `POST` | `/api/admin/import` | Bulk import |
| `GET` | `/api/admin/reset` | Reset and reinitialise |
| `GET` | `/health` | Health check |

---

## Backup CLI

```bash
cd backup

# Export DocumentDB → S3
npm run backup -- --label my-label

# List available backups
npm run list

# Restore from S3 → DocumentDB + reindex OpenSearch
npm run restore -- s3://dlms-backups/dlms-backups/my-label/2026-04-24T...json.gz

# Rebuild OpenSearch from DocumentDB (no restore needed)
npm run reindex
```

---

## AWS Deployment

```bash
cd infra/terraform
terraform init
terraform plan -var="docdb_username=dlmsadmin" \
               -var="docdb_password=<secret>" \
               -var="container_image=<ecr-uri>"
terraform apply
```

Terraform provisions: VPC, DocumentDB cluster, OpenSearch domain, S3 buckets, ECS Fargate cluster, ALB, and IAM roles.

After apply, store secrets in AWS Secrets Manager:
```bash
aws secretsmanager create-secret --name /dlms/docdb_uri \
  --secret-string "mongodb://dlmsadmin:<password>@<cluster-endpoint>:27017/dlms?tls=true&replicaSet=rs0"
```

---

## Relation to Other DLMS Repos

| Repo | DB | Search | Notes |
|---|---|---|---|
| [`dlms-server`](https://github.com/discoverfinancial/dlms-server) | MongoDB | MongoDB text | Original |
| [`dlms-server-pg`](https://github.com/vinomaster/dlms-server-pg) | RDS PostgreSQL | OpenSearch | PG polyglot edition |
| **`dlms-server-docdb`** *(this repo)* | **DocumentDB** | **OpenSearch** | DocumentDB edition |

All three share an identical REST API. Only environment variables and infrastructure differ.

---

## License

MIT — Copyright (c) 2025 Discover Financial Services
